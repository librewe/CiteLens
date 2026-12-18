import { load } from 'cheerio'
import { event, decide, problem, norm, titleKey, titlesAgree, orgMatches } from './core.js'
import { classify, stratumLabel, strata } from './strategy.js'
const acl = 'https://aclanthology.org'
const oa = 'https://api.openalex.org/works/https://doi.org/'
const openAlexWorks = 'https://api.openalex.org/works'
const openAlexAuthors = 'https://api.openalex.org/authors'
const openAlexResearchTypes = new Set([
  'article',
  'book',
  'book-chapter',
  'conference-paper',
  'preprint',
  'report',
  'review',
])
export function aclRecords(html, input) {
  const $ = load(html)
  const links = new Set(),
    records = []
  for (const el of $('p a[href^="/people/"]').toArray()) {
    if (norm($(el).text()) === norm(input.english) && !$(el).parents('.d-sm-flex').length)
      links.add(acl + $(el).attr('href'))
  }
  for (const el of $('strong > a').toArray()) {
    const href = $(el).attr('href') || ''
    if (!/^\/20\d\d\.[\w.-]+\/$/.test(href)) continue
    const id = href.slice(1, -1),
      year = Number(id.slice(0, 4))
    if (year < input.from || year > input.to) continue
    const authors = $(el)
      .parent()
      .parent()
      .children('a[href^="/people/"]')
      .toArray()
      .map((e) => $(e).text().trim())
    const title = $(el).text().trim()
    if (!authors.some((a) => norm(a) === norm(input.english))) continue
    records.push({ title, year, authors, doi: '10.18653/v1/' + id, url: acl + href, selected: false })
  }
  return { links: [...links], records }
}
export function institutionMatches(names, institution) {
  return names.some((name) => orgMatches(name, institution))
}
export const ordering = (order) => (a, b) =>
  (order !== 'cited' ? Number(b.lead) - Number(a.lead) : 0) ||
  b.count - a.count ||
  a.year - b.year ||
  a.title.localeCompare(b.title)
/** OpenAlex stores abstracts as an inverted index; rebuild plain text for the profile step. */
export function abstractText(index) {
  if (!index || typeof index !== 'object') return ''
  const words = []
  for (const [word, places] of Object.entries(index))
    if (Array.isArray(places))
      for (const at of places) if (Number.isInteger(at) && at < 4000) words[at] = word
  return words.filter(Boolean).join(' ').slice(0, 4000)
}

/**
 * Direction-coverage selection. The model only labels each verified paper with
 * a research direction; this rule then decides. Each direction whose best
 * paper is influential enough gets one seat first, remaining seats follow the
 * base order. `list` must already be in base order.
 */
export function coverageOrder(list, limit) {
  const floor = Math.max(10, (list[0]?.count ?? 0) * 0.1),
    seen = new Set(),
    seats = [],
    skipped = []
  for (const w of list) {
    if (seen.has(w.direction)) continue
    seen.add(w.direction)
    if (w.count >= floor && seats.length < limit) seats.push(w)
    else skipped.push(w.direction)
  }
  return { order: [...seats, ...list.filter((w) => !seats.includes(w))], seats, skipped, floor }
}

async function rank(run, verified, direct) {
  const i = run.input,
    base = [...verified].sort(ordering(i.order))
  if (i.order !== 'coverage') return base
  let labels = null
  try {
    labels = direct ? await direct(base) : null
  } catch {}
  if (!labels) {
    problem(run, '方向归类未完成，代表作按第一或通讯作者优先、被引量降序选取')
    return base
  }
  base.forEach((w, j) => (w.direction = labels[j]))
  const { order, seats, skipped, floor } = coverageOrder(base, i.works)
  const plain = base.slice(0, i.works),
    chosen = order.slice(0, i.works),
    swappedIn = chosen.filter((w) => !plain.includes(w)),
    swappedOut = plain.filter((w) => !chosen.includes(w))
  for (const w of seats) w.seat = true
  decide(
    run,
    '选篇',
    '方向覆盖选篇',
    `${base.length} 篇已核验作品被归入 ${new Set(labels).size} 个方向（${[...new Set(labels)].join('、')}）；只按被引量取前 ${i.works} 篇会集中在 ${new Set(plain.map((w) => w.direction)).size} 个方向`,
    `每个方向先保证 1 篇（该方向最高被引不低于 ${Math.round(floor)} 次才占席位），其余按原排序补足` +
      (swappedIn.length
        ? `；换入 ${swappedIn.map((w) => w.title.split(':')[0]).join('、')}，换出 ${swappedOut.map((w) => w.title.split(':')[0]).join('、')}`
        : '；结果与按被引量选取一致') +
      (skipped.length ? `；未占席位的方向：${[...new Set(skipped)].join('、')}` : ''),
  )
  return order
}

