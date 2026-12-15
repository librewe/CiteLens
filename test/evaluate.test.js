import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  statusFromTags,
  evaluatePredictions,
  auditTrace,
  buildEvaluation,
  renderMarkdown,
} from '../src/evaluate.js'

const near = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 0.002, `${actual} != ${expected}`)
const result = await buildEvaluation()
const experiment = (id) => result.experiments.find((item) => item.id === id)
const ablation = (id) => result.ablations.find((item) => item.id === id)

test('标签互斥规则与选择性评测口径', () => {
  assert.equal(statusFromTags(['方法采用', '正面评价']), '支持')
  assert.equal(statusFromTags(['背景提及', '局限讨论']), '过滤')
  assert.equal(statusFromTags(['数据复用', '背景提及']), null)
  assert.equal(statusFromTags(['用途未知']), null)
  const cases = [
    { id: 'a', gold: { status: '支持', tags: ['数据复用'] } },
    { id: 'b', gold: { status: '过滤', tags: ['背景提及'] } },
  ]
  const allRight = evaluatePredictions(cases, {
    a: { status: '支持', tags: ['数据复用'] },
    b: { status: '过滤', tags: ['背景提及'] },
  })
  assert.deepEqual(
    [allRight.coverage, allRight.endToEndAccuracy, allRight.selectiveAccuracy, allRight.macroF1],
    [1, 1, 1, 1],
  )
  const abstain = evaluatePredictions(cases, {
    a: { status: '支持', tags: ['数据复用'] },
    b: { status: '未知', tags: ['用途未知'] },
  })
  assert.deepEqual(
    [abstain.decided, abstain.coverage, abstain.correct, abstain.endToEndAccuracy],
    [1, 0.5, 1, 0.5],
  )
  assert.equal(abstain.selectiveAccuracy, 1)
  assert.equal(abstain.macroF1, 0.5)
  const falseSupport = evaluatePredictions(cases, {
    a: { status: '未知', tags: [] },
    b: { status: '支持', tags: ['数据复用'] },
  })
  assert.equal(falseSupport.falseSupports, 1)
  assert.equal(falseSupport.perClass.支持.precision, 0)
  assert.equal(falseSupport.correct, 0)
})

test('证据回查检查区分已判定与弃权，并检查指纹和标签互斥', () => {
  const sha = 'a'.repeat(64)
  const evidence = {
    id: 'E01',
    status: '支持',
    tags: ['数据复用'],
    quote: 'We use the target dataset [3] for evaluation.',
    context: 'We use the target dataset [3] for evaluation. Results follow.',
    marker: '[3]',
    page: 2,
    section: 'Experiments',
    pdf: 'https://arxiv.org/pdf/1234.56789',
    version: 'arXiv',
    sha256: sha,
    attempts: [{ pdf: 'https://arxiv.org/pdf/1234.56789', sha256: sha }],
  }
  const good = auditTrace([evidence, { id: 'E02', status: '未知', tags: ['用途未知'] }])
  assert.equal(good.decided, 1)
  assert.equal(good.rate, 1)
  assert.deepEqual(good.failures, [])
  const bad = auditTrace([{ ...evidence, quote: 'Not in the supplied context.' }])
  assert.equal(bad.complete, 0)
  assert.equal(bad.checks.quoteInContext, 0)
  assert.deepEqual(bad.failures, ['E01'])
})

test('四轮真实运行的可复现指标、成本与回查率', () => {
  const r1 = experiment('r1'),
    r2 = experiment('r2'),
    r3 = experiment('r3'),
    r4 = experiment('r4')
  near(r1.metrics.coverage, 0.375)
  near(r1.metrics.endToEndAccuracy, 0.375)
  assert.equal(r1.metrics.selectiveAccuracy, 1)
  near(r1.metrics.macroF1, 0.4286)
  near(r2.metrics.coverage, 1)
  near(r2.metrics.endToEndAccuracy, 0.875)
  near(r2.metrics.perClass.过滤.precision, 0.8)
  assert.equal(r2.metrics.falseFilters, 1)
  near(r3.metrics.coverage, 0.75)
  near(r3.metrics.endToEndAccuracy, 0.75)
  assert.equal(r3.metrics.selectiveAccuracy, 1)
  assert.equal(r3.metrics.falseFilters, 0)
  assert.deepEqual(r3.retrievalFailures, ['E05'])
  near(r4.metrics.coverage, 0.75)
  near(r4.metrics.endToEndAccuracy, 0.75)
  assert.equal(r4.metrics.selectiveAccuracy, 1)
  near(r4.metrics.macroF1, 0.8333)
  assert.equal(r4.metrics.falseFilters, 0)
  assert.deepEqual(r4.retrievalFailures, [])
  for (const item of [r1, r2, r3, r4]) assert.equal(item.trace.rate, 1)
  assert.equal(r1.trace.decided, 3)
  assert.equal(r2.trace.decided, 8)
  assert.equal(r3.trace.decided, 6)
  assert.equal(r4.trace.decided, 6)
  assert.deepEqual(
    [r1.usage.tokens.total, r2.usage.tokens.total, r3.usage.tokens.total, r4.usage.tokens.total],
    [6660, 7849, 11674, 12401],
  )
  assert.equal(result.sample.cases, 8)
  assert.equal(result.sample.support, 4)
  assert.equal(result.sample.filter, 4)
  assert.equal(result.sample.highConfidence, 7)
  assert.deepEqual(result.sample.excludedFromCommon, ['E05'])
  assert.equal(result.cases.find((item) => item.id === 'E08').confidence, 'medium')
})

