import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdir, rename, stat, unlink } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { execFileSync } from 'node:child_process'

// The judging model sits behind an OpenAI-compatible chat-completions API.
// DeepSeek is the default. Another endpoint is selected with environment
// variables only, so that no address or key is ever stored in the repository
// or in a run record: CITELENS_API_URL, CITELENS_MODEL, CITELENS_API_KEY.
const defaultApi = 'https://api.deepseek.com/chat/completions'
function setting(name) {
  if (process.env[name]?.trim()) return process.env[name].trim()
  if (process.platform === 'win32' && /^[A-Z_]+$/.test(name)) {
    try {
      return execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `[Environment]::GetEnvironmentVariable('${name}','User')`,
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 5000 },
      ).trim()
    } catch {}
  }
  return ''
}
/** Normalize a configured endpoint to a chat-completions URL; plain http only on this machine. */
export function apiUrl(value) {
  if (!value) return defaultApi
  let url
  try {
    url = new URL(value)
  } catch {
    throw Error('CITELENS_API_URL 不是有效地址')
  }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))
    throw Error('CITELENS_API_URL 需使用 https（本机地址可用 http）')
  if (url.username || url.password) throw Error('CITELENS_API_URL 不能包含账号信息')
  if (!/\/chat\/completions\/?$/.test(url.pathname))
    url.pathname = url.pathname.replace(/\/$/, '') + '/chat/completions'
  return url.href
}
const customApi = process.env.CITELENS_API_URL?.trim() || ''
export const api = {
  url: apiUrl(customApi),
  // DeepSeek-only request fields are sent to DeepSeek alone.
  native: !customApi,
}
export const model = process.env.CITELENS_MODEL?.trim() || 'deepseek-flash'

export const minWorks = 2
const aclProfile = /^https:\/\/aclanthology\.org\/people\/[\w-]+\/(?:unverified\/)?$/
export function normalizeOpenAlexAuthorId(value) {
  const text = String(value ?? '').trim(),
    match = text.match(/^(?:https?:\/\/(?:api\.)?openalex\.org\/(?:authors\/)?)?(A\d{4,20})\/?$/i)
  if (!match) throw Error('OpenAlex 作者 ID 应形如 A123456789，或 https://openalex.org/A123456789')
  return match[1].toUpperCase()
}
export function getKey() {
  // A custom endpoint never receives the DeepSeek key.
  return customApi ? setting('CITELENS_API_KEY') : setting('DEEPSEEK_API_KEY_NLP')
}

export function validate(raw) {
  const input = {}
  for (const field of ['name', 'english', 'institution', 'profile', 'authorId', 'coauthor', 'focus']) {
    const value = raw[field] ?? ''
    if (typeof value !== 'string' || value.length > 200) throw Error('输入过长或格式错误 ' + field)
    input[field] = value.trim()
  }
  if (!input.name || !input.english || !input.institution) throw Error('请填写姓名、论文署名和机构英文名')
  if (input.authorId) input.authorId = normalizeOpenAlexAuthorId(input.authorId)
  if (input.profile && !aclProfile.test(input.profile))
    throw Error('请输入 ACL Anthology 作者页网址，保留结尾的 /')
  if (!input.authorId && !input.profile) {
    input.profile =
      'https://aclanthology.org/people/' + input.english.toLowerCase().replace(/\s+/g, '-') + '/'
    if (!aclProfile.test(input.profile)) throw Error('请输入 ACL Anthology 作者页网址，保留结尾的 /')
  }
  const year = new Date().getFullYear()
  // The ACL listing parser covers modern ids from 2020 onward. An explicit
  // OpenAlex author id can also reach older and non-ACL publications.
  const firstYear = input.authorId ? 1900 : 2020
  for (const [field, min, max] of [
    ['from', firstYear, year],
    ['to', firstYear, year],
    ['until', firstYear, year],
    ['works', minWorks, 8],
    ['limit', 1, 40],
    ['httpBudget', 1, 1200],
    ['modelBudget', 0, 300],
  ]) {
    if (!Number.isInteger(raw[field]) || raw[field] < min || raw[field] > max)
      throw Error(field + ' 应为 ' + min + ' 至 ' + max + ' 的整数')
    input[field] = raw[field]
  }
  if (input.from > input.to || input.until < input.to) throw Error('请检查发表年份与后续论文截止年')
  if (!['lead', 'cited', 'coverage'].includes(raw.order) || !['both', 'acl'].includes(raw.source))
    throw Error('请选择代表作排序规则与全文来源')
  // Optional reading-strategy fields. Inputs written before they existed keep
  // validating; `reading: 'cited'` reproduces the earlier fixed order.
  const reading = raw.reading === undefined || raw.reading === '' ? 'adaptive' : raw.reading
  if (!['adaptive', 'cited'].includes(reading)) throw Error('请选择阅读策略')
  const extra = raw.extra === undefined || raw.extra === '' ? 0 : raw.extra
  if (!Number.isInteger(extra) || extra < 0 || extra > 24) throw Error('extra 应为 0 至 24 的整数')
  const review = raw.review === undefined || raw.review === '' ? 'on' : raw.review
  if (!['on', 'off'].includes(review)) throw Error('请选择是否复审正向证据')
  return { ...input, order: raw.order, source: raw.source, reading, extra, review }
}
export const hash = (data) => createHash('sha256').update(data).digest('hex')
export const norm = (text) =>
  String(text ?? '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')

