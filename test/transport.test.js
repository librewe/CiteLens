import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hash, transport } from '../src/core.js'

const pdf = Buffer.concat([
  Buffer.from('%PDF-1.4\n'),
  Buffer.from('x'.repeat(8192)),
  Buffer.from('\n%%EOF\n'),
])
const run = () => ({ stats: { http: 0, hits: 0 }, input: { httpBudget: 20 }, events: [] })
const signal = new AbortController().signal

async function scratch(name) {
  return mkdtemp(join(tmpdir(), 'citelens-' + name + '-'))
}

test('PDF 请求被总超时中断后保留已下载字节，下一次同一下载用 Range 续传', async () => {
  const cacheDir = await scratch('resume')
  try {
    const url = 'https://arxiv.org/pdf/2401.00001'
    const first = pdf.subarray(0, 3000)
    const calls = []
    const r = run()
    const io = transport(r, signal, {
      cacheDir,
      pdfTimeout: 80,
      pdfAttempts: 2,
      retryDelay: 1,
      minGapMs: 0,
      fetchImpl: async (target, init) => {
        calls.push(init.headers.Range ?? 'full')
        if (!init.headers.Range)
          return {
            status: 200,
            ok: true,
            headers: new Headers({ 'content-length': String(pdf.length) }),
            body: {
              async *[Symbol.asyncIterator]() {
                yield first
                await new Promise((_, reject) =>
                  init.signal.addEventListener('abort', () => reject(init.signal.reason), {
                    once: true,
                  }),
                )
              },
            },
          }
        const start = Number(init.headers.Range.match(/^bytes=(\d+)-$/)[1])
        assert.equal(start, first.length)
        return {
          status: 206,
          ok: true,
          headers: new Headers({
            'content-length': String(pdf.length - start),
            'content-range': `bytes ${start}-${pdf.length - 1}/${pdf.length}`,
          }),
          body: {
            async *[Symbol.asyncIterator]() {
              yield pdf.subarray(start, start + 2000)
              yield pdf.subarray(start + 2000)
            },
          },
        }
      },
    })
    const data = await io.pdf(url)
    assert.deepEqual(data, pdf)
    assert.deepEqual(calls, ['full', `bytes=${first.length}-`])
    assert.equal(r.stats.http, 2)
    assert.deepEqual(await readFile(join(cacheDir, hash(url) + '.pdf')), pdf)
    await assert.rejects(stat(join(cacheDir, hash(url) + '.pdf.part')))
    assert.equal(await io.isCached(url), true)
    assert.equal(await io.isCached('https://arxiv.org/pdf/2401.09999'), false)
    assert.ok(r.events.some((event) => /保留 \d+ 字节续传进度/.test(event.detail)))
    assert.ok(r.events.some((event) => event.action === '读取来源' && event.url === url))
  } finally {
    await rm(cacheDir, { recursive: true, force: true })
  }
})

test('并行预取去重同一 URL，并在下载层按 PDF 重试与缓存', async () => {
  const cacheDir = await scratch('prefetch')
  try {
    const urls = [
      'https://arxiv.org/pdf/2401.00002',
      'https://arxiv.org/pdf/2401.00002',
      'https://arxiv.org/pdf/2401.00003',
    ]
    const calls = new Map()
    const r = run()
    const io = transport(r, signal, {
      cacheDir,
      pdfTimeout: 5000,
      minGapMs: 0,
      fetchImpl: async (target) => {
        calls.set(target.href, (calls.get(target.href) || 0) + 1)
        return {
          status: 200,
          ok: true,
          headers: new Headers({ 'content-length': String(pdf.length) }),
          body: {
            async *[Symbol.asyncIterator]() {
              yield pdf
            },
          },
        }
      },
    })
    await io.prefetch(urls, 2)
    assert.equal(calls.size, 2)
    assert.deepEqual([...calls.values()], [1, 1])
    assert.equal(r.stats.http, 2)
    for (const url of new Set(urls))
      assert.deepEqual(await readFile(join(cacheDir, hash(url) + '.pdf')), pdf)
  } finally {
    await rm(cacheDir, { recursive: true, force: true })
  }
})
