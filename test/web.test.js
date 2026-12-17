import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { load } from 'cheerio'
import { history } from '../src/survey.js'

// Render the view functions with local JSON only. No browser, layout or HTTP.
test('离线界面可从真实历史生成证据列表、筛选结果、证据详情与表单', async () => {
  const { run } = (await history()).find(({ run }) => run.id === '20261214020845-f34fe8e9')
  const events = {},
    nodes = {
      side: {},
      main: {},
      dialog: {
        showModal() {
          this.open = true
        },
      },
    }
  const document = {
    getElementById: (id) => nodes[id],
    addEventListener: (name, f) => {
      events[name] = f
    },
    body: { classList: { remove() {} } },
  }
  const code = await readFile('web/app.js', 'utf8')
  const context = {
    window: {},
    document,
    clearTimeout,
    location: { hash: '' },
    history: { replaceState() {} },
    fetch: async (path) => ({
      ok: true,
      json: async () =>
        path === '/api/runs'
          ? { ready: true, defaults: run.input, list: [{ ...run.input, ...run }] }
          : run,
    }),
  }
  await runInNewContext(code, context)
  const click = (act) =>
    events.click({
      target: { closest: () => ({ classList: { contains: () => false }, dataset: { act } }) },
    })
  assert.equal(load(nodes.main.innerHTML)('.paper').length, 8)
  assert.doesNotMatch(load(nodes.main.innerHTML)('.paper').text(), /textrm|_\{/)
  assert.equal(load(nodes.main.innerHTML)('.tag.notable').length, 1)
  assert.match(load(nodes.main.innerHTML)('.metrics').text(), /知名学者正向\s*1/)
  await click('filter:知名学者正向')
  assert.equal(load(nodes.main.innerHTML)('.paper').length, 1)
  assert.match(load(nodes.main.innerHTML)('.paper').text(), /Mohit Bansal/)
  await click('filter:支持')
  assert.equal(load(nodes.main.innerHTML)('.paper').length, 3)
  await click('detail:E01')
  assert.equal(load(nodes.dialog.innerHTML)('mark').text(), run.evidence[0].quote)
  assert.match(
    load(nodes.dialog.innerHTML)('.notable-box').text(),
    /知名学者正向引用（论文层面）.*Mohit Bansal.*这不等于该学者个人给出显性评价/,
  )
  await click('tab:trace')
  assert.match(nodes.main.innerHTML, /扩读上下文/)
  await click('new')
  assert.equal(load(nodes.dialog.innerHTML)('input[name=limit]').val(), '8')
  assert.equal(load(nodes.dialog.innerHTML)('input[name=authorId]').length, 1)
  assert.equal(load(nodes.dialog.innerHTML)('input[name=from]').attr('min'), '1900')
  assert.equal(load(nodes.dialog.innerHTML)('input[name=works]').attr('min'), '2')
  await click('export')
  assert.equal(load(nodes.dialog.innerHTML)('a[download]').length, 7)
})

test('多篇代表作在工作台一次展示，并可点击切换到对应逐篇证据', async () => {
  const base = (await history()).find(({ run }) => run.id === '20261214020845-f34fe8e9').run
  const secondDoi = '10.18653/v1/2022.naacl-main.132'
  const run = {
    ...base,
    works: [
      base.works[0],
      {
        ...base.works[0],
        doi: secondDoi,
        title: 'TIE: A Second Representative Work',
        year: 2022,
        count: 7,
      },
    ],
    evidence: [
      ...base.evidence,
      { ...base.evidence[0], id: 'E09', target: secondDoi, title: 'TIE citing paper' },
    ],
  }
  const events = {},
    nodes = {
      side: {},
      main: {},
      dialog: { showModal() {} },
      rows: { scrollIntoView() {} },
    }
  const document = {
    getElementById: (id) => nodes[id],
    addEventListener: (name, f) => {
      events[name] = f
    },
    body: { classList: { remove() {} } },
  }
  const context = {
    window: {},
    document,
    clearTimeout,
    location: { hash: '' },
    history: { replaceState() {} },
    fetch: async (path) => ({
      ok: true,
      json: async () =>
        path === '/api/runs'
          ? { ready: true, defaults: run.input, list: [{ ...run.input, ...run }] }
          : run,
    }),
  }
  await runInNewContext(await readFile('web/app.js', 'utf8'), context)
  assert.equal(load(nodes.main.innerHTML)('.hero-works button').length, 2)
  assert.match(load(nodes.main.innerHTML)('.hero').text(), /2 篇代表作的引用调研/)
  await events.click({
    target: {
      closest: () => ({
        classList: { contains: () => false },
        dataset: { act: 'pickwork:1' },
      }),
    },
  })
  const rows = load(nodes.main.innerHTML)('.paper')
  assert.equal(rows.length, 1)
  assert.match(rows.text(), /TIE citing paper/)
})
