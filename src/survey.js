import { mkdir, readFile, readdir } from 'node:fs/promises'
import {
  validate,
  minWorks,
  hash,
  model,
  decide,
  plainTitle,
  titleKey,
  getKey,
  event,
  problem,
  counts,
  atomic,
  transport,
} from './core.js'
import { discover, candidates, affiliation, reputation, reputationFloor } from './sources.js'
import {
  plan,
  record,
  emptyTally,
  merge,
  describe,
  nextStep,
  stratumLabel,
  stopBelow,
  yieldSummary,
} from './strategy.js'
import { loadFellows, matchFellows, verifyFellows } from './fellows.js'
import { readPdf } from './reader.js'
import {
  judge,
  systemPrompt,
  prompts,
  profileWork,
  labelDirections,
  reviewSupport,
  applyReview,
  typeLabel,
} from './agent.js'
import { renderReport } from './report.js'
import { assessNotableCitation } from './notability.js'

export const goalPerWork = 3
const sharedRules = [
  '从 Semantic Scholar 每篇最多读取前 500 条后续记录。索引不识别 DOI 时，依次改用 ACL 或 arXiv 编号、题名精确匹配。仍然失败时改查 OpenAlex（最多 400 条，不含引用语境），最后尝试 OpenCitations。合并相同 DOI、ACL ID、arXiv ID 或规范化题名。只核查晚于代表作年份、截止年以内且能构建指定 PDF 链接的论文。同年因先后不明整年排除。',
  '优先选择没有重名合作者的论文，其次为 ACL Fellow 名录姓名命中，最后按引文索引的被引量降序。同名线索只用于排序。机构列出的是整篇署名信息，头衔不代表个人发言，也可能晚于引用年份。后续论文年份取索引记录，可能早于实际阅读的会议版。',
  '按代表作与后续论文配对计数，合并同一公开版本的不同题名，并按 PDF 的 SHA-256 指纹排除重复全文。先核书目，再看正文及可识别附录的最多 8 处窗口。初读约 460 字符，必要时扩至约 1400 字符。扫描件、版式错位、改题版本或同姓同年等可能造成漏判。',
  '正向证据只计明确评价、方法采用、数据复用或扩展。基线比较、背景与局限讨论单列。书目、引文或结论无法回查时保留未知。部分语境可能同时有不同用途，仅记录可由所选短引支撑的判断。',
]
const aclRules = [
  '从 ACL Anthology 署名页及至多 8 个同名页提取 2020 年起的会议与期刊论文，以规范化题名合并。按年份、署名、合作者与题名词筛选后，最多复核最新 40 篇的 OpenAlex 署名机构。仅保留英文名和机构同时吻合的记录。先完成全部代表作筛选并锁定入选列表，再逐篇检索后续引文。',
  '排序按指定优先级，再按 OpenAlex 被引数降序，平局取较早年份。数据库作者 ID 可能误合并或拆分，单条记录以署名与机构为准。被引数用于选材，不能证明引用性质。',
  ...sharedRules,
]
const openAlexRules = [
  '通过 OpenAlex 作者 ID 读取指定年份内被引最高的前 200 条作品，以规范化题名合并重复版本。排除非研究论文类型、缺少 DOI、指定合作者或题名方向不符的记录；最多再逐篇核对前 40 条的作者 ID、英文署名和 OpenAlex 机构信息，三者同时吻合才确认归属。作者 ID 可能存在同名误合并，机构或署名不吻合的记录不进入代表作。先完成全部代表作筛选并锁定入选列表，再逐篇检索后续引文。',
  '排序按指定优先级，再按该作品的 OpenAlex 被引数降序，平局取较早年份。作者 ID、署名与机构需逐篇同时吻合；被引数只用于选材，不能证明引用性质。',
  ...sharedRules,
]