export function openAlexDoi(work) {
  return typeof work?.doi === 'string'
    ? work.doi.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    : ''
}
export function openAlexRecords(rows) {
  const seen = new Map()
  for (const work of rows) {
    const title = work.title || work.display_name
    if (!title || !Number.isInteger(work.publication_year)) continue
    const record = {
      title,
      year: work.publication_year,
      authors: (work.authorships || [])
        .map((a) => a.author?.display_name || a.raw_author_name)
        .filter(Boolean),
      doi: openAlexDoi(work),
      url: work.id,
      type: work.type || '',
      selected: false,
    }
    const key = titleKey(title)
    if (!key) continue
    const prior = seen.get(key)
    // A work can appear as both a preprint and a published version. Keep one
    // pool entry for the same normalized title, preferring the more cited one.
    if (!prior || (work.cited_by_count ?? 0) > (prior.cited_by_count ?? 0))
      seen.set(key, { ...record, cited_by_count: work.cited_by_count })
  }
  return [...seen.values()].map(({ cited_by_count, ...record }) => record)
}
function select(run, verified, abstracts) {
  for (const w of verified.slice(0, run.input.works)) {
    w.selected = true
    if (w.direction) w.reason += ' · 方向：' + w.direction + (w.seat ? '（方向覆盖席位）' : '')
    run.works.push({ ...w, abstract: abstracts.get(w) || '', found: 0, unique: 0, eligible: 0 })
    event(run, '选篇', '入选代表作', w.title + ' · ' + w.reason, w.identityUrl)
  }
}
async function discoverOpenAlex(run, io, direct) {
  const i = run.input
  const query = new URL(openAlexWorks)
  query.searchParams.set('filter', `author.id:${i.authorId},publication_year:${i.from}-${i.to}`)
  query.searchParams.set('sort', 'cited_by_count:desc')
  query.searchParams.set('per-page', '200')
  query.searchParams.set(
    'select',
    'id,doi,title,publication_year,authorships,cited_by_count,type,abstract_inverted_index',
  )
  let data
  try {
    data = await io.json(query.href)
  } catch (e) {
    throw Error('OpenAlex 作者作品读取失败 · ' + e.message)
  }
  if (!Array.isArray(data?.results)) throw Error('OpenAlex 作品返回格式无效')
  const papers = new Map(data.results.map((work) => [work.id, work]))
  const pool = (run.pool = openAlexRecords(data.results))
  const total = Number.isFinite(data.meta?.count) ? data.meta.count : data.results.length
  event(
    run,
    '选篇',
    '读取 OpenAlex 作者作品',
    `作者 ${i.authorId} · ${i.from}–${i.to} 年 · 被引最高的前 ${data.results.length} 条（索引共 ${total} 条）`,
    query.href,
  )
  if (total > data.results.length)
    problem(
      run,
      `OpenAlex 时间范围内共 ${total} 条作品，本次只读取被引最高的前 ${data.results.length} 条`,
    )
  if (!pool.length)
    throw Error('OpenAlex 作者在指定年份范围内没有可读取的作品。请核对作者 ID 与年份范围。')
  let n = 0,
    excluded = 0
  const abstracts = new Map()
  for (const w of pool) {
    if (!openAlexResearchTypes.has(w.type)) {
      w.reason = '作品类型不纳入研究论文（' + (w.type || '未记录') + '）'
      excluded++
      continue
    }
    if (i.coauthor && !w.authors.some((a) => norm(a) === norm(i.coauthor))) {
      w.reason = '缺少指定合作者'
      continue
    }
    if (i.focus && !titleKey(w.title).includes(norm(i.focus))) {
      w.reason = '标题未包含方向词'
      continue
    }
    if (!w.doi) {
      w.reason = '缺少 DOI，无法检索后续被引'
      continue
    }
    if (++n > 40) {
      w.reason = '超过前 40 条核验范围'
      continue
    }
    const paper = papers.get(w.url)
    const matches = (paper?.authorships || []).filter(
      (a) =>
        norm(a.author?.display_name) === norm(i.english) || norm(a.raw_author_name) === norm(i.english),
    )
    const author = matches[0]
    const sameId =
      String(author?.author?.id || '')
        .split('/')
        .pop() === i.authorId
    const affiliations = [
      ...(author?.raw_affiliation_strings || []),
      ...(author?.institutions || []).map((x) => x.display_name),
      ...(author?.affiliations || []).map((x) => x?.institution?.display_name),
    ]
    if (matches.length !== 1 || !sameId || !institutionMatches(affiliations, i.institution)) {
      w.reason = '署名、作者 ID 或机构无法唯一确认'
      continue
    }
    w.lead = Boolean(author.is_corresponding || author.author_position === 'first')
    w.role = author.is_corresponding
      ? '通讯作者'
      : author.author_position === 'first'
        ? '第一作者'
        : '共同作者'
    w.count = paper.cited_by_count ?? 0
    w.authorId = author.author.id
    w.identityUrl = paper.id || w.url
    abstracts.set(w, abstractText(paper.abstract_inverted_index))
    w.identity = i.english + ' · ' + i.institution + ' · ' + w.role + ' · OpenAlex 作者 ID ' + i.authorId
    w.reason = w.role + '，OpenAlex 作者 ID、署名与机构吻合，被引 ' + w.count + ' 次'
  }
  if (excluded) event(run, '选篇', '排除非论文类型', excluded + ' 条记录（数据集、预注册、评论等）')
  const verified = await rank(
    run,
    pool.filter((w) => w.identity),
    direct,
  )
  select(run, verified, abstracts)
  if (!run.works.length)
    throw Error(
      '没有可确认归属的代表作。请核对 OpenAlex 作者 ID、英文署名、机构英文名、年份与方向词；逐篇机构或署名不吻合的作品不会入选。',
    )
  if (run.works.length < i.works) problem(run, '可确认的代表作少于设定上限')
}
async function discoverAcl(run, io, direct) {
  const i = run.input
  const pages = [i.profile],
    seen = new Map()
  if (
    norm(i.english) === 'luchen' &&
    i.name === '陈露' &&
    norm(i.institution) === 'shanghaijiaotonguniversity'
  ) {
    const lab = 'https://x-lance.sjtu.edu.cn/js/members-data.js'
    try {
      const text = await io.text(lab)
      if (/陈露.{0,25}Lu Chen.{0,1350}Shanghai Jiao Tong University/s.test(text))
        event(
          run,
          '消歧',
          '实验室名录命中',
          '上海交通大学 X-LANCE · 陈露 / Lu Chen · 另逐篇核对机构',
          lab,
        )
      else problem(run, '未在实验室名录中核对到中英文姓名')
    } catch (e) {
      problem(run, '实验室名录不可用 · ' + e.message)
    }
  }
  for (const page of pages) {
    let data
    try {
      data = aclRecords(await io.text(page), i)
    } catch (e) {
      problem(run, '作者页缺失 ' + page + ' · ' + e.message)
      continue
    }
    if (page === i.profile) {
      const nearby = data.links.filter((link) => !pages.includes(link))
      if (nearby.length)
        event(
          run,
          '消歧',
          '追查同名页',
          '发现 ' + nearby.length + ' 个相同英文署名的入口，最多展开 8 个。按机构和合作者复核。',
          page,
        )
      pages.push(
        ...nearby
          .sort((a, b) => Number(b.includes('unverified')) - Number(a.includes('unverified')))
          .slice(0, 8),
      )
    }
    for (const record of data.records) seen.set(norm(record.title), record)
  }
  const pool = (run.pool = [...seen.values()].sort(
    (a, b) => b.year - a.year || a.title.localeCompare(b.title),
  ))
  event(
    run,
    '选篇',
    '汇总发表记录',
    pages.length + ' 个作者页 · 时间范围内 ' + pool.length + ' 个不同题名',
  )
  let n = 0
  const abstracts = new Map()
  for (const w of pool) {
    if (i.coauthor && !w.authors.some((a) => norm(a) === norm(i.coauthor))) {
      w.reason = '缺少指定合作者'
      continue
    }
    if (i.focus && !norm(w.title).includes(norm(i.focus))) {
      w.reason = '标题未包含方向词'
      continue
    }
    if (++n > 40) {
      w.reason = '超过前 40 条核验范围'
      continue
    }
    w.identityUrl = oa + w.doi
    try {
      const paper = await io.json(w.identityUrl)
      const matches = paper.authorships.filter(
        (a) =>
          norm(a.author.display_name) === norm(i.english) || norm(a.raw_author_name) === norm(i.english),
      )
      const author = matches[0]
      if (
        matches.length !== 1 ||
        !institutionMatches(
          [...(author.raw_affiliation_strings || []), ...author.institutions.map((x) => x.display_name)],
          i.institution,
        )
      ) {
        w.reason = '署名或机构无法唯一确认'
        continue
      }
      w.lead = Boolean(author.is_corresponding || author.author_position === 'first')
      w.role = author.is_corresponding
        ? '通讯作者'
        : author.author_position === 'first'
          ? '第一作者'
          : '共同作者'
      w.count = paper.cited_by_count ?? 0
      w.authorId = author.author.id
      abstracts.set(w, abstractText(paper.abstract_inverted_index))
      w.identity =
        i.english +
        ' · ' +
        i.institution +
        ' · ' +
        w.role +
        (i.coauthor ? ' · 与 ' + i.coauthor + ' 共同署名' : '')
      w.reason = w.role + '，OpenAlex 被引 ' + w.count + ' 次'
    } catch (e) {
      w.reason = '机构核验失败 · ' + e.message
      problem(run, '部分发表记录无法核验 · ' + e.message)
    }
  }
  const verified = await rank(
    run,
    pool.filter((w) => w.identity),
    direct,
  )
  if (new Set(verified.map((w) => w.authorId)).size > 1)
    event(
      run,
      '消歧',
      '发现多个作者 ID',
      '同名与机构交叉命中，但 OpenAlex 的作者 ID 不一致。保留逐篇核验结果，不合并个人档案。',
    )
  select(run, verified, abstracts)
  if (!run.works.length)
    throw Error('没有可确认归属的代表作。请核查 ACL 作者页、英文署名、机构、年份与方向词。')
  if (run.works.length < i.works) problem(run, '可确认的代表作少于设定上限')
}

