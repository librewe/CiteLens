// Offline replay of the reading policy on an archived run.
//
// An archive records, for every citing paper that was read, the located
// citation contexts and the final verdict. The citation index was not asked
// for contexts in those runs, so the replay uses a short snippet around each
// located marker as a stand-in for the index context. It answers two things
// without any network or model call:
//   1. how verdicts are distributed over the triage strata, and
//   2. with the archived reads as the pool and a smaller budget per work,
//      how many supporting records each reading order would have reached.
// The pool is only what the archived run happened to read, so the result is a
// lower bound on the difference, not a measurement of a live run.
import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { classify, emptyTally, record, merge, plan, strata, stratumLabel } from './strategy.js'
import { titleProfile } from './agent.js'

const snippetWidth = 100

/** A stand-in for the index context: text close to the citation marker. */
export function snippet(window, width = snippetWidth) {
  const context = String(window?.context ?? ''),
    at = context.indexOf(window?.marker ?? '\u0000')
  if (at < 0) return context.slice(0, width * 2)
  return context.slice(Math.max(0, at - width), at + window.marker.length + width)
}

/** Rebuild the candidate pool of one work from its archived evidence. */
export function poolOf(run, work) {
  const names = work.profile?.names ?? titleProfile(work).names
  return run.evidence
    .filter((e) => e.target === work.doi)
    .map((e) => {
      const listed = (work.candidates ?? []).find((c) => c.doi === e.doi || c.title === e.title)
      const paper = {
        id: e.id,
        title: e.title,
        status: e.status,
        citationCount: listed?.count ?? 0,
        people: e.people ?? [],
        overlap: e.overlap ?? [],
        contexts: (e.windows ?? []).map((w) => snippet(w)),
        intents: [],
        isInfluential: false,
      }
      paper.triage = classify(paper, names)
      return paper
    })
}

export function replay(run) {
  const cell = () => ({ read: 0, hit: 0, miss: 0, void: 0 })
  const layers = Object.fromEntries(strata.map((s) => [s.key, cell()]))
  const pools = run.works
    .filter((w) => w.selected !== false)
    .map((w) => ({ work: w, pool: poolOf(run, w) }))
  for (const { pool } of pools)
    for (const p of pool) {
      const c = layers[p.triage.stratum]
      c.read++
      c[p.status === '支持' ? 'hit' : p.status === '过滤' ? 'miss' : 'void']++
    }
  const most = Math.max(0, ...pools.map(({ pool }) => pool.length)),
    curve = []
  for (let budget = 1; budget <= most; budget++) {
    const row = { budget, read: 0, fixed: 0, adaptive: 0, fixedIds: [], adaptiveIds: [] },
      carry = emptyTally()
    for (const { pool } of pools) {
      const count = Math.min(budget, pool.length),
        tally = emptyTally()
      row.read += count
      // Fixed order: the order in which the archived run read them.
      for (const p of pool.slice(0, count))
        if (p.status === '支持') {
          row.fixed++
          row.fixedIds.push(p.id)
        }
      for (const p of pool) p.read = false
      const { picks } = plan(pool, {
        tally,
        carry,
        count,
        seats: budget >= 4 ? Math.max(1, Math.round(budget / 4)) : 0,
        floor: 0,
      })
      for (const { paper, stratum } of picks) {
        record(tally, stratum, paper.status)
        if (paper.status === '支持') {
          row.adaptive++
          row.adaptiveIds.push(paper.id)
        }
      }
      merge(carry, tally)
    }
    curve.push(row)
  }
  return {
    run: run.id,
    works: pools.length,
    reads: run.evidence.length,
    supports: run.evidence.filter((e) => e.status === '支持').length,
    snippetWidth,
    layers,
    curve,
  }
}

