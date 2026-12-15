import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { load } from 'cheerio'
import { validate, publicUrl, counts } from '../src/core.js'
import {
  newRun,
  history,
  sameTitle,
  lockRepresentativeWorks,
  preferCachedVersions,
} from '../src/survey.js'
import { candidates, dedup, discover, versions } from '../src/sources.js'
import { matchFellows, parseFellows } from '../src/fellows.js'
import { judge, verifyDecision } from '../src/agent.js'
import input from '../examples/chen.json' with { type: 'json' }

test('拒绝无效范围与非学术来源', () => {
  assert.throws(() => validate({ ...input, limit: 0 }))
  assert.throws(() => validate({ ...input, works: 1 }), /works 应为 2/)
  assert.throws(() => validate({ ...input, profile: 'https://example.net/' }))
  assert.throws(() => validate({ ...input, until: input.from - 1 }))
  assert.throws(() => publicUrl('https://local.invalid/'))
  assert.throws(() => publicUrl('http://arxiv.org/pdf/1234.5678'))
  assert.equal(sameTitle('Other paper by others', 'A Web comprehension dataset'), false)
  assert.match(newRun(input).rules[0], /先完成全部代表作筛选并锁定入选列表/)
})
test('先锁定至少两篇代表作，后续逐篇分析不再中途替换', () => {
  const run = newRun(input)
  run.works = [
    { year: 2021, title: 'First' },
    { year: 2022, title: 'Second' },
  ]
  const locked = lockRepresentativeWorks(run)
  assert.equal(locked.length, 2)
  assert.notEqual(locked, run.works)
  assert.match(
    run.events.find((item) => item.action === '代表作筛选完成').detail,
    /先确定 2 篇代表作.*First.*Second.*下一阶段逐篇分析/,
  )
  const one = newRun(input)
  one.works = [{ year: 2021, title: 'Only one' }]
  assert.throws(() => lockRepresentativeWorks(one), /只确认了 1 篇，至少需要 2 篇.*未开始逐篇引用分析/)
  assert.equal(
    one.events.some((item) => item.action === '代表作筛选完成'),
    false,
  )
})
test('同一后续论文多个版本时优先复用仍新鲜的缓存版本', async () => {
  const rows = [
    {
      versions: [
        { version: 'ACL Anthology', pdf: 'https://aclanthology.org/a.pdf' },
        { version: 'arXiv', pdf: 'https://arxiv.org/pdf/2401.00001' },
      ],
    },
    { versions: [{ version: 'ACL Anthology', pdf: 'https://aclanthology.org/b.pdf' }] },
  ]
  await preferCachedVersions(rows, {
    isCached: async (url) => url.endsWith('2401.00001'),
  })
  assert.deepEqual(
    rows[0].versions.map((version) => version.version),
    ['arXiv', 'ACL Anthology'],
  )
  const noCache = [{ versions: [...rows[0].versions] }]
  await preferCachedVersions(noCache, { isCached: async () => false })
  assert.deepEqual(
    noCache[0].versions.map((version) => version.version),
    ['arXiv', 'ACL Anthology'],
  )
})
test('按英文署名和机构核对，排除同名错误机构', async () => {
  const run = newRun(input)
  const record = (id, title) =>
    '<span><strong><a href="/2022.acl-long.' +
    id +
    '/">' +
    title +
    '</a></strong><a href="/people/lu-chen/">Lu Chen</a><a href="/people/kai-yu/">Kai Yu</a></span>'
  await discover(run, {
    text: async () => record(1, 'Web Corpus') + record(2, 'Web Another'),
    json: async (url) => ({
      cited_by_count: 10,
      authorships: [
        {
          author: { display_name: 'Lu Chen' },
          institutions: [{ display_name: url.endsWith('.1') ? input.institution : 'Other University' }],
        },
      ],
    }),
  })
  assert.deepEqual(
    run.works.map((w) => w.title),
    ['Web Corpus'],
  )
})
test('按题名或标识符合并多个版本，保留可替换 PDF', () => {
  const rows = [
    { title: 'A: Web dataset', externalIds: { ArXiv: '2302.14045' } },
    { title: 'A web dataset', externalIds: { DOI: '10.18653/v1/2023.acl-long.1' } },
    { title: 'Other title', externalIds: { ArXiv: '2302.14045' } },
  ]
  const result = dedup(rows, 'both')
  assert.equal(result.length, 1)
  assert.equal(result[0].versions.length, 2)
  assert.equal(versions(rows[0], 'acl').length, 0)
})
test('只读取后续引文，排除同年与无法构建全文的项目，优先核查名录', async () => {
  const run = newRun(input),
    w = { year: 2021, doi: '10.1/a', title: 'Target' }
  const data = [2020, 2021, 2022, 2023, 2026].map((year, j) => ({
    citingPaper: {
      title: 'Paper ' + j,
      year,
      citationCount: j,
      authors: [{ name: 'Person ' + j }],
      externalIds: { ArXiv: year + '.0100' },
    },
  }))
  w.authors = ['A']
  const list = await candidates(
    run,
    w,
    {
      json: async (url) => {
        assert.match(url, /\/citations\?/)
        return { data }
      },
    },
    (authors) => (authors[0].name === 'Person 2' ? [{ name: 'Person 2' }] : []),
  )
  assert.deepEqual(
    list.map((p) => p.year),
    [2022, 2023],
  )
})
test('ACL 两种名录结构，同名缺少机构时只保留线索', () => {
  const entries = parseFellows(
    '<div class="mw-parser-output"><h2>2024 Fellows</h2><ul><li>Lee May<ul><li>Red University</li></ul></li></ul><h2>2019 Fellows</h2><p>Joe Swift (South College)</p><ul><li>For work</li></ul></div>',
  )
  assert.equal(entries.length, 2)
  const result = matchFellows(
    [
      { name: 'Lee May', affiliations: [] },
      { name: 'Joe Swift', affiliations: ['South College'] },
    ],
    entries,
  )
  assert.deepEqual(
    result.map((r) => r.confidence),
    ['possible', 'verified'],
  )
})
const quote = 'We use WebSRC [3] in evaluation.'
const windows = [
  { marker: '[3]', context: quote, expanded: quote + ' Results follow.', section: 'Setup', page: 2 },
]
const decision = { action: 'decide', tags: ['数据复用'], quote, reason: '复用该评测数据集。', index: 0 }
test('拒绝未在原文出现的引文、矛盾标签与错位页码', () => {
  for (const changes of [
    { index: 3 },
    { tags: ['方法采用', '背景提及'] },
    { quote: 'We use WebSRC [3] for training.' },
  ]) {
    assert.equal(typeof verifyDecision({ ...decision, ...changes }, windows), 'string')
  }
})
test('歧义触发扩读，预算耗尽保留未知', async () => {
  for (const budget of [1, 2]) {
    const run = newRun({ ...input, modelBudget: budget })
    const verdict = await judge(
      run,
      { id: 'E01' },
      {},
      windows,
      'test',
      new AbortController().signal,
      async (_, p) => ({
        text: JSON.stringify(
          p.windows[0].context === quote ? { action: 'expand', reason: '需扩读' } : decision,
        ),
      }),
    )
    assert.equal(run.stats.calls, budget)
    assert.equal(verdict.status, budget === 1 ? '未知' : '支持')
    assert.equal(run.events[0].action, '扩读上下文')
  }
})
test('评估结果表的数据集清单不能直接按背景过滤，扩读确认后才可判数据复用', async () => {
  const quote =
    'WebSRC (Chen et al., 2021) Structure of Webpage Short Answer / Yes or No 40357 / 52826 test / dev914'
  const window = {
    marker: 'Chen et al., 2021)',
    context: 'In the evaluation results table, each benchmark lists its task and sample counts. ' + quote,
    expanded:
      'In the evaluation results table, each benchmark lists its task and sample counts. ' +
      quote +
      ' In our experiments, we evaluate all models on WebSRC.',
    section: 'F.1 Unified Evaluation Results with',
    page: 34,
  }
  const background = {
    ...decision,
    quote,
    tags: ['背景提及'],
    reason:
      '该窗口仅在基准数据集的表格清单中列出 WebSRC 及其任务类型与样本量，未说明实际使用其数据或方法，属背景枚举。',
  }
  assert.match(verifyDecision(background, [window]), /实际评测材料/)
  assert.equal(typeof verifyDecision(background, [{ ...window, section: '2 Related Work' }]), 'object')
  const run = newRun({ ...input, modelBudget: 2 })
  const verdict = await judge(
    run,
    { id: 'E08' },
    {},
    [window],
    'test',
    new AbortController().signal,
    async (_, payload) => ({
      text: JSON.stringify(
        payload.windows[0].context === window.context
          ? background
          : {
              ...background,
              tags: ['数据复用'],
              reason: '扩读后的实验设置明确在该数据集上评测，属于数据复用。',
            },
      ),
    }),
  )
  assert.equal(run.stats.calls, 2)
  assert.equal(run.events[0].action, '扩读上下文')
  assert.match(run.events[0].detail, /实际评测材料/)
  assert.equal(verdict.status, '支持')
  assert.deepEqual(verdict.tags, ['数据复用'])
})
test('归档中报告、短引、引文位置、统计与模型记录一致', async () => {
  const list = (await history()).filter((item) =>
    [
      '20261214020543-5a6fff08',
      '20261214020845-f34fe8e9',
      '20261214145706-0251f7dd',
      '20261215104931-3edcb877',
    ].includes(item.run.id),
  )
  assert.ok(list.length >= 4)
  for (const { root, run } of list) {
    const read = (name) => readFile(root + '/' + run.id + '/' + name, 'utf8')
    const html = load(await read('report.html'))
    assert.deepEqual(JSON.parse(await read('coverage.json')), counts(run))
    assert.deepEqual(JSON.parse(await read('evidence.json')), run.evidence)
    assert.equal(JSON.parse(await read('outputs.json')).outputs.length, run.stats.calls)
    for (const e of run.evidence) {
      if (e.status === '未知') continue
      assert.ok(e.context.includes(e.quote) && e.quote.includes(e.marker))
      assert.ok(
        html('blockquote')
          .toArray()
          .some((n) => html(n).text() === e.quote),
      )
      assert.ok(
        html('a')
          .toArray()
          .some((n) => html(n).attr('href') === e.pdf + '#page=' + e.page),
      )
    }
  }
})
