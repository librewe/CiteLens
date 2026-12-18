import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInContext, createContext } from 'node:vm'
import { load } from 'cheerio'
import { history } from '../src/survey.js'

const archives = (await history()).map((item) => item.run)
const latest = archives.find((r) => r.id === '20261217131809-f9c88778')
const legacy = archives.find((r) => r.id === '20261214020845-f34fe8e9')
const code = await readFile('web/app.js', 'utf8')
const clone = (value) => structuredClone(value)
const summary = (run) => ({
  ...run.input,
  id: run.id,
  createdAt: run.createdAt,
  status: run.status,
  works: run.works.length,
  total: run.evidence.length,
})

async function mount(records = [clone(latest)], list = records.map(summary)) {
  const events = {},
    requests = [],
    scheduled = []
  const nodes = {
    side: {},
    main: {},
    toast: { classList: { add() {}, remove() {} } },
    dialog: {
      showModal() {
        this.open = true
      },
      close() {
        this.open = false
      },
    },
  }
  const context = createContext({
    window: {},
    document: {
      getElementById: (id) => nodes[id],
      addEventListener: (name, callback) => {
        events[name] = callback
      },
      body: { classList: { add() {}, remove() {} } },
    },
    setTimeout: (f, ms) => {
      scheduled.push({ f, ms })
      return scheduled.length
    },
    clearTimeout() {},
    scrollTo() {},
    location: { hash: '' },
    history: { replaceState() {} },
    fetch: async (path) => {
      requests.push(path)
      return {
        ok: true,
        json: async () =>
          path === '/api/runs'
            ? {
                active: records.find((r) => r.status === 'running')?.id,
                ready: true,
                defaults: records[0].input,
                list,
              }
            : records.find((r) => path === '/api/runs/' + r.id),
      }
    },
  })
  await runInContext(code, context)
  const click = async (act, notice) => {
    await events.click({ target: { closest: () => ({ dataset: { act } }) } })
    assert.equal(nodes.toast.textContent, notice, nodes.toast.textContent)
  }
  return {
    nodes,
    context,
    requests,
    scheduled,
    click,
    events,
    html: () => load(nodes.main.innerHTML),
    eval: (expression) => runInContext(expression, context),
  }
}

test('多篇总览与四个视图分别呈现，筛选结果可进入单篇引用分析', async () => {
  const ui = await mount()
  assert.equal(ui.html()('.overview-work').length, 6)
  assert.match(ui.html()('.overview').text(), /不能直接作为影响力排名/)
  await ui.click('stage:selection')
  assert.equal(ui.html()('.selection-result .record').length, 6)
  assert.equal(ui.html()('.timeline').length, 0)
  assert.match(ui.html()('.selection-result').text(), /通讯作者，OpenAlex 被引/)
  assert.match(ui.html()('main').text() || ui.html().text(), /归属待核/)
  await ui.click('view:process')
  assert.equal(ui.html()('.process-steps > div').length, 4)
  assert.match(ui.html()('.timeline').text(), /代表作筛选完成/)
  assert.doesNotMatch(ui.html()('.timeline').text(), /读取后续论文/)
  await ui.click('stage:impact')
  await ui.click('view:process')
  assert.equal(ui.html()('.process-work-list button').length, 6)
  assert.match(ui.html()('.timeline').text(), /读取后续论文/)
  assert.doesNotMatch(ui.html()('.timeline').text(), /代表作筛选完成/)
  await ui.click('stage:selection')
  await ui.click('pickwork:2')
  assert.equal(ui.html()('.citation-node').length, 6)
  assert.match(ui.html()('.tree-root').text(), /WebSRC/)
  assert.match(ui.html()('.contribution').text(), /模型根据题名与摘要整理/)
})

