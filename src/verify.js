import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { history } from './survey.js'
import { hash } from './core.js'
import { citationMarker, readPdf } from './reader.js'

const item = (await history()).find(({ run }) => !process.argv[2] || run.id === process.argv[2])
if (!item) throw Error('找不到该次探索')
const { run } = item
console.log('核对本地 PDF · ' + run.id)
let ok = 0
for (const e of run.evidence) {
  if (!e.quote) continue
  try {
    const data = await readFile('.cache/' + hash(e.pdf) + '.pdf')
    assert.equal(hash(data), e.sha256, 'PDF 内容已变化')
    const paper = await readPdf(
      data,
      run.works.find((w) => w.doi === e.target),
    )
    assert.ok(
      paper.windows.some(
        (w) =>
          w.page === e.page && w.expanded.includes(e.quote) && citationMarker(w, e.quote) === e.marker,
      ),
      '引文窗口不匹配',
    )
    console.log(e.id, 'PDF 第 ' + e.page + ' 页 · 版本、标记与原文一致')
    ok++
  } catch (err) {
    console.error(e.id, err.code === 'ENOENT' ? '本地无此 PDF 缓存' : err.message)
    process.exitCode = 1
  }
}
console.log(ok + ' 条回查通过，共 ' + run.evidence.filter((e) => e.quote).length + ' 条短引。')