test('离线消融：扩读修正漏判，结果表守卫以覆盖换过滤精度', () => {
  const expansionR2 = ablation('r2-expansion-off')
  near(expansionR2.metrics.endToEndAccuracy, 0.75)
  near(expansionR2.metrics.coverage, 0.875)
  assert.deepEqual(
    expansionR2.differences.map((entry) => entry.id),
    ['E04'],
  )
  const expansionR3 = ablation('r3-expansion-off')
  near(expansionR3.metrics.endToEndAccuracy, 0.5)
  near(expansionR3.metrics.coverage, 0.5)
  assert.deepEqual(
    expansionR3.differences.map((entry) => entry.id),
    ['E01', 'E04'],
  )
  const guard = ablation('r3-guard-off')
  near(guard.metrics.perClass.过滤.precision, 0.75)
  near(guard.metrics.endToEndAccuracy, 0.75)
  near(guard.metrics.coverage, 0.875)
  assert.deepEqual(
    guard.differences.map((entry) => [entry.id, entry.off.status, entry.full.status]),
    [['E08', '过滤', '未知']],
  )
  const expansionR4 = ablation('r4-expansion-off')
  near(expansionR4.metrics.endToEndAccuracy, 0.625)
  near(expansionR4.metrics.coverage, 0.625)
  assert.deepEqual(
    expansionR4.differences.map((entry) => entry.id),
    ['E04'],
  )
  const guardR4 = ablation('r4-guard-off')
  near(guardR4.metrics.perClass.过滤.precision, 0.8)
  near(guardR4.metrics.endToEndAccuracy, 0.75)
  near(guardR4.metrics.coverage, 0.875)
  assert.deepEqual(
    guardR4.differences.map((entry) => [entry.id, entry.off.status, entry.full.status]),
    [['E08', '过滤', '未知']],
  )
  near(experiment('r2').highConfidence.endToEndAccuracy, 1)
  near(experiment('r3').commonRetrievable.endToEndAccuracy, 6 / 7)
})

test('同配置重试：E05 恢复、E01 弃权，整体准确率不变但逐条错误互换', () => {
  const retry = result.repeatability,
    r4 = experiment('r4')
  assert.equal(retry.baseline, 'r3')
  assert.equal(retry.retry, 'r4')
  assert.deepEqual(
    retry.changed.map((entry) => [entry.id, entry.gold, entry.off.status, entry.full.status]),
    [
      ['E01', '支持', '支持', '未知'],
      ['E05', '过滤', '未知', '过滤'],
    ],
  )
  assert.equal(retry.deltas.coverage, 0)
  assert.equal(retry.deltas.endToEndAccuracy, 0)
  assert.equal(retry.deltas.selectiveAccuracy, 0)
  assert.ok(retry.deltas.macroF1 < 0)
  near(experiment('r3').commonRetrievable.endToEndAccuracy, 6 / 7)
  near(r4.commonRetrievable.endToEndAccuracy, 5 / 7)
  near(r4.highConfidence.endToEndAccuracy, 6 / 7)
})

test('两轮六篇运行按题名对齐 WebSRC 子集，并报告整轮覆盖改善', () => {
  const r5 = experiment('r5'),
    r6 = experiment('r6')
  assert.equal(result.experiments.length, 6)
  assert.equal(r5.fullRun.works, 6)
  assert.equal(r5.fullRun.evidence, 48)
  assert.deepEqual(r5.fullRun.counts, { supported: 3, filtered: 20, unknown: 25 })
  assert.equal(r5.fullRun.networkTimeoutEvidence.length, 23)
  assert.equal(r6.fullRun.networkTimeoutEvidence.length, 0)
  assert.deepEqual(r6.fullRun.counts, { supported: 5, filtered: 36, unknown: 7 })
  near(r5.metrics.endToEndAccuracy, 0.75)
  near(r5.metrics.macroF1, 0.8334)
  assert.equal(r5.trace.decided, 6)
  near(r6.metrics.endToEndAccuracy, 0.875)
  near(r6.metrics.selectiveAccuracy, 1)
  near(r6.metrics.macroF1, 0.9286)
  assert.equal(r6.trace.decided, 7)
  assert.equal(r6.trace.complete, 7)
  assert.equal(r5.predictions.E01.status, '未知')
  assert.equal(r6.predictions.E01.status, '支持')
  assert.equal(r6.predictions.E08.status, '未知')
  assert.equal(r5.usage.tokens.total, 28918)
  assert.equal(r6.usage.tokens.total, 49678)
  assert.equal(r6.fullRun.perWork.length, 6)
  assert.equal(
    r6.fullRun.perWork.reduce((n, work) => n + work.evidence, 0),
    48,
  )
  near(r6.highConfidence.endToEndAccuracy, 1)
  near(r6.commonRetrievable.endToEndAccuracy, 6 / 7)
})

test('已提交的自动结果和 Markdown 与当前数据完全一致', async () => {
  const saved = JSON.parse(await readFile('evals/results.json', 'utf8'))
  const markdown = (await readFile('evals/RESULTS.md', 'utf8')).replace(/\r\n/g, '\n')
  assert.deepEqual(result, saved)
  assert.equal(renderMarkdown(result), markdown)
  assert.match(markdown, /E08：过滤→未知（金标支持）/)
  assert.doesNotMatch(markdown, /undefined|NaN/)
})