test('知名学者正向统计与筛选接入本地图谱和过程工作台', async () => {
  const ui = await mount()
  const notable = latest.evidence.find(
    (e) =>
      e.status === '支持' &&
      e.people?.some((p) => p.confidence === 'verified') &&
      e.tags?.some((tag) => ['方法采用', '工作扩展', '数据复用', '正面评价'].includes(tag)),
  )
  assert.ok(notable)
  assert.match(ui.html()('.metrics').text(), /知名学者正向\s*1/)
  const workIndex = latest.works.findIndex((w) => w.doi === notable.target)
  await ui.click('pickwork:' + workIndex)
  await ui.click('filter:知名学者正向')
  assert.equal(ui.html()('.citation-node').length, 1)
  assert.match(ui.html()('.citation-node').text(), new RegExp(notable.id))
  assert.match(ui.html()('.citation-node .node-authors').text(), /et al\./)
  assert.match(ui.html()('.citation-node .node-identities').text(), /Mohit Bansal · ACL Fellow 2025/)
  assert.match(ui.html()('.citation-node .node-identities').text(), /h 指数 100/)
  assert.equal(ui.html()('.citation-node .node-byline > .node-authors').length, 1)
  assert.equal(ui.html()('.citation-node .node-byline > .node-identities').length, 1)
  assert.equal(ui.html()('.citation-node .tag.notable').length, 1)
  await ui.click('proof:' + notable.id)
  assert.doesNotMatch(
    ui.html()('.proof-content').text(),
    /支持范围以本条原文用途为限|图谱覆盖本次已核查样本/,
  )
  await ui.click('format:table')
  assert.equal(ui.html()('.tag.notable').length, 1)
  assert.match(ui.html()('.paper .by').text(), /Mohit Bansal · ACL Fellow 2025/)
  await ui.click('detail:' + notable.id)
  assert.match(
    load(ui.nodes.dialog.innerHTML)('.notable-box').text(),
    /知名学者正向引用（论文层面）.*这不等于该学者个人给出显性评价/,
  )
  await ui.click('view:process')
  assert.ok(ui.html()('.timeline .step').length > 0)
})

test('单层树可筛选支持、过滤、未知，切换列表保留筛选，空结果保留说明', async () => {
  const ui = await mount()
  await ui.click('pickwork:2')
  assert.equal(ui.html()('.tree-branch.supported').length, 6)
  await ui.click('filter:过滤')
  assert.equal(ui.html()('.tree-branch.filtered').length, 2)
  await ui.click('filter:未知')
  assert.equal(ui.html()('.citation-node').length, 0)
  assert.match(ui.html()('.blank').text(), /没有符合条件/)
  await ui.click('filter:全部')
  assert.equal(ui.html()('.citation-node').length, 8)
  await ui.click('format:table')
  assert.equal(ui.html()('.paper').length, 8)
  await ui.click('filter:过滤')
  assert.equal(ui.html()('.paper').length, 2)
  await ui.click('filter:全部')
  assert.equal(ui.html()('.paper').length, 8)
  assert.equal(ui.html()('#work').val(), latest.works[2].doi)
  await ui.click('pickwork:4')
  assert.match(ui.html()('.blank').text(), /没有符合当前条件/)
  await ui.click('filter:全部')
  assert.equal(ui.html()('.paper').length, 9)
})

test('证据、详情、对应过程可往返且不同篇与编号不混入', async () => {
  const ui = await mount()
  await ui.click('pickwork:2')
  await ui.click('proof:E25')
  assert.match(ui.html()('.inline-proof').text(), /UDOP|Universal Document/)
  assert.match(ui.html()('.proof-source').text(), new RegExp(latest.id))
  await ui.click('detail:E25')
  assert.equal(
    load(ui.nodes.dialog.innerHTML)('mark').text(),
    latest.evidence.find((e) => e.id === 'E25').quote,
  )
  assert.match(load(ui.nodes.dialog.innerHTML)('.provenance').text(), /E25/)
  await ui.click('process:E25')
  assert.equal(ui.nodes.dialog.open, false)
  assert.match(ui.html()('.section-head').text(), /E25 的核查过程/)
  assert.match(ui.html()('.timeline').text(), /读取后续论文/)
  const scoped = ui.eval(
    'eventScopes(run).filter(s => s.phase === "impact" && s.work === work && s.evidence === processEvidence)',
  )
  assert.ok(scoped.length > 0)
  assert.ok(scoped.every((s) => s.evidence === 'E25'))
  await ui.click('backproof:E25')
  assert.equal(ui.html()('.citation-node').length, 8)
  assert.equal(ui.html()('.inline-proof').length, 1)
  await ui.click('workprocess')
  assert.match(ui.html()('.work-plan').text(), /轮阅读|轮/)
  assert.equal(ui.html()('.process-work-list').length, 0)
  assert.ok(
    ui.eval('eventScopes(run).filter(s => s.work === work)').every((s) => s.work === latest.works[2].doi),
  )
  await ui.click('allprocess')
  assert.equal(ui.html()('.process-work-list button').length, 6)
})