export async function discover(run, io, direct) {
  return run.input.authorId ? discoverOpenAlex(run, io, direct) : discoverAcl(run, io, direct)
}

export function versions(paper, source) {
  const result = []
  const ids = paper.externalIds || {}
  const aclId =
    ids.ACL ||
    ids.DOI?.match(/^10\.18653\/v1\/([\w.-]+)$/i)?.[1] ||
    paper.openAccessPdf?.url?.match(/aclanthology\.org\/([\w.-]+)\.pdf/)?.[1]
  if (aclId && /^[\w.-]+$/.test(aclId))
    result.push({ version: 'ACL Anthology', pdf: acl + '/' + aclId + '.pdf' })
  const arxiv =
    ids.ArXiv ||
    ids.DOI?.match(/^10\.48550\/arxiv\.([\d.]+)$/i)?.[1] ||
    paper.openAccessPdf?.url?.match(/arxiv\.org\/pdf\/(\d{4}\.\d{4,5})/)?.[1]
  if (source === 'both' && arxiv && /^\d{4}\.\d{4,5}(v\d+)?$/.test(arxiv))
    result.push({ version: 'arXiv', pdf: 'https://arxiv.org/pdf/' + arxiv })
  return result
}
export function dedup(rows, source) {
  const index = new Map(),
    set = new Set()
  for (const p of rows) {
    if (!p.title) continue
    const ids = p.externalIds || {}
    // A publisher DOI and a renamed preprint can resolve to the same public paper.
    const files = versions(p, 'both')
    const keys = [
      ...files.map(({ pdf, version }) =>
        version === 'arXiv' ? pdf.replace(/v\d+$/, '') : pdf.toLowerCase(),
      ),
      't:' + titleKey(p.title),
      ...['DOI', 'ArXiv', 'ACL'].filter((k) => ids[k]).map((k) => k + ':' + ids[k].toLowerCase()),
    ]
    const related = new Set(keys.map((k) => index.get(k)).filter(Boolean))
    let rec = {
      ...p,
      titles: [p.title],
      versions: files.filter((v) => source === 'both' || v.version !== 'arXiv'),
      keys,
      ids: [p.paperId],
    }
    for (const other of related) {
      set.delete(other)
      rec = {
        ...(rec.authors?.length > other.authors?.length ? rec : other),
        keys: [...rec.keys, ...other.keys],
        titles: [...new Set([...rec.titles, ...other.titles])],
        ids: [...rec.ids, ...other.ids],
        externalIds: { ...other.externalIds, ...rec.externalIds },
        citationCount: Math.max(rec.citationCount || 0, other.citationCount || 0),
        contexts: [...new Set([...(rec.contexts || []), ...(other.contexts || [])])],
        intents: [...new Set([...(rec.intents || []), ...(other.intents || [])])],
        isInfluential: Boolean(rec.isInfluential || other.isInfluential),
        versions: [...new Map([...rec.versions, ...other.versions].map((v) => [v.pdf, v])).values()].sort(
          (a, b) => a.version.localeCompare(b.version, 'en', { caseFirst: 'upper' }),
        ),
      }
    }
    rec.keys.forEach((k) => index.set(k, rec))
    set.add(rec)
  }
  return [...set]
}
const scholar = 'https://api.semanticscholar.org/graph/v1/paper/'
// The index does not know every DOI. Before giving up on it (and on the citation
// contexts only it provides), try the other names the same paper goes by.
function scholarKeys(w) {
  const keys = ['DOI:' + w.doi]
  const aclId = w.doi?.match(/^10\.18653\/v1\/([\w.-]+)$/i)?.[1]
  if (aclId) keys.push('ACL:' + aclId)
  const arxiv = w.doi?.match(/^10\.48550\/arxiv\.([\d.]+)$/i)?.[1]
  if (arxiv) keys.push('ARXIV:' + arxiv)
  return keys
}
async function scholarCitations(run, w, io, adaptiveRead) {
  const fields = 'title,authors,year,externalIds,openAccessPdf,citationCount',
    rich = fields + ',contexts,intents,isInfluential'
  const fetchRows = async (key) => {
    const url = (extra) => scholar + key + '/citations?fields=' + (extra ? rich : fields) + '&limit=500'
    w.source = url(adaptiveRead)
    try {
      return await io.json(w.source)
    } catch (e) {
      // If the index refuses the context fields, fall back to the plain query
      // once: the run continues, only without triage signals.
      if (!adaptiveRead || !/HTTP 400/.test(e.message)) throw e
      problem(run, w.title + ' · 引文索引拒绝了引用语境字段，改用不含语境的查询')
      w.source = url(false)
      return io.json(w.source)
    }
  }
  let res, missing
  for (const key of scholarKeys(w)) {
    try {
      res = await fetchRows(key)
      if (missing)
        event(
          run,
          '引文',
          '换用其他编号',
          'Semantic Scholar 不识别该 DOI，改用 ' + key.split(':')[0] + ' 编号查到记录。',
          w.source,
        )
      break
    } catch (e) {
      if (!/HTTP 404/.test(e.message)) throw e
      missing = e
    }
  }
  if (!res) {
    // Last name to try: the title itself. Accept only an exact normalized match.
    const found = await io.json(
      scholar + 'search/match?query=' + encodeURIComponent(w.title) + '&fields=title,externalIds',
    )
    const hit = found.data?.find((p) => p.paperId && titleKey(p.title) === titleKey(w.title))
    if (!hit) throw missing
    res = await fetchRows(hit.paperId)
    event(
      run,
      '引文',
      '换用其他编号',
      'Semantic Scholar 不识别该 DOI，按题名精确匹配查到记录。',
      w.source,
    )
  }
  if (res.next) problem(run, w.title + ' · 限于索引返回的前 500 条')
  // Citation-level fields describe how this paper cites the target; keep them
  // with the citing paper so that candidates can be triaged before any PDF is read.
  return res.data
    .filter((x) => x.citingPaper)
    .map((x) => ({
      ...x.citingPaper,
      contexts: Array.isArray(x.contexts) ? x.contexts.filter((c) => typeof c === 'string') : [],
      intents: Array.isArray(x.intents) ? x.intents : [],
      isInfluential: Boolean(x.isInfluential),
    }))
}
export const openAlexCitationPages = 2
export function openAlexCiting(work) {
  const places = [work.primary_location, work.best_oa_location, ...(work.locations || [])].filter(Boolean)
  const links = places.flatMap((l) => [l.pdf_url, l.landing_page_url]).filter(Boolean)
  const doi = openAlexDoi(work)
  const arxiv =
    doi.match(/^10\.48550\/arxiv\.([\d.]+)$/i)?.[1] ||
    links.map((l) => l.match(/arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5})/)?.[1]).find(Boolean)
  const aclPdf = links.find((l) => /aclanthology\.org\/[\w.-]+/.test(l))
  return {
    paperId: work.id,
    title: work.title || work.display_name,
    year: work.publication_year,
    citationCount: work.cited_by_count,
    externalIds: { ...(doi && { DOI: doi }), ...(arxiv && { ArXiv: arxiv }) },
    ...(aclPdf && {
      openAccessPdf: { url: aclPdf.replace(/\/?$/, '').replace(/(\.pdf)?$/, '.pdf') },
    }),
    authors: (work.authorships || [])
      .map((a) => ({ name: a.author?.display_name || a.raw_author_name }))
      .filter((a) => a.name),
  }
}
// The second index has no citation contexts, so its candidates all land in the
// "blind" stratum, but it keeps the candidate pool whole.
async function openAlexCitations(run, w, io) {
  let id = w.identityUrl?.match(/openalex\.org\/(W\d+)/)?.[1]
  if (!id) id = (await io.json(oa + w.doi)).id?.match(/(W\d+)$/)?.[1]
  if (!id) throw Error('OpenAlex 没有这篇代表作的记录')
  const base =
    openAlexWorks +
    '?filter=cites:' +
    id +
    '&per_page=200&select=id,doi,title,display_name,publication_year,cited_by_count,authorships,primary_location,best_oa_location,locations'
  const rows = []
  let cursor = '*'
  for (let page = 0; cursor && page < openAlexCitationPages; page++) {
    const res = await io.json((w.source = base + '&cursor=' + encodeURIComponent(cursor)))
    rows.push(...(res.results || []).map(openAlexCiting))
    cursor = res.results?.length ? res.meta?.next_cursor : ''
  }
  if (cursor) problem(run, w.title + ' · 限于第二索引返回的前 ' + rows.length + ' 条')
  return rows
}
async function openCitations(run, w, io) {
  const rows = []
  const fallback = (w.source = 'https://api.opencitations.net/index/v2/citations/doi:' + w.doi)
  const links = await io.json(fallback)
  const dois = links.map((l) => l.citing.match(/doi:(10\.18653\/v1\/[\w.-]+)/i)?.[1]).filter(Boolean)
  problem(run, '备用索引仅补查前 20 条 ACL DOI，未覆盖其余记录')
  for (const doi of dois.slice(0, 20)) {
    try {
      const d = await io.json(oa + doi)
      rows.push({
        title: d.title,
        year: d.publication_year,
        citationCount: d.cited_by_count,
        externalIds: { DOI: doi },
        authors: d.authorships.map((a) => ({ name: a.author.display_name })),
      })
    } catch {}
  }
  if (links.length && !rows.length) throw Error('备用索引没有可补全的 ACL 记录')
  return rows
}
export async function candidates(run, w, io, match) {
  const adaptiveRead = run.input.reading !== 'cited'
  let rows = []
  try {
    rows = await scholarCitations(run, w, io, adaptiveRead)
    w.index = 'Semantic Scholar'
  } catch (e) {
    try {
      rows = await openAlexCitations(run, w, io)
      w.index = 'OpenAlex'
      event(
        run,
        '引文',
        '切换索引',
        'Semantic Scholar ' + e.message + '，改查 OpenAlex 后续被引（该索引不提供引用语境）。',
        w.source,
      )
    } catch (second) {
      event(
        run,
        '引文',
        '切换索引',
        'Semantic Scholar ' +
          e.message +
          '，OpenAlex ' +
          second.message +
          '，改查 OpenCitations，并按 DOI 补全元数据。',
      )
      rows = await openCitations(run, w, io)
      w.index = 'OpenCitations'
    }
  }
  const all = dedup(rows, run.input.source)
  w.found = rows.length
  w.unique = all.length
  const eligible = all.filter(
    (p) =>
      p.year > w.year &&
      p.year <= run.input.until &&
      p.versions.length &&
      titleKey(p.title) !== titleKey(w.title),
  )
  for (const p of eligible) {
    p.people = match(p.authors || [])
    p.overlap = (p.authors || [])
      .filter((a) => w.authors.some((b) => norm(b) === norm(a.name)))
      .map((a) => a.name)
    p.triage = classify(p, w.profile?.names)
  }
  eligible.sort(
    (a, b) =>
      Number(!!a.overlap.length) - Number(!!b.overlap.length) ||
      Number(!!b.people.length) - Number(!!a.people.length) ||
      (b.citationCount || 0) - (a.citationCount || 0),
  )
  w.eligible = eligible.length
  const adaptive = run.input.reading !== 'cited'
  w.candidates = eligible.map((p, j) => ({
    title: p.title,
    year: p.year,
    ids: p.ids,
    ...(p.titles.length > 1 && { titles: p.titles }),
    doi: p.externalIds?.DOI,
    count: p.citationCount,
    matched: p.people.map((x) => x.name),
    overlap: p.overlap,
    stratum: p.triage.stratum,
    signals: p.triage.signals,
    selected: !adaptive && j < run.input.limit,
  }))
  eligible.forEach((p, j) => (p.listing = w.candidates[j]))
  event(
    run,
    '引文',
    '按后续被引筛选',
    w.found +
      ' 条记录 → ' +
      w.unique +
      ' 条去重 → ' +
      w.eligible +
      ' 条年份与来源合格 → ' +
      (adaptive ? '首批取 ' : '取 ') +
      Math.min(run.input.limit, w.eligible) +
      ' 篇',
    w.source,
  )
  if (!adaptive) return eligible.slice(0, run.input.limit)
  const sizes = strata
    .map((layer) => [layer, eligible.filter((p) => p.triage.stratum === layer.key).length])
    .filter(([, size]) => size)
  w.layers = Object.fromEntries(sizes.map(([layer, size]) => [layer.key, size]))
  if (eligible.length)
    event(
      run,
      '引文',
      '候选分诊',
      '未读全文前，先按引文索引给出的引用语境与意图把 ' +
        eligible.length +
        ' 篇候选分层：' +
        sizes.map(([layer, size]) => stratumLabel(layer.key) + ' ' + size).join('，'),
      w.source,
    )
  if (eligible.length && eligible.every((p) => p.triage.stratum === 'blind'))
    problem(run, w.title + ' · 引文索引未返回引用语境，候选无法分层，阅读顺序退化为按被引量')
  return eligible
}