export function replayTable(result) {
  const lines = [
    `归档 ${result.run}：${result.works} 篇代表作，已读 ${result.reads} 篇，正向证据 ${result.supports} 条。`,
    '',
    '| 分层（按引文标记前后 ' +
      result.snippetWidth +
      ' 字符判定） | 已读 | 支持 | 过滤 | 未知 | 支持率 |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
  ]
  for (const s of strata) {
    const c = result.layers[s.key],
      judged = c.hit + c.miss
    lines.push(
      `| ${stratumLabel(s.key)} | ${c.read} | ${c.hit} | ${c.miss} | ${c.void} | ${judged ? Math.round((100 * c.hit) / judged) + '%' : '—'} |`,
    )
  }
  lines.push(
    '',
    '| 每篇阅读预算 | 总阅读数 | 固定排序找到的正向证据 | 自适应阅读找到的正向证据 |',
    '| ---: | ---: | ---: | ---: |',
  )
  for (const r of result.curve) lines.push(`| ${r.budget} | ${r.read} | ${r.fixed} | ${r.adaptive} |`)
  return lines.join('\n')
}

/**
 * Re-run the reading loop on an archive with no network and no model call.
 * Candidates, located contexts and verdicts are the archived ones; only the
 * reading order, follow-up and stop decisions come from the current policy.
 * The result is a normal run record marked with `replayOf`.
 */
