// Treat bibliographic matching and interpreting a citation as separate steps.
// In particular a model name alone cannot establish that this is the cited work.
const flat = (str) => str.replace(/\s+/gu, ' ').trim()
const escapeRegex = (str) => str.replace(/[.*+?^$()|[\]\\]/g, '\\$&')
/** Find the literal marker used in an exact quote from this window. */
export function citationMarker(window, quote) {
  if (window.marker && quote.includes(window.marker)) return window.marker
  return window.alternateMarkers?.find((marker) => {
    const end = /[\p{L}\p{N}]$/u.test(marker) ? '(?![\\p{L}\\p{N}])' : ''
    return new RegExp('(?<![\\p{L}\\p{N}])' + escapeRegex(marker) + end, 'u').test(quote)
  })
}

const surname = (name) => (name ?? '').trim().split(',')[0].trim().split(/\s+/).at(-1)
const clean = (str) =>
  str
    .normalize('NFKC')
    .replace(/[\u00ad\u200b\u2060]/gu, '')
    .replace(/\r\n?/g, '\n')
    .replace(/(\p{Ll})-[ \t]*\n[ \t]*(?=\p{L})/gu, '$1')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n+ */g, '\n')

// Ignore typography, punctuation and PDF word breaks while retaining offsets
// into the text that will actually be returned to the caller.
function indexText(text) {
  let key = ''
  const offsets = []
  for (const { index, 0: letter } of text.matchAll(/[\p{L}\p{N}]/gu)) {
    const token = letter.toLowerCase()
    key += token
    for (let i = 0; i < token.length; i++) offsets.push(index)
  }
  offsets.push(text.length)
  return { key, offsets }
}

const heading =
  /(?:^|[\n\f])(?:\d+\.?\s+)?(?:references(?: and notes)?|bibliography|参考文献)\s*:?(?=[\n\f]|$)/im
// Require a standalone appendix heading or an A-section at the start of a PDF
// page. A line in the middle of a title can also start with "A New ...".
const appendix =
  /^(?:APPENDIX|Appendix|Appendices|APPENDICES)(?: [A-Z](?:[.: ] .{1,75})?)?$|\f(?:Published as a conference paper[^\n]*\n)?(?=A(?:\.1)? [A-Z][^.,;\n]{2,78}\n)/m
const listNumber = /^(?:\[\s*(\d{1,4}|[A-Za-z]{1,10}\+?\d{2}[a-z]?)\s*\]|(\d{1,3})\.)\s*(?=\p{L})/gmu
const years = /\b(?:19|20)\d\d[a-z]?\b/g

// ICLR style may mention the year in the venue before the author's actual
// disambiguator ("Proceedings of the 2021 ... pp. 4173–4185, 2021b.").
function findYear(after) {
  const found = [...after.matchAll(years)]
  const first = found[0]
  if (!first) return null
  return (
    found.find(
      (m) =>
        m[0].startsWith(first[0].slice(0, 4)) &&
        m[0].length === 5 &&
        !/\.\s*\n\p{Lu}/u.test(after.slice(first.index, m.index)),
    ) || first
  )
}

