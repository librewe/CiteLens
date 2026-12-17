import { mkdir, readFile, readdir } from 'node:fs/promises'
import {
  validate,
  minWorks,
  hash,
  model,
  plainTitle,
  titleKey,
  getKey,
  event,
  problem,
  counts,
  atomic,
  transport,
} from './core.js'
import { discover, candidates, affiliation } from './sources.js'
import { loadFellows, matchFellows, verifyFellows } from './fellows.js'
import { readPdf } from './reader.js'
import { judge, systemPrompt } from './agent.js'
import { renderReport } from './report.js'
import { assessNotableCitation } from './notability.js'

const sharedRules = [
  '从 Semantic Scholar 每篇最多读取前 500 条后续记录。合并相同 DOI、ACL ID、arXiv ID 或规范化题名。只核查晚于代表作年份、截止年以内且能构建指定 PDF 链接的论文。同年因先后不明整年排除。',
  '优先选择没有重名合作者的论文，其次为 ACL Fellow 名录姓名命中，最后按引文索引的被引量降序。同名线索只用于排序。机构列出的是整篇署名信息，头衔不代表个人发言，也可能晚于引用年份。后续论文年份取索引记录，可能早于实际阅读的会议版。',
  '按代表作与后续论文配对计数，一对仅记一次。先核书目，再看正文及可识别附录的最多 8 处窗口。初读约 460 字符，必要时扩至约 1400 字符。扫描件、版式错位、改题版本或同姓同年等可能造成漏判。',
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

export function newRun(raw) {
  const input = validate(raw)
  return {
    id: new Date().toISOString().replace(/\D/g, '').slice(0, 14) + '-' + crypto.randomUUID().slice(0, 8),
    createdAt: new Date().toISOString(),
    model,
    status: 'running',
    input,
    rules: input.authorId ? openAlexRules : aclRules,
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
  const { outputs, ...summary } = run
  const parts = [
    renderReport(run),
    run.input,
    run.evidence,
    run.stats,
    run.events,
    { systemPrompt, outputs },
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
async function investigate(run, w, p, registry, io, key, signal) {
  const id = 'E' + String(run.evidence.length + 1).padStart(2, '0')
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
  }
  event(run, '核查', '读取后续论文', id + ' · ' + e.title, e.url)
  try {
    await affiliation(e, io, p.externalIds || {})
  } catch (err) {
    e.identityIssue = '机构未确认 · ' + err.message
    problem(run, id + ' · 引用者身份补查受限 · ' + err.message)
    event(run, '身份', '机构补查失败', id + ' · ' + err.message, e.identityUrl || e.url)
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
  for (const v of p.versions) {
    signal.throwIfAborted()
    if (e.attempts.length)
      event(run, '核查', '切换公开版本', id + ' · ' + e.reason + ' 改查 ' + v.version, v.pdf)
    const attempt = { ...v }
    e.attempts.push(attempt)
    let data
    try {
      const bytes = await io.pdf(v.pdf)
      attempt.sha256 = hash(bytes)
      data = await readPdf(bytes, w)
      if (data.head && !sameTitle(data.head, e.title)) throw Error('PDF 首页题名与索引不符')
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
    e.windows = data.windows.map(({ page, section, marker, context }) => ({
      page,
      section,
      marker,
      context,
    }))
    Object.assign(e, e.windows[0])
    event(
      run,
      '核查',
      '定位引文',
      id + ' · ' + data.anchor + ' · 找到 ' + data.windows.length + ' 处正文语境',
      v.pdf,
    )
    const decision = await judge(run, e, w, data.windows, key, signal)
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
  event(
    run,
    '判读',
    e.status === '未知' ? '停止推断' : e.status === '支持' ? '纳入证据' : '过滤引用',
    id + ' · ' + e.reason,
    e.pdf || e.url,
  )
  return e
}

export async function survey(
  run,
  {
    root = '.local/runs',
    signal = new AbortController().signal,
    onChange = () => {},
    key = getKey(),
  } = {},
) {
  const io = transport(run, signal)
  const checkpoint = async () => {
    await save(run, root)
    onChange(run)
  }
  try {
    event(run, '任务', '开始探索', run.input.name + ' · ' + run.input.from + '–' + run.input.to)
    if (!key) problem(run, '未配置 DEEPSEEK_API_KEY_NLP。只检索与定位，自动判读将标为未知。')
    await discover(run, io)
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
    for (const w of selectedWorks) {
      signal.throwIfAborted()
      let rows
      try {
        rows = await candidates(run, w, io, (a) => matchFellows(a, registry.entries))
      } catch (err) {
        problem(run, w.title + ' · 引文检索失败 · ' + err.message)
        continue
      }
      if (!rows.length) problem(run, w.title + ' · 筛选后没有可读候选')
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
      for (const p of rows) {
        signal.throwIfAborted()
        const e = await investigate(run, w, p, registry, io, key, signal)
        signal.throwIfAborted()
        run.evidence.push(e)
        await checkpoint()
      }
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