export async function replayRun(archive, { limit = 4, extra = 0, root = '.local/runs' } = {}) {
  const { newRun, survey } = await import('./survey.js')
  const works = archive.works.filter((w) => w.selected !== false)
  const run = newRun({ ...archive.input, limit, extra, reading: 'adaptive', review: 'off' })
  run.replayOf = archive.id
  const idsOf = (e) => {
    const ids = { DOI: e.doi }
    for (const a of e.attempts ?? []) {
      const acl = a.pdf?.match(/aclanthology\.org\/([\w.-]+?)\.pdf/)?.[1],
        arxiv = a.pdf?.match(/arxiv\.org\/pdf\/([\w.]+?)(?:v\d+)?$/)?.[1]
      if (acl) ids.ACL = acl
      if (arxiv) ids.ArXiv = arxiv
    }
    return ids
  }
  const byPdf = new Map(),
    byPair = new Map(),
    byDoi = new Map()
  for (const e of archive.evidence) {
    for (const a of e.attempts ?? []) byPdf.set(a.pdf + ' ' + e.target, e)
    byPair.set(e.title + ' ' + e.target, e)
    if (e.doi) byDoi.set(e.doi.toLowerCase(), e)
  }
  const fellows = new Map()
  for (const e of archive.evidence)
    for (const p of e.people ?? []) fellows.set(p.name, { name: p.name, org: p.org ?? '', year: p.year })
  const years = [...new Set([...fellows.values()].map((p) => p.year))]
  const directory =
    '<div class="mw-parser-output">' +
    years
      .map(
        (year) =>
          `<h2>${year} Fellows</h2>${[...fellows.values()]
            .filter((p) => p.year === year)
            .map((p) => `<ul><li>${p.name}<ul><li>${p.org}</li></ul></li></ul>`)
            .join('')}`,
      )
      .join('') +
    '</div>'
  let target
  const io = {
    isCached: async () => true,
    text: async () => directory,
    pdf: async (url) => Buffer.from(url),
    json: async (url) => {
      const cites = decodeURIComponent(url).match(/paper\/DOI:(.+?)\/citations/)?.[1]
      if (cites) {
        const work = works.find((w) => w.doi === cites)
        return {
          data: archive.evidence
            .filter((e) => e.target === cites)
            .map((e) => ({
              contexts: (e.windows ?? []).map((w) => snippet(w)),
              intents: [],
              isInfluential: false,
              citingPaper: {
                title: e.title,
                year: e.year,
                citationCount:
                  (work.candidates ?? []).find((c) => c.doi === e.doi || c.title === e.title)?.count ?? 0,
                authors: e.authors.map((a) => ({ name: a.name, authorId: a.id })),
                externalIds: idsOf(e),
              },
            })),
        }
      }
      const doi = url.match(/openalex\.org\/works\/https:\/\/doi\.org\/(.+)$/)?.[1]
      const e = doi && byDoi.get(decodeURIComponent(doi).toLowerCase())
      if (e)
        return {
          title: e.title,
          authorships: e.authors.map((a) => ({
            author: { display_name: a.name, id: a.openalex ?? '' },
            raw_author_name: a.name,
            institutions: (a.affiliations ?? []).map((name) => ({ display_name: name })),
            raw_affiliation_strings: [],
          })),
        }
      if (url.includes('/authors?')) return { results: [] }
      throw Error('离线回放没有这条记录')
    },
  }
  const read = async (bytes, work) => {
    const e = byPdf.get(bytes.toString() + ' ' + work.doi)
    const attempt = e?.attempts.find((a) => a.pdf === bytes.toString())
    if (!e || (e.pdf !== attempt.pdf && /失败/.test(attempt.reason ?? '')))
      throw Error(String(attempt?.reason ?? '归档中没有该版本').replace(/^版本获取或解析失败 · /, ''))
    if (e.pdf !== attempt.pdf || !e.windows?.length)
      return { head: '', windows: [], reason: e.windows?.length ? attempt.reason : e.reason }
    target = work
    return {
      head: '',
      reference: e.reference,
      anchor: e.anchor,
      // Only the judged window keeps its expanded text in an archive.
      windows: e.windows.map((w) => ({
        ...w,
        expanded:
          e.quote && !w.context.includes(e.quote) && w.page === e.page && e.context?.includes(w.marker)
            ? e.context
            : w.context,
      })),
    }
  }
  // The model's part is replayed: each judgement returns the archived verdict.
  const ask = async (key, payload, signal, system) => {
    if (system) throw Error('离线回放不调用模型')
    const e = byPair.get(payload.citing + ' ' + target.doi)
    if (!e || !e.quote || e.status === '未知')
      return { text: JSON.stringify({ action: 'stop', reason: e?.reason }) }
    // The archived verdict was reached after expanding the context.
    if (!payload.windows.some((w) => w.context.includes(e.quote)))
      return { text: JSON.stringify({ action: 'expand', reason: '首轮语境不含判断所需的句子' }) }
    return {
      text: JSON.stringify({
        action: 'decide',
        index: Math.max(
          0,
          payload.windows.findIndex((w) => w.context.includes(e.quote)),
        ),
        quote: e.quote,
        tags: e.tags,
        reason: e.reason,
      }),
    }
  }
  run.issues.push(
    `离线回放：候选池、正文定位与判读结论取自归档 ${archive.id}（原运行每篇固定读 ${archive.input.limit} 篇），本次未联网、未调用模型，只有阅读顺序、补查与停止由当前策略决定。引文索引语境以归档中引文标记前后 ${snippetWidth} 字符代替；贡献画像仅据题名推断，未做反方复审，未查询高被引学者线索。`,
  )
  await survey(run, {
    root,
    key: 'replay',
    io,
    ask,
    read,
    locked: {
      works: works.map(({ found, unique, eligible, source, candidates, ...w }) => w),
      pool: archive.pool,
    },
  })
  return run
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const dir = process.argv[2]
  if (!dir) {
    console.error(
      '用法：npm run replay -- runs/<归档目录> [输出.json]\n      npm run replay -- runs/<归档目录> --run [每篇首批篇数] [补查上限]',
    )
    process.exit(1)
  }
  const archive = JSON.parse(await readFile(dir.replace(/\/$/, '') + '/run.json', 'utf8'))
  const flag = process.argv.indexOf('--run')
  if (flag > 0) {
    // npm run replay -- runs/<id> --run [每篇首批篇数] [补查上限]
    const run = await replayRun(archive, {
      limit: Number(process.argv[flag + 1] || 4),
      extra: Number(process.argv[flag + 2] || 0),
    })
    console.log(
      `已生成回放记录 .local/runs/${run.id}：读 ${run.evidence.length} 篇，正向证据 ${run.stats.supported} 条（原归档读 ${archive.evidence.length} 篇，正向证据 ${archive.stats.supported} 条）。`,
    )
  } else {
    const result = replay(archive)
    console.log(replayTable(result))
    if (process.argv[3]) await writeFile(process.argv[3], JSON.stringify(result, null, 2) + '\n')
  }
}
