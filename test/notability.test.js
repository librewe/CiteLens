import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { assessNotableCitation, notableSummary, positiveImpactTags } from '../src/notability.js'
import { matchFellows } from '../src/fellows.js'

const scholar = (overrides = {}) => ({
  name: 'Fellow One',
  confidence: 'verified',
  honor: 'ACL Fellow',
  year: 2025,
  source: 'https://example.org/fellows',
  detail: 'ACL Fellow · 2025',
  authorPosition: 'first',
  corresponding: false,
  ...overrides,
})
const evidence = (overrides = {}) => ({
  id: 'E01',
  year: 2022,
  status: '支持',
  tags: ['方法采用', '正面评价'],
  people: [scholar()],
  ...overrides,
})

test('知名学者正向引用是论文层面判定，只接受支持状态和已核实名录学者', () => {
  const result = assessNotableCitation(evidence())
  assert.deepEqual(result.positiveTags, ['方法采用', '正面评价'])
  assert.equal(result.scope, 'paper')
  assert.equal(result.paperLevel, true)
  assert.equal(result.individualEndorsement, false)
  assert.equal(result.level, 'lead')
  assert.equal(result.scholars[0].name, 'Fellow One')
  assert.equal(result.scholars[0].honor, 'ACL Fellow')
  assert.deepEqual(positiveImpactTags, ['方法采用', '工作扩展', '数据复用', '正面评价'])
  assert.equal(assessNotableCitation(evidence({ status: '过滤', tags: ['背景提及'] })), null)
  assert.equal(assessNotableCitation(evidence({ status: '未知', tags: ['用途未知'] })), null)
  assert.equal(assessNotableCitation(evidence({ tags: ['背景提及'] })), null)
  assert.equal(assessNotableCitation(evidence({ people: [scholar({ confidence: 'possible' })] })), null)
  assert.equal(assessNotableCitation(evidence({ people: [] })), null)
})

test('第一、通讯、末位作者升级为 lead，其余只作共同署名线索', () => {
  assert.equal(
    assessNotableCitation(evidence({ people: [scholar({ authorPosition: 'first' })] })).level,
    'lead',
  )
  assert.equal(
    assessNotableCitation(
      evidence({ people: [scholar({ authorPosition: 'middle', corresponding: true })] }),
    ).level,
    'lead',
  )
  assert.equal(
    assessNotableCitation(evidence({ people: [scholar({ authorPosition: 'last' })] })).level,
    'lead',
  )
  assert.equal(
    assessNotableCitation(evidence({ people: [scholar({ authorPosition: 'middle' })] })).level,
    'coauthor',
  )
  assert.equal(
    assessNotableCitation(evidence({ people: [scholar({ authorPosition: 'unknown' })] })).level,
    'unpositioned',
  )
})

test('身份核验把名录荣誉与作者位置带到证据层，汇总只计支持证据', () => {
  const [person] = matchFellows(
    [
      {
        name: 'Fellow One',
        affiliations: ['Example University'],
        authorPosition: 'last',
        isCorresponding: false,
      },
    ],
    [
      {
        name: 'Fellow One',
        org: 'Example University',
        year: 2024,
        honor: 'ACL Fellow',
        source: 'fixture',
        detail: 'ACL Fellow · 2024',
      },
    ],
  )
  assert.equal(person.confidence, 'verified')
  assert.equal(person.honor, 'ACL Fellow')
  assert.equal(person.authorPosition, 'last')
  assert.equal(person.corresponding, false)
  const positive = evidence({ id: 'E17', people: [person], tags: ['数据复用'], status: '支持' })
  const filtered = evidence({
    id: 'E18',
    year: 2024,
    people: [person],
    tags: ['背景提及'],
    status: '过滤',
  })
  const summary = notableSummary([
    positive,
    evidence({ id: 'E19', people: [], tags: ['数据复用'], status: '支持' }),
    filtered,
  ])
  assert.equal(summary.count, 1)
  assert.equal(summary.leadCount, 1)
  assert.deepEqual(summary.evidenceIds, ['E17'])
  assert.deepEqual(summary.scholars, ['Fellow One'])
  assert.deepEqual(summary.tags, { 数据复用: 1 })
})

test('当前六篇归档真实命中两项论文层面的知名学者正向引用', async () => {
  const run = JSON.parse(await readFile('runs/20261215132642-8960c28e/run.json', 'utf8'))
  const hits = run.evidence.filter((item) => assessNotableCitation(item))
  assert.deepEqual(
    hits.map((item) => item.id),
    ['E17', 'E27'],
  )
  assert.deepEqual(
    hits.map((item) => item.people.filter((p) => p.confidence === 'verified')[0].name),
    ['Mohit Bansal', 'Jianfeng Gao'],
  )
  assert.deepEqual(notableSummary(run.evidence).evidenceIds, ['E17', 'E27'])
})