/**
 * Reputation lead for the authors of one citing paper: OpenAlex author-level
 * h-index, looked up by the author ids already attached by `affiliation`, never
 * by name. A profile may merge namesakes, so this stays a lead with a caution
 * and is reported separately from directory honours.
 */
export const reputationFloor = 50
export async function reputation(e, io, state = {}) {
  if (state.off) return []
  const named = e.authors.filter((a) => /A\d+$/.test(String(a.openalex || '')))
  const ids = [...new Set(named.map((a) => String(a.openalex).split('/').pop()))]
  if (!ids.length) return []
  const picked = ids.length > 40 ? [...ids.slice(0, 20), ...ids.slice(-20)] : ids
  const url =
    openAlexAuthors +
    '?filter=ids.openalex:' +
    picked.join('|') +
    '&select=id,display_name,works_count,cited_by_count,summary_stats&per-page=50'
  let data
  try {
    data = await io.json(url)
    state.failures = 0
  } catch (err) {
    // Two consecutive failures switch the lookup off for the rest of the run.
    if ((state.failures = (state.failures || 0) + 1) >= 2) state.off = true
    throw err
  }
  const scholars = []
  for (const row of data?.results || []) {
    const h = row.summary_stats?.h_index
    if (!Number.isFinite(h) || h < reputationFloor) continue
    const author = named.find(
      (a) => String(a.openalex).split('/').pop() === String(row.id).split('/').pop(),
    )
    if (!author) continue
    scholars.push({
      name: author.name,
      h,
      cited: row.cited_by_count ?? 0,
      works: row.works_count ?? 0,
      source: row.id,
      caution:
        (row.works_count ?? 0) > 1200 ? 'OpenAlex 档案论文数异常多，可能合并了同名学者，h 指数偏高' : '',
    })
  }
  return (e.scholars = scholars.sort((a, b) => b.h - a.h).slice(0, 5))
}

