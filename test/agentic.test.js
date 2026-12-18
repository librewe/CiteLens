import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apiUrl, validate } from '../src/core.js'
import { newRun, survey } from '../src/survey.js'
import { candidates, dedup, coverageOrder, discover, reputation } from '../src/sources.js'
import { replay, replayRun, replayTable } from '../src/replay.js'
import {
  applyReview,
  cocited,
  jsonText,
  labelDirections,
  ownName,
  profileWork,
  prompts,
  reviewSupport,
  titleProfile,
  verifyProfile,
} from '../src/agent.js'
import input from '../examples/chen.json' with { type: 'json' }

const signal = new AbortController().signal
const reply = (obj) => async () => ({ text: JSON.stringify(obj) })

test('新配置项有默认值与范围，旧配置保持可用', () => {
  const { reading, review, extra, ...legacy } = input
  const base = validate(legacy)
  assert.equal(base.reading, 'adaptive')
  assert.equal(base.review, 'on')
  assert.equal(base.extra, 0)
  assert.equal(validate({ ...input, reading: 'cited', review: 'off', extra: 12 }).extra, 12)
  assert.equal(validate({ ...input, order: 'coverage' }).order, 'coverage')
  assert.throws(() => validate({ ...input, reading: 'random' }))
  assert.throws(() => validate({ ...input, review: 'maybe' }))
  assert.throws(() => validate({ ...input, extra: 25 }))
  assert.throws(() => validate({ ...input, extra: 1.5 }))
  assert.deepEqual(Object.keys(prompts), ['judge', 'profile', 'direction', 'review'])
})

test('贡献画像：专有名称必须在题名或摘要中逐字出现，模型不可用时退回题名规则', async () => {
  const work = {
    title: 'WebSRC: A Dataset for Web-Based Structural Reading Comprehension',
    abstract: 'We introduce WebSRC, a dataset of 400K question-answer pairs collected from web pages.',
  }
  const checked = verifyProfile(
    {
      types: ['dataset', 'method', 'nonsense'],
      names: ['WebSRC', 'H-PLM', 'x'],
      contribution: '发布网页结构化阅读理解数据集',
      expect: ['数据复用', '背景提及'],
    },
    work,
  )
  assert.deepEqual(checked.types, ['dataset', 'method'])
  // H-PLM is not in the supplied text, so the program drops it.
  assert.deepEqual(checked.names, ['WebSRC'])
  assert.deepEqual(checked.expect, ['数据复用'])
  assert.equal(verifyProfile({ types: ['paper'], contribution: '一个贡献' }, work), '贡献类型无效')
  assert.equal(verifyProfile({ types: ['method'], contribution: '' }, work), '贡献概括缺失或过长')

  assert.deepEqual(titleProfile(work).types, ['dataset'])
  assert.deepEqual(titleProfile(work).names, ['WebSRC'])
  assert.deepEqual(titleProfile({ title: 'Line Graph Enhanced Text-to-SQL Model' }).types, ['method'])

  const run = newRun({ ...input, modelBudget: 5 })
  run.works = [work]
  const profile = await profileWork(
    run,
    work,
    'key',
    signal,
    reply({ types: ['dataset'], names: [], contribution: '发布网页结构化阅读理解数据集', expect: [] }),
  )
  assert.equal(profile.source, 'model')
  // The title alias is restored even when the model omitted it.
  assert.deepEqual(profile.names, ['WebSRC'])
  assert.equal(run.outputs[0].id, 'W1#profile')
  assert.equal(run.outputs[0].kind, 'profile')
  assert.equal(run.stats.calls, 1)

  const offline = await profileWork(run, work, '', signal)
  assert.equal(offline.source, 'title')
  const broken = await profileWork(run, work, 'key', signal, async () => ({ text: 'not json' }))
  assert.equal(broken.source, 'title')
  assert.equal(run.outputs.at(-1).error, '模型返回格式无效')
  run.stats.calls = 5
  assert.equal((await profileWork(run, work, 'key', signal, reply({}))).source, 'title')
  assert.equal(run.stats.calls, 5)
})

test('方向覆盖选篇：模型只标注方向，入选由程序规则决定', async () => {
  const list = [
    { title: 'SQL A', count: 300 },
    { title: 'SQL B', count: 200 },
    { title: 'SQL C', count: 150 },
    { title: 'Web A', count: 90 },
    { title: 'Dialogue A', count: 12 },
  ]
  const labels = ['语义解析', '语义解析', '语义解析', '网页理解', '对话系统']
  list.forEach((w, j) => (w.direction = labels[j]))
  const { order, seats, skipped, floor } = coverageOrder(list, 3)
  assert.equal(floor, 30)
  // One seat per direction above the floor; the low-cited direction gets none.
  assert.deepEqual(
    seats.map((w) => w.title),
    ['SQL A', 'Web A'],
  )
  assert.deepEqual(skipped, ['对话系统'])
  assert.deepEqual(
    order.slice(0, 3).map((w) => w.title),
    ['SQL A', 'Web A', 'SQL B'],
  )

  const run = newRun({ ...input, modelBudget: 5 })
  const good = {
    labels: labels.map((direction, index) => ({ index, direction })),
  }
  assert.deepEqual(await labelDirections(run, list, 'key', signal, reply(good)), labels)
  assert.equal(run.outputs[0].id, 'S#direction')
  // Incomplete, duplicated or malformed labels are rejected as a whole.
  assert.equal(
    await labelDirections(run, list, 'key', signal, reply({ labels: good.labels.slice(1) })),
    null,
  )
  assert.equal(
    await labelDirections(
      run,
      list,
      'key',
      signal,
      reply({ labels: [...good.labels.slice(0, 4), { index: 0, direction: '重复' }] }),
    ),
    null,
  )
  assert.equal(await labelDirections(run, list.slice(0, 2), 'key', signal, reply(good)), null)
  assert.equal(await labelDirections(run, list, '', signal, reply(good)), null)
})

