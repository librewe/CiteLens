import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdir, rename, stat } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { execFileSync } from 'node:child_process'

export const model = 'deepseek-flash'
export function getKey() {
  if (process.env.DEEPSEEK_API_KEY_NLP) return process.env.DEEPSEEK_API_KEY_NLP.trim()
  if (process.platform === 'win32') {
    try {
      return execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "[Environment]::GetEnvironmentVariable('DEEPSEEK_API_KEY_NLP','User')",
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 5000 },
      ).trim()
    } catch {}
  }
  return ''
}

export function validate(raw) {
  const input = {}
  for (const field of ['name', 'english', 'institution', 'profile', 'coauthor', 'focus']) {
    const value = raw[field] ?? ''
    if (typeof value !== 'string' || value.length > 200) throw Error('输入过长或格式错误 ' + field)
    input[field] = value.trim()
  }
  if (!input.name || !input.english || !input.institution) throw Error('请填写姓名、论文署名和机构英文名')
  if (!input.profile)
    input.profile =
      'https://aclanthology.org/people/' + input.english.toLowerCase().replace(/\s+/g, '-') + '/'
  if (!/^https:\/\/aclanthology\.org\/people\/[\w-]+\/(?:unverified\/)?$/.test(input.profile))
    throw Error('请输入 ACL Anthology 作者页网址，保留结尾的 /')
  const year = new Date().getFullYear()
  for (const [field, min, max] of [
    ['from', 2020, year],
    ['to', 2020, year],
    ['until', 2020, year],
    ['works', 1, 8],
    ['limit', 1, 40],
    ['httpBudget', 1, 600],
    ['modelBudget', 0, 160],
  ]) {
    if (!Number.isInteger(raw[field]) || raw[field] < min || raw[field] > max)
      throw Error(field + ' 应为 ' + min + ' 至 ' + max + ' 的整数')
    input[field] = raw[field]
  }
  if (input.from > input.to || input.until < input.to) throw Error('请检查发表年份与后续论文截止年')
  if (!['lead', 'cited'].includes(raw.order) || !['both', 'acl'].includes(raw.source))
    throw Error('请选择代表作排序规则与全文来源')
  return { ...input, order: raw.order, source: raw.source }
}
export const hash = (data) => createHash('sha256').update(data).digest('hex')
export const norm = (text) =>
  String(text ?? '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
export async function atomic(path, content) {
  const temp = path + '.' + crypto.randomUUID() + '.tmp'
  await writeFile(temp, content)
  await rename(temp, path)
}
export function event(run, stage, action, detail, url = '') {
  run.events.push({ time: new Date().toISOString(), stage, action, detail, url })
}
export function problem(run, detail) {
  if (!run.issues.includes(detail)) run.issues.push(detail)
}
export function counts(run) {
  const sum = (key) => run.works.reduce((n, w) => n + (w[key] || 0), 0)
  const count = (label) => run.evidence.filter((e) => e.status === label).length
  return {
    ...run.stats,
    found: sum('found'),
    unique: sum('unique'),
    eligible: sum('eligible'),
    checked: count('支持') + count('过滤'),
    supported: count('支持'),
    filtered: count('过滤'),
    unknown: count('未知'),
  }
}

// Only public, fixed research providers. Do not follow arbitrary PDF redirects.
const hosts = new Set([
  'x-lance.sjtu.edu.cn',
  'aclanthology.org',
  'api.openalex.org',
  'api.semanticscholar.org',
  'arxiv.org',
  'www.aclweb.org',
  'api.opencitations.net',
])
export function publicUrl(url) {
  const u = new URL(url)
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !hosts.has(u.hostname))
    throw Error('来源不在可访问范围内 ' + u.hostname)
  return u
}
export function transport(run, signal) {
  const last = new Map()
  async function get(url, kind = 'text') {
    const u = publicUrl(url)
    signal.throwIfAborted()
    const path = '.cache/' + hash(url) + (kind === 'pdf' ? '.pdf' : '.txt')
    await mkdir('.cache', { recursive: true })
    const parse = (b) => (kind === 'pdf' ? b : kind === 'json' ? JSON.parse(b) : b.toString())
    try {
      const { mtimeMs } = await stat(path)
      if (Date.now() - mtimeMs < (kind === 'pdf' ? 30 : 3) * 86400000) {
        const value = parse(await readFile(path))
        run.stats.hits++
        event(run, '检索', '复用缓存', u.hostname + ' · ' + new Date(mtimeMs).toISOString(), url)
        return value
      }
    } catch {}
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted()
      if (run.stats.http >= run.input.httpBudget) throw Error('检索请求预算已用完')
      const wait =
        (last.get(u.hostname) || 0) + (u.hostname.includes('semanticscholar') ? 1200 : 220) - Date.now()
      if (wait > 0) await delay(wait, null, { signal })
      last.set(u.hostname, Date.now())
      run.stats.http++
      let status
      try {
        const r = await fetch(u, {
          headers: { 'User-Agent': 'CiteLens/1.0 (academic evidence research)' },
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
        })
        status = r.status
        if (!r.ok) throw Error('HTTP ' + status)
        const chunks = []
        let size = 0
        for await (const chunk of r.body) {
          size += chunk.length
          if (size > 36 * 1024 * 1024) throw Error('超过 36 MB 解析上限')
          chunks.push(chunk)
        }
        const data = Buffer.concat(chunks)
        if (kind === 'pdf' && !data.subarray(0, 1024).includes('%PDF-')) throw Error('未返回 PDF')
        const value = parse(data)
        await atomic(path, data)
        event(run, '检索', '读取来源', u.hostname + ' · ' + Math.ceil(size / 1024) + ' KB', url)
        return value
      } catch (e) {
        signal.throwIfAborted()
        const retry = !attempt && (!status || status === 429 || status >= 500)
        event(run, '检索', retry ? '稍后重试' : '读取失败', u.hostname + ' · ' + e.message, url)
        if (!retry) throw e
        await delay(status === 429 ? 3200 : 900, null, { signal })
      }
    }
  }
  return { text: (url) => get(url), json: (url) => get(url, 'json'), pdf: (url) => get(url, 'pdf') }
}
