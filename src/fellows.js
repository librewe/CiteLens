import { load } from 'cheerio'
import { norm, orgMatches } from './core.js'

export const directory = 'https://www.aclweb.org/aclwiki/ACL_Fellows'
export function parseFellows(html) {
  const $ = load(html),
    entries = []
  let year
  for (const node of $('.mw-parser-output').children().toArray()) {
    const el = $(node),
      value = el.text().trim()
    if (node.name === 'h2') {
      year = Number(value.match(/\b20\d{2}\b/)?.[0])
      continue
    }
    if (!year) continue
    let name,
      org = ''
    if (node.name === 'ul' && el.find('li > ul').length) {
      const item = el.children('li').first()
      name = item.clone().children('ul').remove().end().text().trim()
      org = item.find('li').first().text().trim()
    } else if (node.name === 'p' && el.next().is('ul') && /^For\b/i.test(el.next().text().trim())) {
      const parts = value.match(/^([^()]+?)(?:\s*\((.+)\))?$/)
      if (parts) {
        name = parts[1].trim()
        org = parts[2]?.trim() || ''
      }
    }
    if (!name || name.length > 65 || name.includes('\n')) continue
    entries.push({
      name,
      org,
      year,
      source: directory,
      honor: 'ACL Fellow',
      detail: 'ACL Fellow · ' + year + (org ? ' · ' + org : ''),
    })
  }
  return entries
}
export async function loadFellows(getText) {
  try {
    const entries = parseFellows(await getText(directory))
    return { entries, errors: entries.length ? [] : ['ACL Fellow 名录未解析到记录'] }
  } catch (e) {
    return { entries: [], errors: ['ACL Fellow 名录请求未成功 · ' + e.message] }
  }
}
export function matchFellows(authors, entries) {
  const result = []
  for (const person of entries) {
    const matches = authors.filter((a) => norm(a.name) === norm(person.name))
    if (!matches.length) continue
    const affiliation =
      matches.length === 1 && matches[0].affiliations?.find((name) => orgMatches(name, person.org))
    result.push({
      ...person,
      confidence: affiliation ? 'verified' : 'possible',
      authorPosition: matches[0].authorPosition || 'unknown',
      corresponding: Boolean(matches[0].isCorresponding),
      basis: affiliation
        ? 'ACL 名录全名与 OpenAlex 同一署名的机构吻合 · ' + affiliation
        : '仅有全名匹配，缺少一致的作者级机构证据。',
    })
  }
  return result
}
export async function verifyFellows(authors, entries) {
  return matchFellows(authors, entries)
}