// Bibliographic APIs differ in how they preserve TeX markup. Strip only common
// formatting commands so that titles displayed in the report stay readable and
// two copies of the same work can be compared without treating markup as text.
const texCommand =
  /\\(?:textrm|textnormal|text|mathrm|mathit|mathbf|mathsf|mathtt|emph|textit|textbf|operatorname|mbox|url)\s*\{([^{}]*)\}/g
export function plainTitle(value) {
  let text = String(value ?? '')
  for (let i = 0; i < 6; i++) {
    const next = text.replace(texCommand, '$1')
    if (next === text) break
    text = next
  }
  return text
    .replace(/[_^{}$]/g, ' ')
    .replace(/\s+([,.;:!?\])])/g, '$1')
    .replace(/([([{])\s+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}
export const titleKey = (text) => norm(plainTitle(text))

// DOI metadata is sometimes retitled, or contains artefacts such as a repeated
// article ("A : A"). Treat the title as corroboration rather than an exact key:
// identical normalized text, or at least 90% character-level similarity. Editing
// only punctuation and TeX markup yields identical keys; a duplicated word is a
// small edit. Callers also know the DOI they resolved, and short titles are
// never accepted this way.
function textSimilarity(a, b) {
  const previous = new Uint16Array(b.length + 1)
  for (let j = 0; j <= b.length; j++) previous[j] = j
  for (let i = 1; i <= a.length; i++) {
    let diagonal = previous[0]
    previous[0] = i
    for (let j = 1; j <= b.length; j++) {
      const above = previous[j]
      previous[j] = Math.min(
        previous[j] + 1,
        previous[j - 1] + 1,
        diagonal + (a[i - 1] === b[j - 1] ? 0 : 1),
      )
      diagonal = above
    }
  }
  return 1 - previous[b.length] / Math.max(a.length, b.length)
}
export function titlesAgree(a, b) {
  const left = titleKey(a),
    right = titleKey(b)
  if (!left || !right) return false
  if (left === right) return true
  return Math.min(left.length, right.length) >= 12 && textSimilarity(left, right) >= 0.9
}

const legalSuffix = new Set([
  'ltd',
  'limited',
  'inc',
  'incorporated',
  'corp',
  'corporation',
  'co',
  'company',
  'llc',
  'llp',
  'gmbh',
  'plc',
  'sa',
  'ag',
  'bv',
])
function orgWords(value, directory = false) {
  const words =
    plainTitle(value)
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) || []
  while (words[0] === 'the') words.shift()
  if (directory) while (words.length > 1 && legalSuffix.has(words.at(-1))) words.pop()
  return words
}

/** Match a directory organisation as whole words inside one paper affiliation. */
export function orgMatches(affiliation, organisation) {
  const wanted = orgWords(organisation, true),
    candidate = orgWords(affiliation)
  if (!wanted.length || wanted.join('').length < 3 || candidate.length < wanted.length) return false
  for (let i = 0; i <= candidate.length - wanted.length; i++)
    if (wanted.every((word, j) => candidate[i + j] === word)) return true
  return false
}

export async function atomic(path, content) {
  const temp = path + '.' + crypto.randomUUID() + '.tmp'
  await writeFile(temp, content)
  await rename(temp, path)
}
export function event(run, stage, action, detail, url = '') {
  run.events.push({ time: new Date().toISOString(), stage, action, detail, url })
}
/**
 * Record a decision that intermediate evidence triggered: what was observed,
 * and what the agent chose to do next. Kept as a normal event so older readers
 * of process.json still see it, with the two parts also stored separately.
 */
export function decide(run, stage, action, trigger, choice, url = '', subject = '') {
  run.events.push({
    time: new Date().toISOString(),
    stage,
    action,
    detail: (subject ? subject + ' · ' : '') + '依据：' + trigger + ' → 决定：' + choice,
    url,
    decision: { trigger, choice, ...(subject ? { subject } : {}) },
  })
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
export function transport(run, signal, options = {}) {
  const last = new Map(),
    pending = new Map(),
    failed = new Map(),
    fetchImpl = options.fetchImpl ?? fetch,
    cacheDir = options.cacheDir ?? '.cache',
    maxBytes = options.maxBytes ?? 36 * 1024 * 1024
  async function get(url, kind = 'text') {
    const key = kind + ':' + url
    if (failed.has(key)) throw failed.get(key)
    if (pending.has(key)) return pending.get(key)
    const promise = load(url, kind)
      .catch((err) => {
        if (!signal.aborted) failed.set(key, err)
        throw err
      })
      .finally(() => pending.delete(key))
    pending.set(key, promise)
    return promise
  }
  async function load(url, kind) {
    const u = publicUrl(url)
    signal.throwIfAborted()
    const path = cacheDir + '/' + hash(url) + (kind === 'pdf' ? '.pdf' : '.txt'),
      partial = path + '.part'
    await mkdir(cacheDir, { recursive: true })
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
    let partialBytes = Buffer.alloc(0)
    if (kind === 'pdf') {
      try {
        partialBytes = await readFile(partial)
        if (!partialBytes.length || partialBytes.length > maxBytes) partialBytes = Buffer.alloc(0)
      } catch {}
    }
    // The citation index is shared and unauthenticated: it rate-limits in bursts,
    // and losing it costs the citation contexts, so it gets more patience.
    const scholarly = u.hostname.includes('semanticscholar')
    const attempts =
        kind === 'pdf' ? (options.pdfAttempts ?? 12) : (options.attempts ?? (scholarly ? 4 : 2)),
      timeoutMs = kind === 'pdf' ? (options.pdfTimeout ?? 180000) : (options.requestTimeout ?? 30000),
      pauseBase = options.retryDelay ?? (kind === 'pdf' ? 600 : 900)
    let lastError
    for (let attempt = 0; attempt < attempts; attempt++) {
      signal.throwIfAborted()
      if (run.stats.http >= run.input.httpBudget) throw Error('检索请求预算已用完')
      const gap = options.minGapMs ?? (scholarly ? 1200 : 220)
      const wait = (last.get(u.hostname) || 0) + gap - Date.now()
      if (wait > 0) await delay(wait, null, { signal })
      last.set(u.hostname, Date.now())
      run.stats.http++
      let status,
        retryable = true,
        resumable = true,
        base = partialBytes,
        received = [],
        receivedBytes = 0,
        expected = 0
      try {
        const headers = { 'User-Agent': 'CiteLens/1.0 (academic evidence research)' }
        if (kind === 'pdf' && base.length) headers.Range = 'bytes=' + base.length + '-'
        const r = await fetchImpl(u, {
          headers,
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
        })
        status = r.status
        if (status === 416 && base.length) {
          base = Buffer.alloc(0)
          partialBytes = Buffer.alloc(0)
          resumable = false
          await unlink(partial).catch(() => {})
          throw Error('分段续传范围无效')
        }
        if (!r.ok) {
          retryable = status === 429 || status >= 500
          throw Error('HTTP ' + status)
        }
        if (kind === 'pdf') {
          const range = r.headers.get('content-range'),
            total = Number(range?.match(/\/(\d+)$/)?.[1] ?? r.headers.get('content-length') ?? 0)
          if (status === 206) {
            if (Number(range?.match(/^bytes (\d+)-/)?.[1]) !== base.length) {
              resumable = false
              throw Error('分段响应起点不匹配')
            }
          } else if (base.length) {
            base = Buffer.alloc(0)
            partialBytes = Buffer.alloc(0)
          }
          if (total > maxBytes) {
            retryable = false
            resumable = false
            throw Error('超过 36 MB 解析上限')
          }
          expected = total
        }
        for await (const chunk of r.body) {
          const bytes = Buffer.from(chunk)
          receivedBytes += bytes.length
          if (base.length + receivedBytes > maxBytes) {
            retryable = false
            resumable = false
            throw Error('超过 36 MB 解析上限')
          }
          received.push(bytes)
        }
        const data = kind === 'pdf' ? Buffer.concat([base, ...received]) : Buffer.concat(received)
        if (kind === 'pdf') {
          if (expected && data.length !== expected)
            throw Error('下载不完整 ' + data.length + '/' + expected)
          if (!data.subarray(0, 1024).includes('%PDF-')) {
            retryable = false
            resumable = false
            throw Error('未返回 PDF')
          }
          await atomic(path, data)
          await unlink(partial).catch(() => {})
        } else await atomic(path, data)
        const value = parse(data)
        event(run, '检索', '读取来源', u.hostname + ' · ' + Math.ceil(data.length / 1024) + ' KB', url)
        return value
      } catch (e) {
        signal.throwIfAborted()
        lastError = e
        if (kind === 'pdf') {
          if (resumable && base.length + receivedBytes > 0) {
            partialBytes = Buffer.concat([base, ...received])
            await writeFile(partial, partialBytes)
          } else if (!resumable) await unlink(partial).catch(() => {})
        }
        const retry = attempt < attempts - 1 && retryable
        event(
          run,
          '检索',
          retry ? '稍后重试' : '读取失败',
          u.hostname +
            ' · ' +
            e.message +
            (kind === 'pdf' && partialBytes.length
              ? '（已保留 ' + partialBytes.length + ' 字节续传进度）'
              : ''),
          url,
        )
        if (!retry) throw e
        await delay(status === 429 ? 3200 * 2 ** attempt : pauseBase * 2 ** attempt, null, { signal })
      }
    }
    throw lastError ?? Error('读取失败')
  }
  async function prefetch(urls, concurrency = 6) {
    const list = [...new Set(urls)]
    let cursor = 0
    async function worker() {
      while (cursor < list.length) {
        const url = list[cursor++]
        try {
          await get(url, 'pdf')
        } catch (err) {
          if (signal.aborted) throw err
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, worker))
  }
  async function isCached(url, kind = 'pdf') {
    try {
      const info = await stat(cacheDir + '/' + hash(url) + (kind === 'pdf' ? '.pdf' : '.txt'))
      return (
        info.isFile() && info.size > 0 && Date.now() - info.mtimeMs < (kind === 'pdf' ? 30 : 3) * 86400000
      )
    } catch {
      return false
    }
  }
  return {
    text: (url) => get(url),
    json: (url) => get(url, 'json'),
    pdf: (url) => get(url, 'pdf'),
    prefetch,
    isCached,
  }
}
