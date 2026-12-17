import test from 'node:test'
import assert from 'node:assert/strict'
import { load } from 'cheerio'
import { validate, normalizeOpenAlexAuthorId } from '../src/core.js'
import { newRun } from '../src/survey.js'
import { discover, openAlexDoi, openAlexRecords } from '../src/sources.js'
import { renderReport } from '../src/report.js'
import input from '../examples/chen.json' with { type: 'json' }

const authorId = 'A123456789'
const authorUrl = 'https://openalex.org/' + authorId
const openAlexInput = {
  ...input,
  name: 'Ada Lovelace',
  english: 'Ada Lovelace',
  institution: 'Analytical Engine Institute',
  authorId: 'https://openalex.org/' + authorId + '/',
  profile: '',
  from: 1990,
  to: 2005,
  until: 2025,
  coauthor: '',
  focus: '',
  works: 2,
  modelBudget: 0,
}

const authorship = (overrides = {}) => ({
  author: { id: authorUrl, display_name: 'Ada Lovelace', is_corresponding: false },
  raw_author_name: 'Ada Lovelace',
  author_position: 'first',
  is_corresponding: false,
  institutions: [{ display_name: 'Analytical Engine Institute' }],
  raw_affiliation_strings: [],
  affiliations: [],
  ...overrides,
})
const work = (id, title, year, doi, cited, overrides = {}) => ({
  id: 'https://openalex.org/' + id,
  title,
  publication_year: year,
  doi: doi ? 'https://doi.org/' + doi : null,
  authorships: [authorship()],
  cited_by_count: cited,
  type: 'conference-paper',
  ...overrides,
})

test('OpenAlex 作者 ID 接受裸 ID 与作者链接，并放开旧年份', () => {
  for (const value of [
    authorId,
    authorId.toLowerCase(),
    authorUrl,
    authorUrl + '/',
    'https://api.openalex.org/authors/' + authorId,
  ])
    assert.equal(normalizeOpenAlexAuthorId(value), authorId)
  assert.throws(() => normalizeOpenAlexAuthorId('0000-0002-1825-0097'), /OpenAlex 作者 ID/)
  assert.throws(() => normalizeOpenAlexAuthorId('https://example.org/A123456789'), /OpenAlex 作者 ID/)

  const openAlex = validate(openAlexInput)
  assert.equal(openAlex.authorId, authorId)
  assert.equal(openAlex.profile, '')
  assert.equal(openAlex.from, 1990)
  assert.match(newRun(openAlexInput).rules[0], /OpenAlex 作者 ID/)
  // The fixed-order reading keeps the original six rules; adaptive reading states its own.
  assert.equal(newRun({ ...openAlexInput, reading: 'cited' }).rules.length, 6)
  assert.equal(newRun(openAlexInput).rules.length, 8)
  assert.match(newRun(openAlexInput).rules[3], /期望收益/)
  // ACL remains the default entry and keeps its 2020+ listing contract.
  assert.throws(() => validate({ ...input, from: 1990 }), /from 应为 2020/)
  assert.match(newRun(input).rules[0], /ACL Anthology/)
  assert.throws(() => validate({ ...openAlexInput, authorId: 'not-an-id' }), /OpenAlex 作者 ID/)
  assert.throws(() => validate({ ...openAlexInput, until: 2000 }), /请检查发表年份/)
})

test('OpenAlex 作品映射清理 DOI、保留署名并合并同题重复版本', () => {
  assert.equal(openAlexDoi({ doi: 'https://doi.org/10.1000/ABC' }), '10.1000/ABC')
  assert.equal(openAlexDoi({ doi: null }), '')
  const result = openAlexRecords([
    {
      id: 'https://openalex.org/W1',
      title: 'An Older Vision Paper',
      publication_year: 1995,
      doi: 'https://doi.org/10.1000/old',
      authorships: [authorship()],
      cited_by_count: 30,
      type: 'preprint',
    },
    {
      id: 'https://openalex.org/W2',
      title: 'An older vision paper',
      publication_year: 1996,
      doi: 'https://doi.org/10.1109/OLD.1996.1',
      authorships: [authorship({ author_position: 'middle' })],
      cited_by_count: 300,
      type: 'conference-paper',
    },
    { id: 'https://openalex.org/W3', title: '', publication_year: 2000, cited_by_count: 1 },
    { id: 'https://openalex.org/W4', title: 'Undated', publication_year: null },
  ])
  assert.equal(result.length, 1)
  assert.equal(result[0].url, 'https://openalex.org/W2')
  assert.equal(result[0].doi, '10.1109/OLD.1996.1')
  assert.equal(result[0].year, 1996)
  assert.equal(result[0].type, 'conference-paper')
  assert.deepEqual(result[0].authors, ['Ada Lovelace'])
  assert.equal('cited_by_count' in result[0], false)
})