test('旧单篇归档可浏览，缺少画像与停止原因明确展示，导出和表单仍可用', async () => {
  const ui = await mount([clone(legacy)])
  assert.equal(ui.html()('.citation-node').length, 3)
  assert.match(ui.html()('.work-summary').text(), /未保存贡献画像/)
  await ui.click('filter:全部')
  await ui.click('format:table')
  assert.equal(ui.html()('.paper').length, 8)
  assert.doesNotMatch(ui.html()('.paper').text(), /textrm|_\{/)
  await ui.click('detail:E01')
  assert.equal(load(ui.nodes.dialog.innerHTML)('mark').text(), legacy.evidence[0].quote)
  await ui.click('workprocess')
  assert.match(ui.html()('.work-plan').text(), /没有保存阅读轮次与停止原因/)
  await ui.click('allprocess')
  assert.match(ui.html()('.timeline').text(), /扩读上下文/)
  await ui.click('new')
  assert.equal(load(ui.nodes.dialog.innerHTML)('input[name=limit]').val(), '8')
  assert.equal(load(ui.nodes.dialog.innerHTML)('input[name=works]').attr('min'), '2')
  assert.equal(load(ui.nodes.dialog.innerHTML)('input[name=from]').attr('min'), '1900')
  await ui.click('export')
  assert.equal(load(ui.nodes.dialog.innerHTML)('a[download]').length, 7)
  assert.ok(ui.requests.every((p) => p.startsWith('/api/runs')))
})

test('按学者线索分组，保留独立历史，缺少机构或入口不同不自动合并', async () => {
  const a = clone(latest),
    b = { ...clone(legacy), input: { ...latest.input } }
  const c = { ...clone(a), id: 'c', input: { ...a.input, institution: 'Other University' } }
  const d = { ...clone(a), id: 'd', input: { ...a.input, profile: 'https://example.org/another' } }
  const e = { ...clone(a), id: 'e', input: { ...a.input, institution: '' } }
  const ui = await mount([a, b, c, d, e])
  assert.equal(load(ui.nodes.side.innerHTML)('.history-group').length, 4)
  assert.equal(load(ui.nodes.side.innerHTML)('[data-act^="open:"]').length, 5)
  await ui.click('group:0')
  assert.equal(load(ui.nodes.side.innerHTML)('[data-act^="open:"]').length, 3)
  await ui.click('group:0')
  await ui.click('pickwork:2')
  await ui.click('proof:E25')
  await ui.click('open:' + b.id)
  assert.equal(ui.html()('.citation-node').length, 3)
  assert.equal(ui.html()('.inline-proof').length, 0)
  assert.match(ui.html()('.run-context').text(), new RegExp(b.id))
  assert.doesNotMatch(ui.html()('.run-context').text(), new RegExp(a.id))
})

test('日志归属使用明确编号或作品线索，E01 与 E010、全局记录分别保留', async () => {
  const ui = await mount()
  const sample = {
    works: [
      { doi: 'doi-a', title: 'Alpha: long' },
      { doi: 'doi-b', title: 'Beta: long' },
    ],
    evidence: [
      { id: 'E01', target: 'doi-a' },
      { id: 'E010', target: 'doi-b' },
    ],
    events: [
      { stage: '选篇', action: '排序', detail: '候选' },
      { stage: '任务', action: '开始逐篇分析' },
      { stage: '阅读', detail: 'E01 · 原文' },
      { stage: '判读', detail: 'E010 · 改判' },
      { stage: '阅读', detail: 'Beta · 下一轮' },
      { stage: '检索', detail: '无法确定归属' },
    ],
  }
  const scopes = ui.context.eventScopes(sample)
  assert.equal(scopes[0].phase, 'selection')
  assert.equal(scopes[2].work, 'doi-a')
  assert.equal(scopes[3].work, 'doi-b')
  assert.equal(scopes[4].work, 'doi-b')
  assert.equal(scopes[5].work, '')
  assert.equal(scopes[5].phase, 'impact')
})

test('同一次运行刷新保留视图与筛选，切换运行恢复默认范围', async () => {
  const ui = await mount([clone(latest), clone(legacy)])
  await ui.click('pickwork:2')
  await ui.click('filter:过滤')
  await ui.context.boot(latest.id)
  assert.equal(ui.html()('.tree-branch.filtered').length, 2)
  await ui.click('workprocess')
  ui.events.input({ target: { id: 'network', checked: true } })
  const n = ui.html()('.step').length
  await ui.context.boot(latest.id)
  assert.equal(ui.html()('#network').is(':checked'), true)
  assert.equal(ui.html()('.step').length, n)
  await ui.click('open:' + legacy.id)
  assert.equal(ui.html()('.tree-branch.supported').length, 3)
})

test('未知或失败记录不会生成支持边，空运行也能导航', async () => {
  const data = clone(latest)
  data.works = []
  data.evidence = []
  data.pool = []
  data.events = []
  data.status = 'failed'
  data.issues = ['身份未确认']
  const ui = await mount([data])
  assert.match(ui.html()('.selection-result').text(), /尚未确认代表作/)
  await ui.click('stage:impact')
  assert.equal(ui.html()('.overview-work').length, 0)
  await ui.click('view:process')
  assert.equal(ui.html()('.step').length, 0)
  assert.match(ui.html()('.blank').text(), /没有可明确关联/)
})

test('论文和日志文本转义且不生成可执行外链', async () => {
  const data = clone(latest)
  data.works[2].title = '<img src=x onerror=alert(1)>: work'
  data.evidence[24].title = '<script>alert(1)</script>'
  data.evidence[24].url = 'javascript:alert(1)'
  data.events.push({
    stage: '判读',
    action: '<img src=x>',
    detail: 'E25 · <script>bad</script>',
    time: data.createdAt,
  })
  const ui = await mount([data])
  await ui.click('pickwork:2')
  assert.equal(ui.html()('script,img').length, 0)
  assert.match(ui.html()('.citation-node').text(), /<script>/)
  await ui.click('detail:E25')
  assert.equal(load(ui.nodes.dialog.innerHTML)('a[href^="javascript:"],script,img').length, 0)
  await ui.click('process:E25')
  assert.equal(ui.html()('script,img').length, 0)
})

test('运行中轮询与停止保持原有 API 行为，读取历史不启动真实任务', async () => {
  const running = clone(latest)
  running.status = 'running'
  const ui = await mount([running])
  assert.equal(ui.html()('[data-act=cancel]').length, 1)
  assert.ok(ui.scheduled.some((timer) => timer.ms === 2500))
  assert.equal(ui.html()('[data-act=export]').length, 0)
  await ui.click('cancel', '已请求停止，正在保存记录')
  assert.match(ui.nodes.toast.textContent, /已请求停止/)
  assert.equal(ui.requests.at(-1), '/api/runs/' + running.id + '/cancel')
  assert.equal(ui.requests.length, 3)
})

test('相同简称导致日志归属歧义时留在全局，不按第一篇猜测', async () => {
  const ui = await mount()
  const sample = {
    works: [
      { doi: 'a', title: 'Shared: Alpha' },
      { doi: 'b', title: 'Shared: Beta' },
    ],
    evidence: [],
    events: [
      { stage: '任务', action: '开始逐篇分析' },
      { stage: '阅读', detail: 'Shared · 继续阅读' },
    ],
  }
  assert.equal(ui.context.eventScopes(sample)[1].work, '')
})

test('陈露的历史探索统一分组，兼容早期摘要缺少机构与作者入口', async () => {
  const list = archives.map((r) => ({
    id: r.id,
    name: r.input.name,
    from: r.input.from,
    to: r.input.to,
    createdAt: r.createdAt,
    status: r.status,
    total: r.evidence.length,
  }))
  const ui = await mount(archives.map(clone), list)
  const $ = load(ui.nodes.side.innerHTML)
  assert.equal($('.history-group').length, 1)
  assert.equal($('.group-head strong').text(), '陈露')
  assert.equal($('.group-org').text(), '上海交通大学')
  assert.equal($('[data-act^="open:"]').length, archives.length)
  assert.equal(new Set(ui.eval('historyGroups(index.list)[0].items.map(i => i.id)')).size, archives.length)
  await ui.click('open:' + legacy.id)
  assert.equal(ui.html()('.citation-node').length, 3)
  assert.match(ui.html()('.run-context').text(), new RegExp(legacy.id))
})

test('单篇只有一组带数量的筛选，辅助信息默认折叠且图谱保留证据入口', async () => {
  const ui = await mount()
  assert.equal(ui.html()('.viewbar,.result-counts').length, 0)
  assert.equal(ui.html()('.scope').length, 0)
  await ui.click('pickwork:2')
  const $ = ui.html()
  assert.equal($('.impact-result .work-summary').length, 1)
  assert.equal($('.impact-result .citation-tree').length, 1)
  assert.equal($('[data-act="filter:支持"]').length, 1)
  assert.equal($('[data-act="filter:支持"] span').text(), '6')
  assert.equal($('[data-act="filter:支持"]').attr('aria-pressed'), 'true')
  assert.equal($('#contribution-note[open],#run-notes[open]').length, 0)
  assert.equal($('#search-options, #search, [data-act="filter:身份线索"], .eyebrow').length, 0)
  assert.equal($('.work-summary > h2:first-child').length, 1)
  assert.equal($('.filters button').length, 5)
  assert.equal($('.edge').length, 6)
  await ui.click('filter:全部')
  assert.match(ui.html()('.tree-branch.filtered small').first().text(), /过滤/)
  await ui.click('stage:selection')
  assert.equal(ui.html()('#other-candidates[open]').length, 0)
})

test('说明折叠状态在筛选与轮询后保持，切换运行重置', async () => {
  const ui = await mount([clone(latest), clone(legacy)])
  await ui.click('pickwork:2')
  ui.events.toggle({ target: { id: 'contribution-note', tagName: 'DETAILS', open: true } })
  ui.events.toggle({ target: { id: 'run-notes', tagName: 'DETAILS', open: true } })
  await ui.click('filter:全部')
  assert.equal(ui.html()('#contribution-note[open],#run-notes[open]').length, 2)
  await ui.context.boot(latest.id)
  assert.equal(ui.html()('#contribution-note[open],#run-notes[open]').length, 2)
  ui.events.toggle({ target: { id: 'contribution-note', tagName: 'DETAILS', open: false } })
  await ui.context.boot(latest.id)
  assert.equal(ui.html()('#contribution-note[open]').length, 0)
  await ui.click('open:' + legacy.id)
  assert.equal(ui.html()('#contribution-note[open],#run-notes[open]').length, 0)
})

test('总览展示核查构成，排序只改变显示顺序，点击仍打开对应代表作', async () => {
  const ui = await mount()
  const first = () => ui.html()('.overview-work').first().attr('data-act')
  assert.deepEqual(
    ui
      .html()('.metric b')
      .toArray()
      .map((el) => Number(load(el).text())),
    [65, 16, 42, 7, 1],
  )
  assert.equal(first(), 'pickwork:0')
  await ui.click('sort:hit')
  assert.equal(first(), 'pickwork:2')
  await ui.click(first())
  assert.match(ui.html()('.work-summary').text(), /WebSRC/)
  await ui.click('allworks')
  assert.equal(first(), 'pickwork:2')
  await ui.click('sort:hit')
  assert.equal(first(), 'pickwork:4')
  await ui.click('sort:hit')
  assert.equal(first(), 'pickwork:0')
})

test('图谱无匹配时可查看全部核查记录，单条过程直接展示关联事件', async () => {
  const ui = await mount()
  await ui.click('pickwork:2')
  await ui.click('filter:未知')
  assert.equal(ui.html()('.blank [data-act="clear"]').length, 1)
  await ui.click('clear')
  assert.equal(ui.html()('.citation-node').length, 8)
  await ui.click('proof:E25')
  assert.equal(ui.html()('.tree-branch.inline-proof .proof-content').length, 1)
  await ui.click('process:E25')
  assert.equal(ui.html()('.work-plan, .timeline .eidlink').length, 0)
  assert.ok(ui.html()('.timeline .step').length > 0)
})

test('旧归档再次打开时直接显示单篇，沿用时保留原策略并提示篇数限制', async () => {
  const ui = await mount([clone(legacy)])
  await ui.click('view:process')
  await ui.click('open:' + legacy.id)
  assert.equal(ui.html()('.tree-root').length, 1)
  await ui.click('settings')
  assert.equal(load(ui.nodes.dialog.innerHTML)('[name=works]').val(), '1')
  await ui.click('reuse')
  const form = load(ui.nodes.dialog.innerHTML)
  assert.equal(form('[name=works]').val(), '2')
  assert.equal(form('[name=reading]').val(), 'cited')
  assert.equal(form('[name=review]').val(), 'off')
  assert.match(form('#error').text(), /至少需要 2 篇/)
  assert.equal(ui.eval('run.input.works'), 1)
})

test('逐篇过程用本轮新增核查计数，补查明细可往返，事件日志默认收起', async () => {
  const ui = await mount()
  await ui.click('view:process')
  assert.equal(ui.html()('.process-work-list button').length, 6)
  assert.deepEqual(
    ui
      .html()('.process-work-list button')
      .first()
      .find('.round-sequence span')
      .toArray()
      .map((el) => load(el).text()),
    ['1 / 8', '2 / 4'],
  )
  assert.equal(ui.html()('.raw-log[open]').length, 0)
  await ui.click('processwork:0')
  let $ = ui.html()
  assert.deepEqual(
    $('.process-path strong')
      .toArray()
      .map((el) => Number(load(el).text())),
    [254, 252, 118, 12, 3],
  )
  assert.equal($('.batch').length, 2)
  assert.equal($('#batch-0-1 .batch-paper').length, 8)
  assert.equal($('#batch-0-2 .batch-paper').length, 4)
  assert.match($('#batch-0-1 .decision').text(), /继续补查/)
  assert.match($('#batch-0-2 .decision').text(), /达到每篇 3 条/)
  assert.match($('#batch-0-2 .positive-findings').text(), /E10.*复审存疑/)
  assert.equal($('.raw-log[open],.batch[open]').length, 0)
  await ui.click('process:E10')
  assert.match(ui.html()('.process-paper').text(), /QURG/)
  assert.match(ui.html()('.section-head [data-act="workprocess"]:first-child').text(), /返回第 2 轮过程/)
  assert.match(ui.html()('[data-act="workprocess"] + h3').text(), /E10 的核查过程/)
  assert.equal(ui.html()('.section-head > [data-act="backproof:E10"]:last-child').length, 1)
  await ui.click('workprocess')
  assert.equal(ui.html()('#batch-0-2[open]').length, 1)
  await ui.context.boot(latest.id)
  assert.equal(ui.html()('#batch-0-2[open]').length, 1)
  ui.events.input({ target: { id: 'work', value: latest.works[3].doi } })
  assert.equal(ui.html()('.batch[open]').length, 0)
  assert.equal(ui.html()('.batch').length, 3)
  assert.match(ui.html()('.batch').last().text(), /补查名额已用完/)
})

test('只有停止决定的轮次不生成阅读明细，旧数据也不猜测轮次', async () => {
  const ui = await mount([clone(latest), clone(legacy)])
  await ui.click('processwork:4')
  assert.equal(ui.html()('.batch').length, 2)
  assert.equal(ui.html()('.batch-paper').length, 9)
  assert.match(ui.html()('.reading-end').text(), /第 3 轮没有新增核查记录.*预期收益/)
  await ui.click('open:' + legacy.id)
  await ui.click('view:process')
  assert.equal(ui.html()('.batch-paper').length, 8)
  assert.doesNotMatch(ui.html()('.work-plan').text(), /第 1 轮/)
  assert.match(ui.html()('.reading-end').text(), /没有保存阅读轮次与停止原因/)
})

test('轮次决策只使用明确归属与轮次，保留未匹配的原始日志', async () => {
  const data = clone(latest)
  const entry = data.events.find((e) => e.action === '决定继续补查')
  entry.decision.trigger = '未记录具体轮次'
  entry.decision.choice = '只保留在事件日志'
  const ui = await mount([data])
  await ui.click('processwork:0')
  assert.doesNotMatch(ui.html()('.batch').text(), /只保留在事件日志/)
  assert.match(ui.html()('.raw-log').text(), /只保留在事件日志/)
})