const adaptiveRules = [
  '阅读顺序不按被引量固定。读全文之前，先用引文索引给出的引用语境与意图把候选分为实质使用线索、结果对比线索、索引无语境、综述类、仅背景线索五层。每篇首批的四分之一为声望席位（名录姓名命中优先，其次被引量），回答“谁在引用”；其余为收益席位，回答“怎么引用”：每层维护“读一篇得到正向证据”的期望收益（Beta 先验，随每次判读结果更新，前面代表作的经验按 0.5 折算带入），优先读期望收益最高的层。与代表作有同名署名的论文排在最后。同名线索只用于排序，机构列出的是整篇署名信息，头衔不代表个人发言，也可能晚于引用年份。',
  '首批读完后由中间结果决定是否补查：正向证据不足每篇 ' +
    goalPerWork +
    ' 条且最高期望收益不低于 ' +
    stopBelow +
    ' 时追加，每轮至多 4 篇，总数不超过补查上限；达到目标、各层收益过低、候选读完或该篇模型调用份额用完即停止，理由写入过程记录。期望收益只决定读哪些论文，不作为任何引用性质的证据。',
  '读引文前先给每篇代表作做贡献画像（方法、数据集等及其专有名称，名称必须在题名或摘要中逐字出现），用于区分“只用其数据”与“采用其方法”。每条正向结论再由反方复审一次：可维持、收窄标签、改判为过滤或标记存疑，不能新增正向标签。高被引学者线索取自 OpenAlex 作者档案（h 指数不低于 ' +
    reputationFloor +
    '），按作者 ID 查询；档案可能合并同名学者，只作线索，不等同于名录荣誉。',
]
const coverageRule =
  '选择方向覆盖时，模型只给每篇已核验作品标注研究方向，入选由规则决定：每个方向先保证 1 篇（该方向最高被引需不低于全体最高者的 10% 且不少于 10 次），其余按第一或通讯作者优先、被引量降序补足。'
function rulesFor(input) {
  const head = [...(input.authorId ? openAlexRules : aclRules)]
  if (input.order === 'coverage') head[1] += coverageRule
  if (input.reading === 'cited') return head
  // head = two discovery rules + four shared rules; swap the fixed-order rule.
  return [
    head[0],
    head[1],
    head[2],
    adaptiveRules[0],
    adaptiveRules[1],
    head[4],
    head[5],
    adaptiveRules[2],
  ]
}