test('非对称复审：只能维持、收窄、改判或存疑，不能新增正向标签', async () => {
  const run = newRun({ ...input, modelBudget: 20 })
  const target = {
    title: 'WebSRC',
    profile: { types: ['dataset'], names: ['WebSRC'], contribution: '数据集' },
  }
  const decision = {
    id: 'E07',
    title: 'Citing',
    status: '支持',
    tags: ['方法采用', '数据复用'],
    quote: 'We evaluate on WebSRC (Chen et al., 2021).',
    reason: '使用了数据。',
    page: 5,
    section: '实验',
  }
  const windows = [{ context: decision.quote, expanded: 'Longer. ' + decision.quote + ' More.' }]
  const ask = (obj) => reviewSupport(run, decision, target, decision, windows, 'key', signal, reply(obj))

  const narrow = await ask({
    verdict: 'narrow',
    tags: ['数据复用', '正面评价'],
    reason: '只用了数据集，没有采用方法。',
  })
  assert.equal(narrow.verdict, 'narrow')
  // 正面评价 was not in the first decision, so the reviewer cannot add it.
  assert.deepEqual(narrow.tags, ['数据复用'])
  const log = run.outputs.at(-1)
  assert.equal(log.id, 'E07#review')
  assert.equal(log.payload.window.context, windows[0].expanded)
  assert.deepEqual(log.payload.profile.types, ['dataset'])

  assert.equal(
    (await ask({ verdict: 'uphold', tags: [], reason: '片段明确写明在该数据上评测。' })).verdict,
    'uphold',
  )
  assert.equal(
    (await ask({ verdict: 'narrow', tags: ['方法采用', '数据复用'], reason: '两个标签都成立。' }))
      .verdict,
    'uphold',
  )
  // A rejection must name a filter tag; otherwise it only raises a doubt.
  assert.equal(
    (await ask({ verdict: 'reject', tags: ['正面评价'], reason: '不成立但标签非法。' })).verdict,
    'doubt',
  )
  assert.equal((await ask({ verdict: 'narrow', tags: [], reason: '没有一个成立。' })).verdict, 'doubt')
  assert.equal((await ask({ verdict: 'uphold', tags: [], reason: '' })).verdict, 'skipped')
  assert.equal((await ask({ verdict: 'approve', tags: [], reason: '未知结论类型。' })).verdict, 'skipped')

  const reject = await ask({ verdict: 'reject', tags: ['基线比较'], reason: '只是在表格中对比成绩。' })
  assert.deepEqual(reject.before, ['方法采用', '数据复用'])
  const e = applyReview({ ...decision }, reject)
  assert.equal(e.status, '过滤')
  assert.deepEqual(e.tags, ['基线比较'])
  assert.match(e.reason, /^复审改判：只是在表格中对比成绩。（初判为方法采用、数据复用：使用了数据。）/)
  assert.equal(e.quote, decision.quote)
  const kept = applyReview({ ...decision }, narrow)
  assert.equal(kept.status, '支持')
  assert.deepEqual(kept.tags, ['数据复用'])
})

test('高被引线索按作者 ID 查询，带同名合并提醒，连续失败后停止查询', async () => {
  const e = {
    authors: [
      { name: 'Ada Stone', openalex: 'https://openalex.org/A1' },
      { name: 'Ben Low', openalex: 'https://openalex.org/A2' },
      { name: 'Wei Wang', openalex: 'https://openalex.org/A3' },
      { name: 'No Id' },
    ],
  }
  let asked
  const scholars = await reputation(e, {
    json: async (url) => {
      asked = url
      return {
        results: [
          {
            id: 'https://openalex.org/A1',
            summary_stats: { h_index: 88 },
            cited_by_count: 40000,
            works_count: 300,
          },
          {
            id: 'https://openalex.org/A2',
            summary_stats: { h_index: 12 },
            cited_by_count: 500,
            works_count: 30,
          },
          {
            id: 'https://openalex.org/A3',
            summary_stats: { h_index: 140 },
            cited_by_count: 90000,
            works_count: 4000,
          },
          { id: 'https://openalex.org/A9', summary_stats: { h_index: 99 } },
        ],
      }
    },
  })
  assert.match(asked, /authors\?filter=ids\.openalex:A1\|A2\|A3&/)
  assert.deepEqual(
    scholars.map((s) => [s.name, s.h]),
    [
      ['Wei Wang', 140],
      ['Ada Stone', 88],
    ],
  )
  assert.match(scholars[0].caution, /可能合并了同名学者/)
  assert.equal(scholars[1].caution, '')
  assert.equal(e.scholars, scholars)

  const state = {},
    failing = {
      json: async () => {
        throw Error('HTTP 429')
      },
    }
  await assert.rejects(reputation(e, failing, state))
  assert.equal(state.off, undefined)
  await assert.rejects(reputation(e, failing, state))
  assert.equal(state.off, true)
  assert.deepEqual(await reputation(e, failing, state), [])
  assert.deepEqual(await reputation({ authors: [{ name: 'No Id' }] }, failing, {}), [])
})

