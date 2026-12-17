import test from 'node:test'
import assert from 'node:assert/strict'
import {
  classify,
  emptyTally,
  record,
  expected,
  plan,
  merge,
  nextStep,
  describe,
  yieldSummary,
  stopBelow,
  strata,
} from '../src/strategy.js'

const paper = (title, citationCount, extra = {}) => {
  const p = { title, citationCount, people: [], overlap: [], contexts: [], intents: [], ...extra }
  p.triage = classify(p, ['WebSRC'])
  return p
}

test('候选分诊只用引文索引的语境与意图，五层互斥', () => {
  const use = classify(
    { title: 'A reader', contexts: ['We fine-tune on WebSRC (Chen et al., 2021).'], intents: [] },
    ['WebSRC'],
  )
  assert.equal(use.stratum, 'use')
  assert.ok(use.signals.some((s) => /使用类表述/.test(s)))
  assert.ok(use.signals.some((s) => /点名 WebSRC/.test(s)))
  assert.equal(classify({ title: 'X', intents: ['methodology'] }).stratum, 'use')
  assert.equal(classify({ title: 'X', isInfluential: true }).stratum, 'use')
  assert.equal(classify({ title: 'X', intents: ['result'] }).stratum, 'result')
  assert.equal(
    classify({ title: 'X', contexts: ['Prior work studies web pages (Chen et al., 2021).'] }).stratum,
    'background',
  )
  assert.equal(classify({ title: 'X' }).stratum, 'blind')
  // A survey stays a survey even when its context reads like usage.
  assert.equal(
    classify({ title: 'A Survey of Web Agents', contexts: ['We use WebSRC.'], isInfluential: true })
      .stratum,
    'survey',
  )
  // "We" in a sentence that merely lists prior work is not a usage cue.
  assert.equal(
    classify({ title: 'X', contexts: ['Several datasets exist, such as WebSRC (Chen et al., 2021).'] })
      .stratum,
    'background',
  )
  // Richer index evidence orders papers inside a stratum.
  assert.ok(
    classify({ title: 'X', isInfluential: true, intents: ['methodology'] }).richness >
      classify({ title: 'X', intents: ['methodology'] }).richness,
  )
})

test('期望收益随判读结果更新，未知只耗预算不改变估计，前作经验折半带入', () => {
  const tally = emptyTally()
  const prior = expected('use', tally)
  assert.ok(prior > expected('result', tally))
  assert.ok(expected('result', tally) > expected('blind', tally))
  assert.ok(expected('blind', tally) > expected('background', tally))
  record(tally, 'use', '过滤')
  record(tally, 'use', '过滤')
  assert.ok(expected('use', tally) < prior)
  const afterMisses = expected('use', tally)
  record(tally, 'use', '未知')
  assert.equal(expected('use', tally), afterMisses)
  assert.equal(tally.use.void, 1)
  record(tally, 'use', '支持')
  assert.ok(expected('use', tally) > afterMisses)
  // Carried experience moves the estimate by half as much as the same reads here.
  const carry = merge(emptyTally(), { ...emptyTally(), background: { hit: 2, miss: 0, void: 0 } })
  const fresh = emptyTally(),
    here = { ...emptyTally(), background: { hit: 2, miss: 0, void: 0 } }
  const base = expected('background', fresh)
  assert.ok(expected('background', fresh, carry) > base)
  assert.ok(expected('background', here) > expected('background', fresh, carry))
  // Several pending picks from one stratum are discounted within a round.
  assert.ok(expected('use', fresh, emptyTally(), 2) < expected('use', fresh))
  assert.match(describe(tally, emptyTally()), /实质使用线索 0\.\d\d（已读 4，命中 1）/)
})