export function newRun(raw) {
  const input = validate(raw)
  return {
    id: new Date().toISOString().replace(/\D/g, '').slice(0, 14) + '-' + crypto.randomUUID().slice(0, 8),
    createdAt: new Date().toISOString(),
    model,
    status: 'running',
    input,
    rules: rulesFor(input),
    pool: [],
    works: [],
    evidence: [],
    events: [],
    issues: [],
    outputs: [],
    stats: { http: 0, calls: 0, hits: 0 },
  }
}
export const files = [
  'report.html',
  'input.json',
  'evidence.json',
  'coverage.json',
  'process.json',
  'outputs.json',
  'run.json',
]
export async function save(run, root) {
  const dir = root + '/' + run.id
  await mkdir(dir, { recursive: true })
  run.stats = counts(run)
  run.yield = yieldSummary(run)
  const { outputs, ...summary } = run
  const parts = [
    renderReport(run),
    run.input,
    run.evidence,
    run.stats,
    run.events,
    { systemPrompt, prompts, outputs },
    summary,
  ]
  for (const [index, file] of files.entries())
    await atomic(dir + '/' + file, index === 0 ? parts[index] : JSON.stringify(parts[index], null, 2))
}
export async function history() {
  const list = []
  for (const root of ['.local/runs', 'runs']) {
    for (const id of await readdir(root).catch(() => [])) {
      if (!/^\d{14}-[a-f0-9]{8}$/.test(id)) continue
      try {
        const run = JSON.parse(await readFile(root + '/' + id + '/run.json', 'utf8'))
        if (run.id === id) list.push({ root, run })
      } catch {}
    }
  }
  return list.sort((a, b) => b.run.createdAt.localeCompare(a.run.createdAt))
}
export function sameTitle(head, title) {
  const key = titleKey(title),
    text = titleKey(head)
  if (!key) return false
  if (text.includes(key)) return true
  const terms =
    plainTitle(title)
      .toLowerCase()
      .match(/[\p{L}\p{N}]{3,}/gu) || []
  return terms.length >= 5 && terms.filter((t) => text.includes(t)).length / terms.length >= 0.84
}
/** Freeze the complete representative-work list before citation analysis starts. */
export function lockRepresentativeWorks(run) {
  if (run.works.length < minWorks)
    throw Error(
      `先筛选代表作阶段只确认了 ${run.works.length} 篇，至少需要 ${minWorks} 篇；未开始逐篇引用分析。请核对作者入口、英文署名、机构、年份与方向词。`,
    )
  event(
    run,
    '选篇',
    '代表作筛选完成',
    `先确定 ${run.works.length} 篇代表作：` +
      run.works.map((w) => `${w.year} · ${w.title}`).join('；') +
      '。下一阶段逐篇分析。',
  )
  return [...run.works]
}
/** Prefer a fresh cached PDF over re-downloading the first listed version. */
export async function preferCachedVersions(rows, io) {
  if (typeof io?.isCached !== 'function') return rows
  for (const paper of rows) {
    const versions = paper.versions ?? []
    if (versions.length < 2) continue
    const cached = await Promise.all(versions.map((version) => io.isCached(version.pdf)))
    if (!cached.some(Boolean)) continue
    paper.versions = versions
      .map((version, index) => ({ version, index }))
      .sort(
        (left, right) =>
          Number(cached[right.index]) - Number(cached[left.index]) || left.index - right.index,
      )
      .map(({ version }) => version)
  }
  return rows
}
async function investigate(run, w, p, registry, io, key, signal, meta = {}, shared = {}) {
  const { reputationState = {}, ask, read = readPdf } = shared
  const id = 'E' + String(++shared.sequence).padStart(2, '0')
  const doi = p.externalIds?.DOI || (p.externalIds?.ArXiv ? '10.48550/arXiv.' + p.externalIds.ArXiv : '')
  const e = {
    id,
    target: w.doi,
    title: p.title,
    year: p.year,
    authors: (p.authors || []).map((a) => ({ name: a.name, id: a.authorId, affiliations: [] })),
    doi,
    url: doi ? 'https://doi.org/' + doi : 'https://www.semanticscholar.org/paper/' + p.paperId,
    overlap: p.overlap,
    people: p.people,
    institutions: [],
    status: '未知',
    reason: '尚未获取正文',
    tags: ['用途未知'],
    attempts: [],
    ...(meta.channel
      ? {
          channel: meta.channel,
          stratum: meta.stratum,
          round: meta.round,
          triage: { signals: p.triage?.signals ?? [], why: meta.why, expected: meta.expected },
        }
      : {}),
  }
  event(run, '核查', '读取后续论文', id + ' · ' + e.title + (meta.why ? ' · ' + meta.why : ''), e.url)
  try {
    await affiliation(e, io, p.externalIds || {})
  } catch (err) {
    e.identityIssue = '机构未确认 · ' + err.message
    problem(run, id + ' · 引用者身份补查受限 · ' + err.message)
    event(run, '身份', '机构补查失败', id + ' · ' + err.message, e.identityUrl || e.url)
  }
  if (run.input.reading !== 'cited') {
    try {
      for (const scholar of await reputation(e, io, reputationState))
        event(
          run,
          '身份',
          '高被引线索',
          id +
            ' · ' +
            scholar.name +
            ' · OpenAlex 档案 h 指数 ' +
            scholar.h +
            (scholar.caution ? ' · ' + scholar.caution : ''),
          scholar.source,
        )
    } catch (err) {
      problem(
        run,
        reputationState.off
          ? '高被引学者线索查询连续失败，本次运行其余论文不再查询 · ' + err.message
          : id + ' · 高被引学者线索查询失败 · ' + err.message,
      )
    }
  }
  if (e.people.length) {
    try {
      e.people = await verifyFellows(e.authors, registry.entries, io.text)
    } catch (err) {
      e.identityIssue = '名录补查失败 · ' + err.message
    }
    for (const f of e.people)
      event(
        run,
        '身份',
        f.confidence === 'verified' ? '交叉核实' : '保留同名线索',
        id + ' · ' + f.name + ' · ' + f.basis,
        f.source,
      )
  }
  let located = []
  for (const v of p.versions) {
    signal.throwIfAborted()
    if (e.attempts.length)
      decide(run, '核查', '切换公开版本', e.reason, '改查 ' + v.version + ' 版本', v.pdf, id)
    const attempt = { ...v }
    e.attempts.push(attempt)
    let data
    try {
      const bytes = await io.pdf(v.pdf)
      attempt.sha256 = hash(bytes)
      const prior = run.evidence.find((item) => item.target === w.doi && item.sha256 === attempt.sha256)
      if (prior) {
        Object.assign(p.listing, { selected: false, duplicateOf: prior.id })
        event(
          run,
          '核查',
          '合并重复全文',
          id + ' · ' + e.title + ' 与 ' + prior.id + ' 的 PDF 指纹一致，不重复计数',
          v.pdf,
        )
        return null
      }
      data = await read(bytes, w)
      if (data.head && !p.titles.some((title) => sameTitle(data.head, title)))
        throw Error('PDF 首页题名与索引不符')
      attempt.reason = data.reason || '已定位正文'
      Object.assign(e, v, { reference: data.reference, anchor: data.anchor, sha256: attempt.sha256 })
    } catch (err) {
      signal.throwIfAborted()
      attempt.reason = e.reason = '版本获取或解析失败 · ' + err.message
      continue
    }
    if (!data.windows.length) {
      e.reason = data.reason
      continue
    }
    e.windows = data.windows.map(({ page, section, marker, context, alternateMarkers }) => ({
      page,
      section,
      marker,
      context,
      ...(alternateMarkers ? { alternateMarkers } : {}),
    }))
    const { page, section, marker, context } = e.windows[0]
    Object.assign(e, { page, section, marker, context })
    event(
      run,
      '核查',
      '定位引文',
      id + ' · ' + data.anchor + ' · 找到 ' + data.windows.length + ' 处正文语境',
      v.pdf,
    )
    located = data.windows
    const decision = await judge(run, e, w, data.windows, key, signal, ask)
    if (
      decision.status === '未知' &&
      p.versions.at(-1) !== v &&
      key &&
      run.stats.calls < run.input.modelBudget
    ) {
      attempt.reason = e.reason = decision.reason
      for (const field of [
        'windows',
        'context',
        'page',
        'marker',
        'section',
        'reference',
        'anchor',
        'pdf',
        'version',
        'sha256',
      ])
        delete e[field]
      continue
    }
    Object.assign(e, decision)
    break
  }
  // Asymmetric review: only a supporting claim gets a second, adversarial read.
  if (e.status === '支持' && run.input.review !== 'off' && key) {
    const first = e.tags.join('、'),
      review = await reviewSupport(run, e, w, e, located, key, signal, ask)
    applyReview(e, review)
    if (review.verdict === 'reject')
      decide(
        run,
        '判读',
        '复审改判',
        '反方复审认为短引不足以支持“' + first + '”：' + review.reason,
        '改记为过滤（' + e.tags.join('、') + '），不计入正向证据',
        e.pdf,
        id,
      )
    else if (review.verdict === 'narrow')
      decide(
        run,
        '判读',
        '复审收窄',
        '反方复审只认可部分标签：' + review.reason,
        '标签由“' + first + '”收窄为“' + e.tags.join('、') + '”',
        e.pdf,
        id,
      )
    else
      event(
        run,
        '判读',
        review.verdict === 'uphold' ? '复审维持' : review.verdict === 'doubt' ? '复审存疑' : '复审未完成',
        id + ' · ' + review.reason,
        e.pdf,
      )
  }
  if (e.status === '未知')
    decide(
      run,
      '判读',
      '停止推断',
      e.reason,
      '记为用途未知，不计入正向证据，也不写成没有使用',
      e.pdf || e.url,
      id,
    )
  else
    event(
      run,
      '判读',
      e.status === '支持' ? '纳入证据' : '过滤引用',
      id + ' · ' + e.reason,
      e.pdf || e.url,
    )
  const notable = assessNotableCitation(e)
  if (notable) {
    e.notableCitation = notable
    event(
      run,
      '判读',
      '知名学者正向引用',
      id +
        ' · ' +
        notable.scholars.map((person) => person.name + '（' + person.honor + '）').join('、') +
        ' · 论文层面' +
        (notable.level === 'lead'
          ? ' · 第一/通讯/末位作者'
          : notable.level === 'coauthor'
            ? ' · 共同署名'
            : ' · 署名位置未记录'),
      e.pdf || e.url,
    )
  }
  return e
}