// ---------------------------------------------------------------------------
// End-to-end offline world: two representative works, ten citing papers each.
// The most-cited citing papers only mention the target; substantive use sits in
// low-cited papers that the index marks with usage contexts.
// ---------------------------------------------------------------------------
const authorId = 'A123456789'
const worldInput = {
  ...input,
  name: 'Ada Lovelace',
  english: 'Ada Lovelace',
  institution: 'Analytical Engine Institute',
  authorId,
  profile: '',
  from: 2019,
  to: 2021,
  until: 2025,
  coauthor: '',
  focus: '',
  works: 2,
  limit: 4,
  extra: 4,
  httpBudget: 400,
  modelBudget: 60,
  source: 'both',
}
const targets = [
  {
    id: 'W1',
    title: 'TableNet: A Dataset for Table Reasoning',
    doi: '10.1000/tablenet',
    year: 2020,
    cited: 300,
  },
  {
    id: 'W2',
    title: 'GraphSQL: Line Graph Parsing for Text-to-SQL',
    doi: '10.1000/graphsql',
    year: 2021,
    cited: 200,
  },
]
function world() {
  const citing = (t, j) => {
    const alias = t.title.split(':')[0],
      // j 0..5: highly cited, background mention only. j 6..9: low cited, real use.
      uses = j >= 6,
      marker = '(Lovelace et al., ' + t.year + ')',
      sentence = uses
        ? `We train and evaluate our model on ${alias} ${marker} with the official split.`
        : `Many resources have been proposed for this problem, for example ${alias} ${marker} and others.`
    return {
      contexts: j === 5 ? [] : [sentence],
      intents: uses ? ['methodology'] : j === 5 ? [] : ['background'],
      isInfluential: j === 9,
      sentence,
      marker,
      uses,
      citingPaper: {
        paperId: t.id + 'c' + j,
        title: `${alias} follow-up study number ${j}`,
        year: 2023,
        citationCount: uses ? 9 - j : 900 - j * 100,
        authors: [{ name: `Author ${t.id}${j}`, authorId: '1' }],
        externalIds: { ArXiv: `23${t.id === 'W1' ? '01' : '02'}.0000${j}` },
      },
    }
  }
  const cites = Object.fromEntries(
    targets.map((t) => [t.doi, Array.from({ length: 10 }, (_, j) => citing(t, j))]),
  )
  const byPdf = new Map()
  for (const rows of Object.values(cites))
    for (const row of rows) byPdf.set('https://arxiv.org/pdf/' + row.citingPaper.externalIds.ArXiv, row)
  const log = { pdfs: [], reviews: 0, fields: '' }
  const io = {
    text: async () => {
      throw Error('离线')
    },
    isCached: async () => false,
    pdf: async (url) => {
      log.pdfs.push(url)
      return Buffer.from(url)
    },
    json: async (url) => {
      const u = new URL(url)
      if (u.pathname === '/works' && u.searchParams.get('filter')?.startsWith('author.id:'))
        return {
          meta: { count: 2 },
          results: targets.map((t) => ({
            id: 'https://openalex.org/' + t.id,
            title: t.title,
            publication_year: t.year,
            doi: 'https://doi.org/' + t.doi,
            cited_by_count: t.cited,
            type: 'article',
            abstract_inverted_index: { We: [0], present: [1], [t.title.split(':')[0]]: [2] },
            authorships: [
              {
                author: { id: 'https://openalex.org/' + authorId, display_name: 'Ada Lovelace' },
                raw_author_name: 'Ada Lovelace',
                author_position: 'first',
                is_corresponding: false,
                institutions: [{ display_name: 'Analytical Engine Institute' }],
                raw_affiliation_strings: [],
                affiliations: [],
              },
            ],
          })),
        }
      if (u.hostname === 'api.semanticscholar.org') {
        const doi = decodeURIComponent(u.pathname).match(/DOI:(.+)\/citations/)[1]
        log.fields = u.searchParams.get('fields')
        return {
          data: cites[doi].map(({ contexts, intents, isInfluential, citingPaper }) => ({
            contexts,
            intents,
            isInfluential,
            citingPaper,
          })),
        }
      }
      // Identity lookups are not part of this scenario.
      throw Error('HTTP 404')
    },
  }
  const read = async (bytes) => {
    const row = byPdf.get(bytes.toString())
    return {
      head: '',
      reference: 'Lovelace et al.',
      anchor: row.marker,
      windows: [
        {
          page: 3,
          section: row.uses ? '实验' : '相关工作',
          marker: row.marker,
          context: row.sentence,
          expanded: row.sentence,
        },
      ],
    }
  }
  const ask = async (key, payload, signal, system) => {
    if (system === prompts.profile)
      return {
        text: JSON.stringify({
          types: [/Dataset/.test(payload.title) ? 'dataset' : 'method'],
          names: [payload.title.split(':')[0]],
          contribution: '提出 ' + payload.title.split(':')[0] + ' 并公开',
          expect: [],
        }),
      }
    if (system === prompts.review) {
      log.reviews++
      // The reviewer narrows "method adoption" claims on a dataset paper.
      const dataset = payload.profile.types[0] === 'dataset'
      return {
        text: JSON.stringify(
          dataset && payload.claim.tags.includes('方法采用')
            ? {
                verdict: 'narrow',
                tags: ['数据复用'],
                reason: '目标贡献是数据集，片段只说明在其上训练评测。',
              }
            : {
                verdict: 'uphold',
                tags: payload.claim.tags,
                reason: '片段明确写明在该资源上训练与评测。',
              },
        ),
      }
    }
    const w = payload.windows[0],
      uses = /We train and evaluate/.test(w.context)
    return {
      text: JSON.stringify({
        action: 'decide',
        index: 0,
        quote: w.context,
        tags: uses ? ['方法采用', '数据复用'] : ['背景提及'],
        reason: uses ? '引用方在该资源上训练并评测模型。' : '仅在相关工作中列举，属于背景提及。',
      }),
    }
  }
  return { io, read, ask, log }
}