export function identityDois(e, externalIds = {}) {
  const ids = externalIds || {},
    values = [e.doi, ids.DOI]
  if (ids.ACL) values.push('10.18653/v1/' + ids.ACL)
  if (ids.ArXiv) values.push('10.48550/arXiv.' + String(ids.ArXiv).replace(/v\d+$/i, ''))
  return [
    ...new Set(
      values
        .filter((value) => typeof value === 'string' && value.trim())
        .map((value) => value.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')),
    ),
  ].filter((doi) => /^10\.\d{4,9}\/\S+$/.test(doi))
}

export async function affiliation(e, io, externalIds = {}) {
  const failures = []
  for (const doi of identityDois(e, externalIds)) {
    const url = oa + doi
    let data
    try {
      data = await io.json(url)
    } catch (err) {
      failures.push(doi + ' · ' + err.message)
      continue
    }
    // The DOI is known, but bibliography title spellings differ between the
    // index and OpenAlex. Accept typography-level differences, never short or
    // unrelated titles, before attaching author-level affiliations.
    if (!titlesAgree(data.title, e.title)) {
      failures.push(doi + ' · 题名与 DOI 元数据不一致')
      continue
    }
    e.identityUrl = url
    for (const a of e.authors) {
      const row = data.authorships.find(
        (b) => norm(b.author.display_name) === norm(a.name) || norm(b.raw_author_name) === norm(a.name),
      )
      if (row) {
        a.affiliations = [
          ...new Set([
            ...row.institutions.map((i) => i.display_name),
            ...(row.raw_affiliation_strings || []),
          ]),
        ]
        a.openalex = row.author.id
        a.authorPosition = row.author_position || 'unknown'
        a.isCorresponding = Boolean(row.is_corresponding)
      }
    }
    e.institutions = [
      ...new Set(data.authorships.flatMap((a) => a.institutions.map((i) => i.display_name))),
    ]
    return true
  }
  if (failures.length) throw Error(failures.join('；'))
  return false
}