test('OpenAlex 作者 ID 入口覆盖 2020 年前与非 ACL 作品，并逐篇排除误合并', async () => {
  const validOld = work('W1', 'An Older Vision Paper', 1995, '10.1109/OLD.1995.1', 300)
  const validRecent = work('W2', 'A Modern Vision Survey', 2003, '10.1145/SURVEY.2003.2', 500)
  const works = [
    validRecent,
    validOld,
    work('W3', 'A Mismerged Other Department Paper', 2001, '10.1000/OTHER', 900, {
      authorships: [
        authorship({
          author: { id: authorUrl, display_name: 'Ada Lovelace', is_corresponding: true },
          is_corresponding: true,
          institutions: [{ display_name: 'Another University' }],
        }),
      ],
    }),
    work('W4', 'A Registered Dataset', 2002, '10.1000/DATASET', 800, { type: 'dataset' }),
    work('W5', 'A DOI-less Essay', 1998, null, 700),
    work('W6', 'A Different Ada Lovelace', 1999, '10.1000/NAMESAKE', 600, {
      authorships: [
        authorship({
          author: { id: 'https://openalex.org/A999999999', display_name: 'Ada Lovelace' },
        }),
      ],
    }),
  ]
  const run = newRun(openAlexInput)
  let requested
  const io = {
    text: async () => {
      throw Error('OpenAlex 入口不应读取 ACL 作者页')
    },
    json: async (url) => {
      requested = new URL(url)
      return { meta: { count: 250 }, results: works }
    },
  }
  await discover(run, io)
  assert.equal(requested.origin + requested.pathname, 'https://api.openalex.org/works')
  assert.equal(requested.searchParams.get('filter'), 'author.id:A123456789,publication_year:1990-2005')
  assert.equal(requested.searchParams.get('sort'), 'cited_by_count:desc')
  assert.equal(requested.searchParams.get('per-page'), '200')
  assert.match(requested.searchParams.get('select'), /authorships/)
  assert.deepEqual(
    run.works.map((w) => w.title),
    ['A Modern Vision Survey', 'An Older Vision Paper'],
  )
  assert.deepEqual(
    run.works.map((w) => w.year),
    [2003, 1995],
  )
  assert.equal(run.works[1].doi, '10.1109/OLD.1995.1')
  assert.equal(run.works[1].count, 300)
  assert.equal(run.works[1].role, '第一作者')
  assert.match(run.works[1].identity, /OpenAlex 作者 ID A123456789/)
  assert.equal(run.works[1].identityUrl, 'https://openalex.org/W1')
  assert.equal(
    run.pool.find((w) => w.title === 'A Mismerged Other Department Paper').reason,
    '署名、作者 ID 或机构无法唯一确认',
  )
  assert.match(run.pool.find((w) => w.title === 'A Registered Dataset').reason, /作品类型不纳入研究论文/)
  assert.match(run.pool.find((w) => w.title === 'A DOI-less Essay').reason, /缺少 DOI/)
  assert.equal(
    run.pool.find((w) => w.title === 'A Different Ada Lovelace').reason,
    '署名、作者 ID 或机构无法唯一确认',
  )
  assert.ok(run.issues.some((issue) => /共 250 条作品.*前 6 条/.test(issue)))
  assert.ok(run.events.some((event) => event.action === '排除非论文类型'))

  const $ = load(renderReport({ ...run, stats: {}, evidence: [], createdAt: new Date().toISOString() }))
  assert.equal($('#scope a[href="https://openalex.org/A123456789"]').length, 1)
  assert.match($('#scope').text(), /只用于发现作品.*逐篇核对作者 ID、英文署名与机构/)
  assert.doesNotMatch($('#scope').text(), /ACL 作者页/)
})

test('OpenAlex 入口无可确认作品时给出入口与机构线索错误', async () => {
  const run = newRun({ ...openAlexInput, works: 2 })
  await assert.rejects(
    discover(run, {
      json: async () => ({
        meta: { count: 1 },
        results: [
          work('W1', 'A Mismerged Other Department Paper', 2001, '10.1000/OTHER', 900, {
            authorships: [authorship({ institutions: [{ display_name: 'Another University' }] })],
          }),
        ],
      }),
    }),
    /OpenAlex 作者 ID、英文署名、机构英文名/,
  )
})