test('同一公开版本的不同题名与 DOI 在选读前合并，保留各版本的题名和线索', () => {
  const rows = [
    {
      title: 'AutoDroid: LLM-powered Task Automation in Android',
      paperId: 'published',
      externalIds: { DOI: '10.1145/3636534.3649379' },
      openAccessPdf: { url: 'https://arxiv.org/pdf/2308.15272.pdf' },
      contexts: ['published'],
    },
    {
      title: 'Empowering LLM to use Smartphone for Intelligent Task Automation',
      paperId: 'preprint',
      externalIds: { DOI: '10.48550/arXiv.2308.15272' },
      contexts: ['preprint'],
    },
    { title: 'Earlier title', paperId: 'v1', externalIds: { ArXiv: '2308.15272v1' } },
    { title: 'Another mobile automation study', paperId: 'other', externalIds: { ArXiv: '2308.15273' } },
  ]
  const papers = dedup(rows, 'both')
  assert.equal(papers.length, 2)
  const merged = papers.find((p) => p.ids.includes('published'))
  assert.equal(merged.ids.length, 3)
  assert.deepEqual(new Set(merged.titles), new Set(rows.slice(0, 3).map((p) => p.title)))
  assert.deepEqual(new Set(merged.contexts), new Set(['published', 'preprint']))
})