test('首批阅读分为声望席位与收益席位，署名重合的候选留到最后', () => {
  const pool = [
    paper('Famous survey of everything', 900),
    paper('Big model paper', 500, { contexts: ['Datasets include WebSRC (Chen et al., 2021).'] }),
    paper('Small user A', 3, { contexts: ['We evaluate on WebSRC (Chen et al., 2021).'] }),
    paper('Small user B', 1, { intents: ['methodology'], isInfluential: true }),
    paper('Result table', 40, { intents: ['result'] }),
    paper('Own follow-up', 60, {
      overlap: ['Lu Chen'],
      contexts: ['We extend WebSRC (Chen et al., 2021).'],
    }),
    paper('Fellow paper', 20, { people: [{ name: 'Dan Roth' }] }),
  ]
  const { picks, halted } = plan(pool, { tally: emptyTally(), carry: emptyTally(), count: 5, seats: 2 })
  assert.equal(halted, '')
  assert.deepEqual(
    picks.map((p) => [p.paper.title, p.channel]),
    [
      ['Fellow paper', 'prestige'],
      ['Famous survey of everything', 'prestige'],
      ['Small user B', 'yield'],
      ['Small user A', 'yield'],
      ['Result table', 'yield'],
    ],
  )
  assert.match(picks[0].why, /声望席位：署名命中学术名录线索/)
  assert.match(picks[1].why, /被引最高（900 次）/)
  assert.match(picks[2].why, /收益席位：实质使用线索层预期收益 0\.50/)
  assert.ok(!picks.some((p) => p.paper.title === 'Own follow-up'))
  // The fixed order would have read the two most-cited background papers instead.
  const byCitations = [...pool].sort((a, b) => b.citationCount - a.citationCount).slice(0, 5)
  assert.ok(byCitations.some((p) => p.title === 'Big model paper'))
  assert.ok(!byCitations.some((p) => p.title === 'Small user B'))
  // Already read papers are never planned twice; same-name papers come last.
  for (const p of picks) p.paper.read = true
  const second = plan(pool, { tally: emptyTally(), carry: emptyTally(), count: 4, floor: 0 })
  assert.deepEqual(
    second.picks.map((p) => p.paper.title),
    ['Big model paper', 'Own follow-up'],
  )
  assert.match(second.picks[1].why, /署名重合/)
  assert.equal(second.halted, '候选已读完')
})

test('补查按中间结果决定：收益低于阈值即停，并说明依据', () => {
  const tally = emptyTally()
  for (let n = 0; n < 12; n++) record(tally, 'background', '过滤')
  assert.ok(expected('background', tally) < stopBelow)
  const pool = [paper('Only background left', 5, { contexts: ['See also (Chen et al., 2021).'] })]
  const halted = plan(pool, { tally, carry: emptyTally(), count: 2 })
  assert.equal(halted.picks.length, 0)
  assert.match(halted.halted, /剩余各层的预期收益均低于 0\.2（最高为仅背景线索 0\.0\d）/)

  const base = {
    goal: 3,
    extraLeft: 4,
    budgetLeft: 5,
    remaining: 9,
    tally: emptyTally(),
    carry: emptyTally(),
  }
  assert.deepEqual(nextStep({ ...base, supports: 3 }).go, false)
  assert.match(nextStep({ ...base, supports: 3 }).reason, /达到每篇 3 条的目标/)
  assert.match(nextStep({ ...base, supports: 0, remaining: 0 }).reason, /候选已全部读完/)
  assert.match(nextStep({ ...base, supports: 0, extraLeft: 0 }).reason, /补查名额已用完/)
  assert.match(nextStep({ ...base, supports: 0, budgetLeft: 0 }).reason, /模型调用份额已用完/)
  const go = nextStep({ ...base, supports: 1 })
  assert.equal(go.go, true)
  assert.match(go.reason, /正向证据 1 条.*最高预期收益 0\.50/)
  // Only strata that still hold unread candidates count towards continuing.
  const stop = nextStep({ ...base, supports: 1, tally, open: ['background'] })
  assert.equal(stop.go, false)
  assert.match(stop.reason, /低于 0\.2/)
})

test('收益汇总按通道、分层与轮次统计已读与命中', () => {
  const run = {
    evidence: [
      { status: '支持', channel: 'yield', stratum: 'use', round: 1 },
      { status: '过滤', channel: 'yield', stratum: 'use', round: 2 },
      { status: '过滤', channel: 'prestige', stratum: 'survey', round: 1 },
      { status: '未知', channel: 'prestige', stratum: 'blind', round: 1 },
      { status: '支持' },
    ],
  }
  const summary = yieldSummary(run)
  assert.equal(summary.tracked, 4)
  assert.deepEqual(summary.channels.yield, { read: 2, hit: 1, miss: 1, void: 0 })
  assert.deepEqual(summary.channels.prestige, { read: 2, hit: 0, miss: 1, void: 1 })
  assert.deepEqual(summary.layers.use, { read: 2, hit: 1, miss: 1, void: 0 })
  assert.deepEqual(summary.rounds[2], { read: 1, hit: 0, miss: 1, void: 0 })
  assert.equal(Object.keys(summary.layers).length, strata.length)
})