function findEntry(refs, target) {
  const last = surname(target.authors?.[0])
  if (!last || !target.year) return { reason: '缺少第一作者或发表年份，无法绑定正文引文。' }
  const title = indexText(clean(target.title || '')).key
  const doi = indexText((target.doi || '').replace(/^https?:\/\/doi.org\//i, '')).key
  const { key, offsets } = indexText(refs)
  const term = [title, doi].find((t) => t.length >= 10 && key.includes(t))
  if (!term) return { reason: '参考文献区未匹配到目标题名或 DOI。' }
  const pos = key.indexOf(term)
  const begin = offsets[pos],
    end = offsets[pos + term.length - 1] + 1
  const name = escapeRegex(last)
  const numberings = [...refs.matchAll(listNumber)]
  const preceding = numberings.findLast((m) => m.index < begin)
  const firstAuthor = new RegExp(
    '^(?:(?:[\\p{Lu}][\\p{L}.\\-’\\x27]*\\s+){0,4})' + name + '(?=[\\s,.:])',
    'gmu',
  )
  const numbered =
    preceding &&
    begin - preceding.index < 1100 &&
    firstAuthor.test(flat(refs.slice(preceding.index + preceding[0].length, begin)))
  const anchor = numbered ? preceding[1] || preceding[2] : ''
  const prior = refs.slice(Math.max(0, begin - 1100, preceding?.index ?? 0), begin)
  const authors = [...prior.matchAll(new RegExp(firstAuthor.source, 'gmu'))]
  const author = authors.at(-1)
  if (!numbered && !author) return { reason: '题名命中，但第一作者无法交叉确认。' }
  const start = numbered ? preceding.index : begin - prior.length + author.index
  const limit = numberings.find((m) => m.index >= end)?.index ?? refs.length
  const before = refs.slice(start, begin)
  const after = refs.slice(end, Math.min(limit, end + 260))
  const priorYears = before.match(years) || []
  if (
    term === title &&
    (priorYears.length > 1 || (priorYears.length && /[\p{L}]/u.test(before.split(priorYears[0]).at(-1))))
  ) {
    return { reason: '题名与作者之间出现其他书目信息，无法绑定同一条记录。' }
  }
  const suffix = findYear(after)
  const year = priorYears[0] || suffix?.[0]
  const trailingYear = !priorYears.length && year ? after.slice(0, suffix.index + year.length) : ''
  const reference = flat(refs.slice(start, end) + trailingYear)
  if (!year || Math.abs(Number(year.slice(0, 4)) - Number(target.year)) > 1) {
    return { reason: '题名命中，但年份不明或与记录相差超过一年。', reference }
  }
  if (numbered) {
    if (/^\d+$/.test(anchor)) return { reference, anchor, number: Number(anchor) }
    return { reference, anchor, bracketKey: new RegExp('\\[' + escapeRegex(anchor) + '\\]', 'g') }
  }

  // A repeated author-year with no differentiating suffix is unsafe.
  const competing = [...refs.matchAll(new RegExp(firstAuthor.source, 'gmu'))].some((m) => {
    if (m.index >= start && m.index < end) return false
    const next = refs.slice(m.index, Math.min(m.index + 900, m.index < start ? start : refs.length))
    return findYear(next)?.[0] === year
  })
  if (competing) return { reference, reason: '存在多条同姓同年书目，缺少可区分的引文标记。' }
  const second = surname(target.authors?.[1])
  const pair = second ? '|(?:and|&)\\s+' + escapeRegex(second) + '\\s*' : ''
  const pattern =
    '(?<![\\p{L}\\p{N}])' +
    name +
    '\\s*(?:et\\s+al\\.?\\s*' +
    pair +
    ')?[,;:]?\\s*\\(?\\s*' +
    '(?:(?:19|20)\\d\\d[a-z]?[,;]\\s*){0,5}' +
    year +
    '(?![\\p{L}\\p{N}])\\)?'
  return { reference, anchor: last + ' ' + year, authorYear: new RegExp(pattern, 'giu') }
}

function numericHits(text, number) {
  const groups = text.matchAll(
    /\[\s*\d{1,4}\s*\]\s*[–—-]\s*\[\s*\d{1,4}\s*\]|\[\s*\d{1,4}(?:\s*[,;–—-]\s*\d{1,4})*\s*\]/g,
  )
  return [...groups].filter((m) =>
    m[0]
      .replace(/[\[\]]/g, '')
      .split(/[,;]/)
      .some((part) => {
        const [lo, hi = lo] = part.split(/[–—-]/).map(Number)
        return lo <= number && number <= hi
      }),
  )
}
function clip(text, index, size, length) {
  const start = Math.max(0, Math.min(index - Math.floor((size - length) * 0.43), text.length - size))
  const end = start + size
  return text
    .slice(start, end)
    .replace(start ? /^\S{1,25}\s/ : /^$/, '')
    .replace(end < text.length ? /\s\S{1,25}$/ : /^$/, '')
    .trim()
}

const sections =
  /^(?:(?:\d+|[A-Z])(?:\.\d+)*\.? +[A-Z][^\n.]{1,75}|Abstract|Introduction|Background|Related Work|Method(?:ology)?|Experiments|Results|Discussion|Conclusion[s]?)$/gm
const active =
  /\b(?:we|our|use[ds]?|using|adopt\w*|extend\w*|build\w* on|follow\w*|train\w*|evaluat\w*|outperform\w*|benchmark\w*|dataset\w*|improv\w*|effective\w*|baseline\w*)\b/gi

/** Locate a cited paper in page-ordered text. Page numbers are 1-based PDF pages. */
export function locate(pages, target) {
  const result = { reference: '', anchor: '', windows: [], reason: '' }
  const texts = pages.map(clean)
  if (!texts.some((t) => t.trim())) return { ...result, reason: '未提取到文本，可能为扫描版。' }
  const all = texts.join('\f')
  const marker = heading.exec(all)
  if (!marker) return { ...result, reason: '未可靠识别参考文献分界，停止以避免把书目当作正文。' }
  const refStart = marker.index + marker[0].length
  const end = appendix.exec(all.slice(refStart))
  const appendixStart = end ? refStart + end.index : all.length
  const refs = all.slice(refStart, appendixStart).replaceAll('\f', '\n')
  const entry = findEntry(refs, target)
  result.reference = entry.reference || ''
  result.anchor = entry.anchor || ''
  if (entry.reason) return { ...result, reason: entry.reason }
  let offset = 0,
    section = '正文'
  const candidates = []
  const body = []
  for (const [i, page] of texts.entries()) {
    const main = page.slice(0, Math.max(0, marker.index - offset))
    const supplement = page.slice(Math.max(0, appendixStart - offset))
    if (supplement && offset <= appendixStart + 1) section = '附录'
    const raw = main + '\n' + supplement
    offset += page.length + 1
    if (!raw.trim()) continue
    const text = flat(raw)
    const headings = [...raw.matchAll(sections)]
      .filter((m) => supplement || !/^[A-Z][. ]/.test(m[0]))
      .map((m) => ({ title: m[0], index: flat(raw.slice(0, m.index)).length }))
    const hits = entry.number
      ? numericHits(text, entry.number)
      : [...text.matchAll(entry.authorYear || entry.bracketKey)]
    body.push({ text, section, headings, hits, page: i + 1 })
    section = headings.at(-1)?.title || section
  }
  // A distinctive acronym introduced next to the citation may be used again
  // by itself in the experiments. Never collect unlinked name-only matches.
  const alias = target.title?.match(/^([A-Za-z][\w-]{2,24})\s*[:：]/)?.[1]
  const aliasBefore =
    alias &&
    /[A-Z].*[A-Z]|[a-z][A-Z]|\d/.test(alias) &&
    new RegExp('\\b' + escapeRegex(alias) + '\\)?(?: (?:dataset|model|benchmark))?\\s*\\(?\\s*$', 'i')
  const linked =
    aliasBefore &&
    body.some(({ text, hits }) => hits.some((m) => aliasBefore.test(text.slice(0, m.index))))
  if (!body.some((p) => p.hits.length)) {
    return { ...result, reason: '已匹配参考文献，但正文未定位到对应的明确引文标记。' }
  }
  for (const { text, section, headings, hits, page } of body) {
    const linkedMarkers = entry.number || entry.authorYear ? [...new Set(hits.map((hit) => hit[0]))] : []
    if (linked) {
      const pattern = new RegExp('\\b' + escapeRegex(alias) + '\\b', 'gi')
      for (const m of text.matchAll(pattern)) {
        if (!hits.some((h) => Math.abs(h.index - m.index) < 140)) {
          m.isAlias = true
          hits.push(m)
        }
      }
    }
    for (const m of hits) {
      const context = clip(text, m.index, 460, m[0].length)
      if (!context.includes(m[0])) continue
      const expanded = clip(text, m.index, 1400, m[0].length)
      // Nearby hits share a window. Retain the other forms matched to this bibliography entry.
      const alternateMarkers = linkedMarkers.filter(
        (marker) => marker !== m[0] && expanded.includes(marker),
      )
      const score = (context.match(active)?.length || 0) + (m.isAlias ? 0 : 4)
      candidates.push({
        page,
        section: headings.findLast((h) => h.index <= m.index)?.title || section,
        marker: m[0],
        context,
        expanded,
        ...(alternateMarkers.length ? { alternateMarkers } : {}),
        index: m.index,
        score,
        direct: !m.isAlias,
      })
    }
  }
  candidates.sort((a, b) => b.score - a.score)
  // Always retain a direct citation even if numerous resource-name mentions
  // in a long paper outrank it.
  const direct = candidates.find((c) => c.direct)
  const selected = direct ? [direct] : []
  for (const c of candidates) {
    if (
      selected.some(
        (s) => s.context === c.context || (s.page === c.page && Math.abs(s.index - c.index) < 180),
      )
    )
      continue
    selected.push(c)
    if (selected.length === 8) break
  }
  result.windows = selected.sort((a, b) => b.score - a.score).map(({ index, score, direct, ...w }) => w)
  if (!result.windows.length) result.reason = '引文标记没有足够的可读正文。'
  return result
}

/** PDF.js reads only in-memory bytes. Keep the caller's buffer transferable. */
export async function readPdf(bytes, target) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({
    data: new Uint8Array(bytes),
    verbosity: 0,
    isEvalSupported: false,
    useSystemFonts: false,
  })
  try {
    const document = await task.promise
    if (document.numPages > 300) throw new Error('PDF 超过 300 页，停止解析。')
    const pages = []
    for (let i = 1; i <= document.numPages; i++) {
      const page = await document.getPage(i)
      const { items } = await page.getTextContent()
      // Preserve PDF.js reading order (usually column-major in ACL papers).
      pages.push(items.map((item) => item.str + (item.hasEOL ? '\n' : '')).join(''))
      page.cleanup()
    }
    return { ...locate(pages, target), head: flat(clean(pages[0] || '')).slice(0, 1200) }
  } finally {
    await task.destroy()
  }
}