export async function survey(
  run,
  {
    root = '.local/runs',
    signal = new AbortController().signal,
    onChange = () => {},
    key = getKey(),
    // Injectable for offline tests and replays; real runs use the defaults.
    io = transport(run, signal),
    ask,
    read,
    // Already verified works (from an archive); skips discovery when given.
    locked,
  } = {},
) {
  const checkpoint = async () => {
    await save(run, root)
    onChange(run)
  }
  try {
    event(run, '任务', '开始探索', run.input.name + ' · ' + run.input.from + '–' + run.input.to)
    if (!key)
      problem(
        run,
        '未配置模型密钥（DEEPSEEK_API_KEY_NLP，或自定义接口的 CITELENS_API_KEY）。只检索与定位，自动判读将标为未知。',
      )
    if (locked) {
      run.works = locked.works
      run.pool = locked.pool ?? []
      event(run, '选篇', '沿用已核验代表作', '代表作与筛选记录取自归档，本次不重新检索发表记录。')
    } else await discover(run, io, (list) => labelDirections(run, list, key, signal, ask))
    const selectedWorks = lockRepresentativeWorks(run)
    await checkpoint()
    const registry = await loadFellows(io.text)
    signal.throwIfAborted()
    registry.errors.forEach((s) => problem(run, s))
    event(
      run,
      '身份',
      '加载学术名录',
      '获取 ' + registry.entries.length + ' 条公开名录记录，用于筛选与复核。',
    )
    event(
      run,
      '选篇',
      '开始逐篇分析',
      `按已锁定顺序逐篇处理 ${selectedWorks.length} 篇代表作；每篇分别检索、定位、判读并保存证据。`,
    )
    await checkpoint()
    const adaptive = run.input.reading !== 'cited',
      carry = emptyTally(),
      shared = { reputationState: {}, ask, read, sequence: run.evidence.length }
    // Read one planned batch: reuse cached versions, prefetch, then check each paper.
    const readBatch = async (w, batch, tally) => {
      const rows = batch.map((b) => b.paper)
      await preferCachedVersions(rows, io)
      if (rows.length && typeof io.prefetch === 'function') {
        const urls = rows.flatMap((p) => (p.versions?.[0] ? [p.versions[0].pdf] : []))
        if (urls.length)
          event(
            run,
            '核查',
            '并行预取公开版本',
            `${urls.length} 篇候选的首选全文并行下载（已有缓存版本优先，最多并发 6）；失败时仍按原流程切换备用版本。`,
          )
        await io.prefetch(urls, 6)
        signal.throwIfAborted()
      }
      await checkpoint()
      for (const { paper, ...meta } of batch) {
        signal.throwIfAborted()
        const e = await investigate(run, w, paper, registry, io, key, signal, meta, shared)
        signal.throwIfAborted()
        if (!e) continue
        run.evidence.push(e)
        if (tally && meta.stratum) record(tally, meta.stratum, e.status)
        await checkpoint()
      }
    }
    for (const [n, w] of selectedWorks.entries()) {
      signal.throwIfAborted()
      // A fair share of the remaining model budget bounds follow-up reading.
      const ceiling =
        run.stats.calls +
        Math.ceil((run.input.modelBudget - run.stats.calls) / (selectedWorks.length - n))
      if (adaptive) {
        w.profile = await profileWork(run, w, key, signal, ask)
        event(
          run,
          '画像',
          '贡献画像',
          w.title.split(':')[0] +
            ' · ' +
            w.profile.types.map(typeLabel).join('＋') +
            (w.profile.names.length ? ' · 专有名称 ' + w.profile.names.join('、') : '') +
            (w.profile.contribution ? ' · ' + w.profile.contribution : '') +
            ' · 预期的实质引用形式：' +
            w.profile.expect.join('、') +
            (w.profile.source === 'title' ? '（未取得模型画像，仅据题名推断）' : ''),
          w.identityUrl,
        )
      }
      let pool
      try {
        pool = await candidates(run, w, io, (a) => matchFellows(a, registry.entries))
      } catch (err) {
        problem(run, w.title + ' · 引文检索失败 · ' + err.message)
        continue
      }
      if (!pool.length) problem(run, w.title + ' · 筛选后没有可读候选')
      if (!adaptive) {
        await readBatch(
          w,
          pool.map((paper) => ({ paper })),
          null,
        )
        continue
      }
      const tally = emptyTally(),
        alias = plainTitle(w.title).split(':')[0].slice(0, 40),
        seats = run.input.limit >= 4 ? Math.max(1, Math.round(run.input.limit / 4)) : 0,
        goal = Math.min(goalPerWork, run.input.limit),
        supportsOf = () => run.evidence.filter((e) => e.target === w.doi && e.status === '支持').length
      let extraLeft = run.input.extra,
        round = 1,
        stop = ''
      while (pool.some((p) => !p.read)) {
        signal.throwIfAborted()
        const first = round === 1,
          { picks, halted } = plan(pool, {
            tally,
            carry,
            count: first ? run.input.limit : Math.min(4, extraLeft),
            seats: first ? seats : 0,
            floor: first ? 0 : stopBelow,
          })
        if (!picks.length) {
          stop = halted || '没有可读候选'
          if (!first) decide(run, '阅读', '停止补查', describe(tally, carry), stop, w.source, alias)
          break
        }
        const mix = [...new Set(picks.map((b) => b.stratum))]
          .map((k) => stratumLabel(k) + ' ' + picks.filter((b) => b.stratum === k).length)
          .join('，')
        decide(
          run,
          '阅读',
          first ? '制定阅读计划' : '追加补查',
          (first ? '' : '上一轮后') + '各层期望收益：' + describe(tally, carry),
          (first ? '首批读 ' : '第 ' + round + ' 轮再读 ') +
            picks.length +
            ' 篇：声望席位 ' +
            picks.filter((b) => b.channel === 'prestige').length +
            '，收益席位 ' +
            picks.filter((b) => b.channel === 'yield').length +
            '；按层为 ' +
            mix,
          w.source,
          alias,
        )
        for (const b of picks) {
          b.paper.read = true
          b.round = round
          if (b.paper.listing)
            Object.assign(b.paper.listing, { selected: true, round, channel: b.channel })
        }
        if (!first) extraLeft -= picks.length
        const before = run.evidence.length
        await readBatch(w, picks, tally)
        const batch = run.evidence.slice(before),
          tallyOf = (status) => batch.filter((e) => e.status === status).length,
          step = nextStep({
            supports: supportsOf(),
            goal,
            extraLeft,
            budgetLeft: ceiling - run.stats.calls,
            remaining: pool.filter((p) => !p.read).length,
            open: [...new Set(pool.filter((p) => !p.read).map((p) => p.triage.stratum))],
            tally,
            carry,
          })
        stop = step.go ? '' : step.reason
        if (run.input.extra > 0)
          decide(
            run,
            '阅读',
            step.go ? '决定继续补查' : '停止补查',
            `第 ${round} 轮读 ${batch.length} 篇：支持 ${tallyOf('支持')}，过滤 ${tallyOf('过滤')}，未知 ${tallyOf('未知')}；` +
              describe(tally, carry),
            step.reason,
            w.source,
            alias,
          )
        if (!step.go) break
        round++
      }
      merge(carry, tally)
      w.reading = { rounds: round, tally, stop, goal, seats }
      await checkpoint()
    }
    signal.throwIfAborted()
    run.status = run.issues.length || !counts(run).checked ? 'partial' : 'completed'
  } catch (err) {
    run.status = signal.aborted ? 'cancelled' : run.evidence.length ? 'partial' : 'failed'
    problem(run, signal.aborted ? '用户停止探索，已保留完成的记录。' : err.message)
  }
  run.endedAt = new Date().toISOString()
  event(run, '任务', '结束探索', '已保存 ' + run.evidence.length + ' 条证据记录')
  await checkpoint()
  return run
}
