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
  await click('filter:支持')
  assert.equal(load(nodes.main.innerHTML)('.paper').length, 3)
  await click('detail:E01')
  assert.equal(load(nodes.dialog.innerHTML)('mark').text(), run.evidence[0].quote)
  await click('tab:trace')
  assert.match(nodes.main.innerHTML, /扩读上下文/)
  await click('new')
  assert.equal(load(nodes.dialog.innerHTML)('input[name=limit]').val(), '8')
  assert.equal(load(nodes.dialog.innerHTML)('input[name=authorId]').length, 1)
  assert.equal(load(nodes.dialog.innerHTML)('input[name=from]').attr('min'), '1900')
  await click('export')
  assert.equal(load(nodes.dialog.innerHTML)('a[download]').length, 7)
})