test('不同链接下载到相同 PDF 时每篇代表作只判读一次，跨代表作分别判读', async () => {
  const root = await mkdtemp(join(tmpdir(), 'citelens-dedup-'))
  try {
    const { io, read, ask } = world()
    const run = newRun({ ...worldInput, reading: 'cited', review: 'off', extra: 0 })
    const pdf = io.pdf
    io.pdf = (url) => pdf(url.replace(/23(01|02)\.0000[01]$/, '2301.00000'))
    await survey(run, { root, signal, key: 'test-key', io, read, ask })
    assert.equal(run.evidence.length, 6)
    for (const w of run.works) {
      const entries = run.evidence.filter((e) => e.target === w.doi)
      assert.equal(new Set(entries.map((e) => e.sha256)).size, 3)
      assert.equal(w.candidates.filter((p) => p.selected).length, 3)
      assert.ok(w.candidates.some((p) => p.duplicateOf === entries[0].id))
    }
    assert.equal(run.events.filter((e) => e.action === '合并重复全文').length, 2)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('离线全流程：同样的首批预算下，自适应阅读读到实质使用，固定被引排序读不到', async () => {
  const root = await mkdtemp(join(tmpdir(), 'citelens-agentic-'))
  try {
    const { io, read, ask, log } = world()
    const run = newRun(worldInput)
    await survey(run, { root, signal, key: 'test-key', io, read, ask })
    assert.equal(run.status, 'partial', run.issues.join('\n'))
    assert.equal(run.works.length, 2)
    assert.equal(run.works[0].profile.source, 'model')
    assert.deepEqual(run.works[0].profile.types, ['dataset'])
    assert.equal(run.works[0].abstract, 'We present TableNet')

    const first = run.evidence.filter((e) => e.target === targets[0].doi)
    // First batch: 1 prestige seat + 3 yield seats; 3 supports reach the goal, so no follow-up.
    assert.equal(first.length, 4)
    assert.deepEqual(
      first.map((e) => e.channel),
      ['prestige', 'yield', 'yield', 'yield'],
    )
    assert.equal(first[0].status, '过滤')
    assert.equal(first[0].stratum, 'background')
    assert.deepEqual(
      first.slice(1).map((e) => [e.status, e.stratum, e.round]),
      Array(3).fill(['支持', 'use', 1]),
    )
    assert.match(first[1].triage.why, /收益席位：实质使用线索层预期收益/)
    // The index marked one paper as highly influential, so it is read first in its stratum.
    assert.match(first[1].title, /number 9/)
    // Dataset paper: the reviewer narrows "method adoption" to "data reuse".
    assert.deepEqual(first[1].tags, ['数据复用'])
    assert.equal(first[1].review.verdict, 'narrow')
    assert.equal(run.works[0].reading.rounds, 1)
    assert.match(run.works[0].reading.stop, /达到每篇 3 条的目标/)

    // Method paper: the claim is upheld as is.
    const second = run.evidence.filter((e) => e.target === targets[1].doi)
    assert.deepEqual(second[1].tags, ['方法采用', '数据复用'])
    assert.equal(second[1].review.verdict, 'uphold')
    assert.equal(log.reviews, 6)
    assert.equal(log.pdfs.length, 8)

    const decisions = run.events.filter((e) => e.decision)
    const actions = decisions.map((e) => e.action)
    assert.equal(actions.filter((a) => a === '制定阅读计划').length, 2)
    assert.equal(actions.filter((a) => a === '停止补查').length, 2)
    assert.equal(actions.filter((a) => a === '复审收窄').length, 3)
    const planned = decisions.find((e) => e.action === '制定阅读计划')
    assert.match(planned.decision.trigger, /实质使用线索 0\.50/)
    assert.match(log.fields, /contexts,intents,isInfluential/)
    assert.match(planned.decision.choice, /首批读 4 篇：声望席位 1，收益席位 3/)
    // The second work starts from experience carried over from the first.
    const later = decisions.filter((e) => e.action === '制定阅读计划')[1]
    assert.match(later.decision.trigger, /实质使用线索 0\.67/)
    assert.ok(run.events.some((e) => e.action === '候选分诊'))
    assert.ok(run.events.some((e) => e.action === '贡献画像' && /数据集/.test(e.detail)))

    assert.equal(run.yield.tracked, 8)
    assert.deepEqual(run.yield.channels.yield, { read: 6, hit: 6, miss: 0, void: 0 })
    assert.deepEqual(run.yield.channels.prestige, { read: 2, hit: 0, miss: 2, void: 0 })
    assert.equal(run.works[0].candidates.filter((c) => c.selected).length, 4)
    assert.ok(run.works[0].candidates.every((c) => c.stratum))

    const saved = JSON.parse(await readFile(join(root, run.id, 'outputs.json'), 'utf8'))
    assert.deepEqual(Object.keys(saved.prompts), ['judge', 'profile', 'direction', 'review'])
    assert.ok(saved.outputs.some((o) => o.kind === 'review'))

    // Ablation: the original fixed order reads the four most-cited papers and finds nothing.
    const fixedWorld = world()
    const fixed = newRun({ ...worldInput, reading: 'cited', review: 'off', extra: 0 })
    await survey(fixed, {
      root,
      signal,
      key: 'test-key',
      io: fixedWorld.io,
      read: fixedWorld.read,
      ask: fixedWorld.ask,
    })
    assert.equal(fixed.evidence.length, 8)
    assert.equal(fixed.evidence.filter((e) => e.status === '支持').length, 0)
    assert.equal(fixed.works[0].profile, undefined)
    assert.equal(fixedWorld.log.reviews, 0)
    assert.doesNotMatch(fixedWorld.log.fields, /contexts/)
    assert.equal(
      fixed.events.some((e) => e.action === '制定阅读计划'),
      false,
    )
    assert.equal(run.evidence.filter((e) => e.status === '支持').length, 6)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('首批证据不足时追加补查，名额或收益用尽后停止', async () => {
  const root = await mkdtemp(join(tmpdir(), 'citelens-agentic-'))
  try {
    const { io, read, ask } = world()
    // The index gives no context at all here, so triage cannot help and every
    // read turns out to be a background mention.
    const blindIo = {
      ...io,
      json: async (url) => {
        const data = await io.json(url)
        if (!url.includes('semanticscholar')) return data
        return {
          data: data.data
            .slice(0, 6)
            .map((row) => ({ ...row, contexts: [], intents: [], isInfluential: false })),
        }
      },
    }
    const run = newRun({ ...worldInput, limit: 2, extra: 3 })
    await survey(run, { root, signal, key: 'test-key', io: blindIo, read, ask })
    assert.ok(
      run.issues.some((s) => /引文索引未返回引用语境，候选无法分层/.test(s)),
      run.issues.join('\n'),
    )
    const first = run.evidence.filter((e) => e.target === targets[0].doi)
    assert.deepEqual(
      first.map((e) => e.round),
      [1, 1, 2, 2, 2],
    )
    assert.ok(first.every((e) => e.status === '过滤' && e.stratum === 'blind'))
    const reading = run.events.filter((e) => e.decision && e.stage === '阅读')
    assert.deepEqual(
      reading.slice(0, 4).map((e) => e.action),
      ['制定阅读计划', '决定继续补查', '追加补查', '停止补查'],
    )
    assert.match(reading[1].decision.trigger, /第 1 轮读 2 篇：支持 0，过滤 2，未知 0/)
    assert.match(run.works[0].reading.stop, /补查名额已用完/)
    // The second work inherits five misses: after its first batch the expected
    // yield is below the floor, so it stops without spending follow-up reads.
    const second = run.evidence.filter((e) => e.target === targets[1].doi)
    assert.equal(second.length, 2)
    assert.match(run.works[1].reading.stop, /预期收益最高仅 0\.1\d，低于 0\.2/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('方向覆盖接入作品发现：归类失败时退回原排序并记录', async () => {
  const { io } = world()
  const run = newRun({ ...worldInput, order: 'coverage' })
  await discover(run, io, async () => null)
  assert.equal(run.works.length, 2)
  assert.ok(run.issues.some((s) => /方向归类未完成/.test(s)))
})

test('离线回放：归档证据按分层统计，同样预算下比较两种阅读顺序', async () => {
  const archive = JSON.parse(await readFile('runs/20261215132642-8960c28e/run.json', 'utf8'))
  const result = replay(archive)
  assert.equal(result.reads, 48)
  assert.equal(result.supports, 5)
  // Every background-only read in the archive was filtered or unknown.
  assert.equal(result.layers.background.hit, 0)
  assert.ok(result.layers.background.read >= 20)
  assert.ok(result.layers.use.hit >= 4)
  // Reading everything gives the same total; the order only matters under a budget.
  const last = result.curve.at(-1)
  assert.equal(last.fixed, 5)
  assert.equal(last.adaptive, 5)
  for (const row of result.curve) assert.ok(row.adaptive >= row.fixed, JSON.stringify(row))
  assert.deepEqual(
    result.curve.slice(0, 4).map((row) => [row.read, row.fixed, row.adaptive]),
    [
      [6, 1, 2],
      [12, 1, 4],
      [18, 2, 5],
      [24, 2, 5],
    ],
  )
  assert.match(replayTable(result), /\| 4 \| 24 \| 2 \| 5 \|/)

  // The full loop on the same archive agrees with the pure policy replay.
  const root = await mkdtemp(join(tmpdir(), 'citelens-replay-'))
  try {
    const run = await replayRun(archive, { limit: 4, root })
    assert.equal(run.replayOf, archive.id)
    assert.match(run.issues[0], /^离线回放：/)
    assert.equal(run.evidence.length, 24)
    assert.equal(run.stats.supported, 5)
    // Replayed verdicts are the archived ones, including the one that needed expansion.
    for (const e of run.evidence) {
      const old = archive.evidence.find((v) => v.title === e.title && v.target === e.target)
      assert.equal(e.status, old.status, e.title)
      assert.deepEqual(e.tags, old.tags)
    }
    assert.ok(run.events.some((e) => e.action === '扩读上下文' && e.decision))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('模型接口可用环境变量替换：地址规范化、仅本机允许 http、回答可带代码块', () => {
  assert.equal(apiUrl(''), 'https://api.deepseek.com/chat/completions')
  assert.equal(apiUrl('https://llm.example.org/v1'), 'https://llm.example.org/v1/chat/completions')
  assert.equal(apiUrl('https://llm.example.org/v1/'), 'https://llm.example.org/v1/chat/completions')
  assert.equal(
    apiUrl('https://llm.example.org/v1/chat/completions'),
    'https://llm.example.org/v1/chat/completions',
  )
  assert.equal(apiUrl('http://127.0.0.1:8080/v1'), 'http://127.0.0.1:8080/v1/chat/completions')
  assert.throws(() => apiUrl('http://llm.example.org/v1'), /需使用 https/)
  assert.throws(() => apiUrl('https://user:pass@llm.example.org/v1'), /不能包含账号信息/)
  assert.throws(() => apiUrl('not a url'), /不是有效地址/)

  assert.equal(jsonText('{"a":1}'), '{"a":1}')
  assert.equal(jsonText('```json\n{"a":1}\n```'), '{"a":1}')
  assert.equal(jsonText('结果如下：{"a":{"b":2}} 以上。'), '{"a":{"b":2}}')
  assert.equal(jsonText('没有 JSON'), '没有 JSON')
})

test('引文索引不识别 DOI 时换用其他编号，仍失败才换索引，候选池保持完整', async () => {
  const citing = (j, extra = {}) => ({
    contexts: ['We build on Target (Ada, 2021) as our backbone.'],
    intents: ['methodology'],
    isInfluential: true,
    citingPaper: {
      paperId: 'p' + j,
      title: 'Follow-up ' + j,
      year: 2023,
      citationCount: j,
      authors: [{ name: 'Person ' + j }],
      externalIds: { ArXiv: '2301.0000' + j },
      ...extra,
    },
  })
  const work = () => ({
    year: 2021,
    doi: '10.18653/v1/2021.acl-long.1',
    title: 'Target: A Method',
    authors: ['Ada'],
  })
  const none = () => []
  const fail = (code) => {
    throw Error('HTTP ' + code)
  }

  // 1. The DOI is unknown to the index, the ACL id is not: contexts survive.
  let asked = []
  let run = newRun(input),
    w = work()
  let list = await candidates(
    run,
    w,
    {
      json: async (url) => {
        asked.push(url)
        if (url.includes('/paper/DOI:')) fail(404)
        assert.match(
          url,
          /\/paper\/ACL:2021\.acl-long\.1\/citations\?fields=.*contexts,intents,isInfluential/,
        )
        return { data: [citing(1), citing(2)] }
      },
    },
    none,
  )
  assert.equal(asked.length, 2)
  assert.equal(w.index, 'Semantic Scholar')
  assert.equal(list.length, 2)
  assert.ok(w.candidates.every((c) => c.stratum === 'use'))
  assert.ok(
    run.events.some((e) => e.action === '换用其他编号' && /ACL 编号/.test(e.detail ?? e.note ?? '')),
  )

  // 2. Neither id is known, the exact title is.
  run = newRun(input)
  w = work()
  list = await candidates(
    run,
    w,
    {
      json: async (url) => {
        if (url.includes('/paper/DOI:') || url.includes('/paper/ACL:')) fail(404)
        if (url.includes('/search/match?'))
          return {
            data: [
              { paperId: 'other', title: 'Target: Another Method' },
              { paperId: 'abc123', title: 'Target: A method' },
            ],
          }
        assert.match(url, /\/paper\/abc123\/citations\?/)
        return { data: [citing(3)] }
      },
    },
    none,
  )
  assert.equal(w.index, 'Semantic Scholar')
  assert.equal(list.length, 1)

  // 3. The index does not have the paper at all: the second index keeps the pool,
  // across pages, with ACL and arXiv versions, but without contexts.
  run = newRun(input)
  w = work()
  asked = []
  const oaWork = (j, more) => ({
    id: 'https://openalex.org/W90' + j,
    title: 'Citing ' + j,
    publication_year: 2022,
    cited_by_count: j,
    authorships: [{ author: { display_name: 'Writer ' + j } }],
    ...more,
  })
  list = await candidates(
    run,
    w,
    {
      json: async (url) => {
        asked.push(url)
        if (url.includes('semanticscholar')) fail(404)
        if (url.startsWith('https://api.openalex.org/works/https://doi.org/'))
          return { id: 'https://openalex.org/W777' }
        assert.match(url, /works\?filter=cites:W777&per_page=200&select=/)
        return url.endsWith('cursor=*')
          ? {
              meta: { next_cursor: 'c2' },
              results: [
                oaWork(1, { doi: 'https://doi.org/10.18653/v1/2022.acl-long.9' }),
                oaWork(2, { locations: [{ landing_page_url: 'https://arxiv.org/abs/2205.01234' }] }),
                oaWork(3, { doi: 'https://doi.org/10.1000/closed' }),
              ],
            }
          : {
              meta: { next_cursor: null },
              results: [
                oaWork(4, {
                  primary_location: { landing_page_url: 'https://aclanthology.org/2022.emnlp-main.5/' },
                }),
              ],
            }
      },
    },
    none,
  )
  assert.equal(w.index, 'OpenAlex')
  assert.equal(w.found, 4)
  assert.deepEqual(list.map((p) => p.title).sort(), ['Citing 1', 'Citing 2', 'Citing 4'])
  assert.ok(list.find((p) => p.title === 'Citing 4').versions[0].pdf.endsWith('/2022.emnlp-main.5.pdf'))
  assert.ok(w.candidates.every((c) => c.stratum === 'blind'))
  assert.equal(asked.filter((u) => u.includes('cites:')).length, 2)
  assert.ok(run.events.some((e) => e.action === '切换索引'))
  assert.ok(run.issues.some((x) => /未返回引用语境/.test(x)))

  // 4. A rate-limited index is not asked again under other names.
  run = newRun(input)
  w = work()
  asked = []
  await candidates(
    run,
    w,
    {
      json: async (url) => {
        asked.push(url)
        if (url.includes('semanticscholar')) fail(429)
        if (url.includes('/works/https://doi.org/')) return { id: 'https://openalex.org/W1' }
        return { meta: {}, results: [] }
      },
    },
    none,
  )
  assert.equal(asked.filter((u) => u.includes('semanticscholar')).length, 1)
  assert.equal(w.index, 'OpenAlex')
})

test('复审的事实问答由程序按规则核对：当基线跑不算方法采用，并列共同评价不算正面评价', async () => {
  const run = newRun({ ...input, modelBudget: 20 })
  const target = {
    title: 'LGESQL',
    profile: { types: ['method'], names: ['LGESQL'], contribution: '方法' },
  }
  const review = (decision, obj) =>
    reviewSupport(
      run,
      decision,
      target,
      decision,
      [{ context: decision.quote }],
      'key',
      signal,
      reply(obj),
    )

  assert.equal(
    cocited('RAT-SQL (Wang et al., 2020), BRIDGE (Lin et al., 2020) and LGESQL (Cao et al., 2021)'),
    3,
  )
  assert.equal(cocited('graph encoders [3, 5–7] and LGESQL [12]'), 5)
  assert.equal(cocited('We adopt LGESQL as our encoder.'), 0)

  // A shared compliment: the reviewer agreed with the claim, the rule does not.
  const praise = {
    id: 'E05',
    title: 'Citing',
    status: '支持',
    tags: ['正面评价'],
    quote:
      'RAT-SQL (Wang et al., 2020), BRIDGE (Lin et al., 2020) and LGESQL (Cao et al., 2021) have been successful.',
    reason: '称其成功。',
  }
  const shared = await review(praise, {
    verdict: 'uphold',
    tags: ['正面评价'],
    role: 'none',
    praise: 'shared',
    reason: '原文有明确褒义。',
  })
  assert.equal(run.outputs.at(-1).payload.cocited, 3)
  assert.equal(shared.verdict, 'reject')
  assert.deepEqual(shared.tags, ['背景提及'])
  assert.deepEqual(shared.checks, { role: 'none', praise: 'shared' })
  assert.match(shared.reason, /^按规则：褒义评价是对多篇并列工作的共同评价/)
  const e = applyReview({ ...praise }, shared)
  assert.equal(e.status, '过滤')
  // The same sentence about the target alone stays.
  assert.equal(
    (
      await review(praise, {
        verdict: 'uphold',
        tags: [],
        role: 'none',
        praise: 'target',
        reason: '单独称赞目标。',
      })
    ).verdict,
    'uphold',
  )

  // Run as a comparison baseline: adoption goes, a second confirmed tag stays.
  const baseline = {
    id: 'E06',
    title: 'Citing',
    status: '支持',
    tags: ['方法采用', '正面评价'],
    quote:
      'We compare with the strong baseline LGESQL (Cao et al., 2021), which we re-run with its released code.',
    reason: '运行了该模型。',
  }
  const narrowed = await review(baseline, {
    verdict: 'uphold',
    tags: [],
    role: 'baseline',
    praise: 'target',
    reason: '确实运行了目标模型。',
  })
  assert.equal(narrowed.verdict, 'narrow')
  assert.deepEqual(narrowed.tags, ['正面评价'])
  assert.deepEqual(narrowed.before, ['方法采用', '正面评价'])
  const only = await review(
    { ...baseline, tags: ['方法采用'] },
    { verdict: 'uphold', tags: [], role: 'baseline', praise: 'none', reason: '确实运行了目标模型。' },
  )
  assert.equal(only.verdict, 'reject')
  assert.deepEqual(only.tags, ['基线比较'])
  // A component of the citing method is adoption; missing answers change nothing.
  assert.equal(
    (
      await review(
        { ...baseline, tags: ['方法采用'] },
        { verdict: 'uphold', tags: [], role: 'component', reason: '作为编码器。' },
      )
    ).verdict,
    'uphold',
  )
  assert.equal(
    (
      await review(
        { ...baseline, tags: ['方法采用'] },
        { verdict: 'uphold', tags: [], reason: '旧格式回答。' },
      )
    ).verdict,
    'uphold',
  )

  // A practice credited to two co-cited works stays a support but is flagged for a person.
  const follow = {
    id: 'E10',
    title: 'Citing',
    status: '支持',
    tags: ['方法采用'],
    quote:
      'We follow Wang et al. (2020) and Cao et al. (2021), using a grammar-based syntactic neural decoder.',
    reason: '沿用解码器。',
  }
  const flagged = await review(follow, {
    verdict: 'uphold',
    tags: [],
    role: 'component',
    praise: 'none',
    source: 'shared',
    reason: '解码器同时来自两篇工作。',
  })
  assert.equal(flagged.verdict, 'doubt')
  assert.match(flagged.reason, /^按规则：被采用的做法在原文中同时归于多篇并列引用的工作/)
  assert.equal(flagged.tags, undefined)
  assert.equal(applyReview({ ...follow }, flagged).status, '支持')
  assert.equal(
    (
      await review(follow, {
        verdict: 'uphold',
        tags: [],
        role: 'component',
        source: 'target',
        reason: '单独沿用目标。',
      })
    ).verdict,
    'uphold',
  )
})

test('画像的专有名称只留本文自己的贡献，评测用的已有数据集不算', () => {
  const work = {
    title: 'ShadowGNN: Graph Projection Neural Network for Text-to-SQL Parser',
    abstract:
      'We propose ShadowGNN, which processes schemas at abstract and semantic levels. We also introduce a relation-aware module named RAT-X for the encoder. Experiments on the Spider benchmark show that ShadowGNN outperforms state-of-the-art models; we further test on SParC.',
  }
  assert.equal(ownName('ShadowGNN', work), true)
  assert.equal(ownName('RAT-X', work), true)
  assert.equal(ownName('Spider', work), false)
  assert.equal(ownName('SParC', work), false)
  const checked = verifyProfile(
    {
      types: ['method'],
      names: ['ShadowGNN', 'Spider', 'RAT-X'],
      contribution: '提出图投影网络',
      expect: [],
    },
    work,
  )
  assert.deepEqual(checked.names, ['ShadowGNN', 'RAT-X'])
})
