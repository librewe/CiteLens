import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { files, newRun, survey, history } from './survey.js'
import { counts, getKey, model, api } from './core.js'
import defaults from '../examples/chen.json' with { type: 'json' }

const port = Number(process.env.PORT || 4317)
const key = getKey()
let current
const staticFiles = {
  '/': 'web/index.html',
  '/style.css': 'web/style.css',
  '/app.js': 'web/app.js',
  '/mark.svg': 'web/mark.svg',
  '/icons.js': 'node_modules/lucide/dist/umd/lucide.min.js',
}
const types = {
  html: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  svg: 'image/svg+xml',
  json: 'application/json',
}
const catalog = new Map()
async function sync() {
  for (const item of await history()) {
    if (current?.run.id === item.run.id) continue
    catalog.set(item.run.id, item)
  }
}
await sync()
const interrupted = (run) => run.status === 'running' && current?.run.id !== run.id
function summary(run) {
  const { id, input, createdAt, status } = run
  return {
    id,
    name: input.name,
    english: input.english,
    institution: input.institution,
    authorId: input.authorId,
    profile: input.profile,
    focus: input.focus,
    from: input.from,
    to: input.to,
    createdAt,
    status: interrupted(run) ? 'interrupted' : status,
    title: run.works[0]?.title,
    works: run.works.length,
    until: input.until,
    reading: input.reading || 'cited',
    review: input.review || 'off',
    replayOf: run.replayOf,
    total: run.evidence.length,
  }
}
async function receive(req) {
  if (req.headers['content-type'] !== 'application/json' || req.headers['x-citelens'] !== 'local')
    throw Error('请求格式无效')
  let data = ''
  req.setEncoding('utf8')
  for await (const s of req) {
    data += s
    if (data.length > 5000) throw Error('请求过大')
  }
  return JSON.parse(data)
}
const server = createServer(async (req, res) => {
  function respond(body, code = 200, type = 'json') {
    res.writeHead(code, {
      'Content-Type': types[type] + '; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    })
    res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body))
  }
  try {
    const host = req.headers.host
    if (
      !['127.0.0.1:' + port, 'localhost:' + port].includes(host) ||
      (req.headers.origin && req.headers.origin !== 'http://' + host)
    )
      return respond({ error: '只接受本地请求' }, 403)
    const path = req.url.split('?')[0]
    if (req.method === 'GET' && Object.hasOwn(staticFiles, path)) {
      const file = staticFiles[path]
      return respond(await readFile(file), 200, file.split('.').pop())
    }
    if (req.method === 'GET' && path === '/api/runs') {
      await sync()
      return respond({
        ready: !!key,
        model,
        provider: api.native ? 'DeepSeek' : '自定义接口',
        defaults,
        active: current?.run.id,
        list: [...catalog.values()]
          .map((x) => summary(x.run))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      })
    }
    if (req.method === 'POST' && path === '/api/runs') {
      const run = newRun(await receive(req))
      if (current) return respond({ error: '已有探索在运行，请稍后再试。' }, 409)
      const controller = new AbortController()
      current = { run, controller }
      catalog.set(run.id, { run, root: '.local/runs' })
      survey(run, { key, signal: controller.signal })
        .catch((err) => {
          run.status = 'failed'
          run.issues.push('本地写入失败 · ' + err.message)
        })
        .finally(() => {
          current = null
        })
      return respond(summary(run), 202)
    }
    const [, id, file] = path.match(/^\/api\/runs\/([\da-f-]+)(?:\/([\w.]+))?$/) || []
    const item = catalog.get(id)
    if (item && req.method === 'POST' && file === 'cancel') {
      await receive(req)
      if (current?.run.id !== id) return respond({ error: '探索已经结束' }, 409)
      current.controller.abort()
      return respond({ ok: true })
    }
    if (item && req.method === 'GET') {
      if (!file) {
        const { outputs, ...run } = item.run
        if (interrupted(run)) run.status = 'interrupted'
        return respond({ ...run, stats: counts(run) })
      }
      if (files.includes(file))
        return respond(await readFile(item.root + '/' + id + '/' + file), 200, file.split('.').pop())
    }
    respond({ error: '没有找到这条记录' }, 404)
  } catch (err) {
    respond({ error: err.code ? '无法读取本地文件' : err.message }, 400)
  }
})
server.listen(port, '127.0.0.1', () =>
  console.log(
    '引迹 CiteLens  http://127.0.0.1:' +
      port +
      '  ·  ' +
      (api.native ? 'DeepSeek' : '自定义接口 ' + model) +
      ' ' +
      (key ? '已配置' : '未配置'),
  ),
)
