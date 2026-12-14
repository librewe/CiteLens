import test from 'node:test'
import assert from 'node:assert/strict'
import { plainTitle, titleKey, titlesAgree, orgMatches } from '../src/core.js'
import { affiliation, identityDois, dedup } from '../src/sources.js'
import { matchFellows } from '../src/fellows.js'

test('TeX 题名可读显示，并容忍元数据中的排版差异或重复虚词', () => {
  const indexed =
    '\\textrm{DuReader}_{\\textrm{vis}}: A Chinese Dataset for Open-domain Document Visual Question Answering'
  const metadata = 'DuReadervis: A : A Chinese Dataset for Open-domain Document Visual Question Answering'
  assert.equal(
    plainTitle(indexed),
    'DuReader vis: A Chinese Dataset for Open-domain Document Visual Question Answering',
  )
  assert.equal(titleKey(indexed), titleKey(plainTitle(indexed)))
  assert.equal(titlesAgree(indexed, metadata), true)
  assert.equal(titlesAgree('A Very Short Title', 'A Very Short Tittle'), true)
  assert.equal(titlesAgree('A Very Short Title', 'A Very Short'), false)
  assert.equal(
    titlesAgree(
      'A Dataset for Web-based Structural Reading Comprehension',
      'A Benchmark for Web-based Structural Reading Comprehension',
    ),
    false,
  )
})

test('机构按完整词序列核对，短机构名和法定后缀写法不再被误排除', () => {
  for (const [affiliation, organisation] of [
    ['Baidu (China)', 'Baidu'],
    ['Baidu Inc', 'Baidu'],
    ['Langboat', 'Langboat Ltd.'],
    ['The University of North Carolina at Chapel Hill', 'University of North Carolina at Chapel Hill'],
    ['Huawei Noah’s Ark Lab', 'Huawei'],
  ])
    assert.equal(orgMatches(affiliation, organisation), true, affiliation)
  assert.equal(orgMatches('Brandenburg University of Technology', 'RAND'), false)
  assert.equal(orgMatches('University of Somewhere', 'Some'), false)
  assert.equal(orgMatches('Baidu Research', 'Baidu China'), false)
})

test('真实 E05 记录形态：题名规范化后恢复作者机构并交叉核实 ACL Fellow', async () => {
  const e = {
    doi: '10.18653/v1/2022.findings-acl.105',
    title:
      '\\textrm{DuReader}_{\\textrm{vis}}: A Chinese Dataset for Open-domain Document Visual Question Answering',
    authors: [{ name: 'Haifeng Wang', affiliations: [] }],
    institutions: [],
  }
  const data = {
    title: 'DuReadervis: A : A Chinese Dataset for Open-domain Document Visual Question Answering',
    authorships: [
      {
        author: { display_name: 'Haifeng Wang', id: 'https://openalex.org/A5100386405' },
        raw_author_name: 'Haifeng Wang',
        institutions: [{ display_name: 'Baidu (China)' }],
        raw_affiliation_strings: ['Baidu Inc'],
      },
    ],
  }
  const calls = []
  assert.equal(await affiliation(e, { json: async (url) => (calls.push(url), data) }, {}), true)
  assert.equal(calls.length, 1)
  assert.match(calls[0], /findings-acl\.105$/)
  assert.deepEqual(e.authors[0].affiliations, ['Baidu (China)', 'Baidu Inc'])
  assert.deepEqual(e.institutions, ['Baidu (China)'])
  const matched = matchFellows(e.authors, [
    {
      name: 'Haifeng Wang',
      org: 'Baidu',
      year: 2016,
      source: 'fixture',
      detail: 'ACL Fellow · 2016 · Baidu',
    },
  ])
  assert.equal(matched[0].confidence, 'verified')
  assert.match(matched[0].basis, /Baidu \(China\)/)
})

test('首选 DOI 题名不符或缺失时，改查同一记录的 ACL 与 arXiv DOI', async () => {
  const e = {
    doi: '10.48550/arXiv.2403.16516',
    title: 'Visually Guided Generative Text-Layout Pre-training for Document Intelligence',
    authors: [{ name: 'Qun Liu', affiliations: [] }],
    institutions: [],
  }
  const calls = []
  const io = {
    json: async (url) => {
      calls.push(url)
      if (url.includes('arXiv.')) throw Error('HTTP 404')
      return {
        title: e.title,
        authorships: [
          {
            author: { display_name: 'Qun Liu', id: 'https://openalex.org/A123' },
            raw_author_name: 'Qun Liu',
            institutions: [{ display_name: 'Noah’s Ark Lab' }],
            raw_affiliation_strings: ['Huawei Noah’s Ark Lab'],
          },
        ],
      }
    },
  }
  assert.equal(await affiliation(e, io, { ArXiv: '2403.16516v2', ACL: '2024.naacl-long.264' }), true)
  assert.equal(calls.length, 2)
  assert.match(calls[1], /10\.18653\/v1\/2024\.naacl-long\.264$/)
  assert.match(e.identityUrl, /2024\.naacl-long\.264$/)
  assert.deepEqual(e.institutions, ['Noah’s Ark Lab'])
})

test('缺少可匹配题名时不注入机构；标识候选去重且去除版本后缀', async () => {
  const e = {
    doi: '10.18653/v1/2022.findings-acl.105',
    title: 'A sufficiently long bibliography title',
    authors: [{ name: 'Somebody', affiliations: [] }],
    institutions: [],
  }
  await assert.rejects(
    affiliation(
      e,
      {
        json: async () => ({
          title: 'A completely different title about another field',
          authorships: [],
        }),
      },
      { DOI: 'https://doi.org/10.18653/v1/2022.findings-acl.105' },
    ),
    /题名与 DOI 元数据不一致/,
  )
  assert.deepEqual(e.institutions, [])
  assert.deepEqual(
    identityDois(
      { doi: '10.48550/arXiv.2302.14045' },
      { DOI: 'https://doi.org/10.48550/arXiv.2302.14045', ArXiv: '2302.14045v3' },
    ),
    ['10.48550/arXiv.2302.14045'],
  )
})

test('题名去重能跨 ACL、arXiv 与 DOI 标识传递合并', () => {
  const result = dedup(
    [
      { paperId: 'p1', title: 'Version one', externalIds: { ArXiv: '2401.00001' } },
      {
        paperId: 'p2',
        title: '\\textrm{Version} two',
        externalIds: { ArXiv: '2401.00001', ACL: '2024.acl-long.1' },
      },
      { paperId: 'p3', title: 'Version two', externalIds: { ACL: '2024.acl-long.1' } },
    ],
    'both',
  )
  assert.equal(result.length, 1)
  assert.deepEqual(result[0].ids.toSorted(), ['p1', 'p2', 'p3'])
  assert.equal(result[0].versions.length, 2)
})
