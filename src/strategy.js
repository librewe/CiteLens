// Evidence-yield adaptive reading.
//
// A citation survey has a reading budget. Reading the most-cited citing papers
// first finds famous citers, but those papers (surveys, large-model papers)
// mostly mention the target in one related-work sentence. Substantive use sits
// elsewhere. This module treats "which citing paper to read next" as a
// sequential decision: candidates are grouped into strata by what the citation
// index already says about how they cite the target, each stratum keeps a
// Beta posterior of "a read here yields supporting evidence", and every read
// updates it. All functions are pure so the policy can be replayed offline.
import { norm } from './core.js'

// Priors are weak (about three pseudo-reads each) and follow the replay of the
// archived six-work run (docs/AGENT.md): 4 of 9 reads with a usage cue around
// the citation marker were supporting, 0 of 25 background-only reads were.
export const strata = [
  { key: 'use', label: '实质使用线索', prior: [1.5, 1.5] },
  { key: 'result', label: '结果对比线索', prior: [1, 1.5] },
  { key: 'blind', label: '索引无语境', prior: [1, 2] },
  { key: 'survey', label: '综述类论文', prior: [0.5, 2] },
  { key: 'background', label: '仅背景线索', prior: [0.5, 2.5] },
]
const byKey = new Map(strata.map((s) => [s.key, s]))
export const stratumLabel = (key) => byKey.get(key)?.label ?? '未分层'

// A stratum is skipped once its expected yield falls below this value.
export const stopBelow = 0.2
// Experience from earlier representative works counts at this weight.
export const carryWeight = 0.5
// Picking several papers from one stratum in the same round has diminishing
// expected return; each pending pick counts as this much of a miss.
const pendingMiss = 0.35

const surveyTitle =
  /\b(?:survey|review|overview|taxonomy|roadmap|tutorial|primer|a decade of|state of the art in)\b|综述/i
const useCue =
  /\b(?:we|our|this (?:work|paper|study))\b[^.;]{0,90}\b(?:use[sd]?|using|adopt(?:s|ed|ing)?|follow(?:s|ed|ing)?|buil[dt]s? (?:up)?on|based on|extend(?:s|ed|ing)?|employ(?:s|ed|ing)?|leverag(?:e|es|ed|ing)|fine-?tun(?:e|es|ed|ing)|train(?:s|ed|ing)? on|evaluat(?:e|es|ed|ing|ion) on|experiments? on|benchmark(?:s|ed)? on|implement(?:s|ed|ing)?|adapt(?:s|ed|ing)?|inspired by|borrow(?:s|ed)?|initiali[sz]ed? (?:from|with)|incorporat(?:e|es|ed|ing))\b|\b(?:is|are|was|were)\s+(?:built|based|trained|evaluated|fine-?tuned|tested|conducted)\s+(?:up)?on\b|\bfollowing\b[^.;]{0,40}\(/i
const praiseCue =
  /\b(?:pioneer(?:s|ed|ing)?|seminal|influential|promising|elegant|effective(?:ly)?|strong baseline|widely[- ]used|well[- ]known|popular|remarkabl[ey]|impressive|significant(?:ly)? (?:improve|advance)|state[- ]of[- ]the[- ]art)\b/i

/** Classify one eligible citing paper from citation-index metadata only. */
export function classify(paper, aliases = []) {
  const contexts = (paper.contexts ?? []).filter((c) => typeof c === 'string' && c.trim()),
    intents = (paper.intents ?? []).map((i) => String(i).toLowerCase()),
    signals = []
  const named = aliases.filter((a) => a && contexts.some((c) => norm(c).includes(norm(a))))
  const used = contexts.filter((c) => useCue.test(c)).length
  const praised = contexts.filter((c) => praiseCue.test(c)).length
  if (paper.isInfluential) signals.push('索引标为高影响引用')
  if (intents.includes('methodology')) signals.push('引用意图含方法')
  if (used) signals.push(used + ' 处语境含使用类表述')
  if (praised) signals.push(praised + ' 处语境含评价类表述')
  if (intents.includes('result')) signals.push('引用意图含结果对比')
  if (contexts.length >= 3) signals.push('正文引用 ' + contexts.length + ' 处')
  if (named.length) signals.push('语境点名 ' + named.join('、'))
  const substantive = paper.isInfluential || intents.includes('methodology') || used > 0 || praised > 0
  let stratum
  if (surveyTitle.test(paper.title ?? '')) {
    stratum = 'survey'
    signals.unshift('题名为综述类')
  } else if (substantive) stratum = 'use'
  else if (intents.includes('result')) stratum = 'result'
  else if (contexts.length || intents.length) stratum = 'background'
  else stratum = 'blind'
  if (stratum === 'background') signals.push('索引语境只见背景性提及')
  if (stratum === 'blind') signals.push('索引未提供引用语境')
  // Ordering inside a stratum: richer index evidence first.
  const richness =
    (paper.isInfluential ? 3 : 0) +
    (intents.includes('methodology') ? 2 : 0) +
    Math.min(used, 3) +
    Math.min(praised, 2) +
    (named.length ? 1 : 0) +
    Math.min(contexts.length, 4) * 0.25
  return { stratum, signals, richness }
}

export const emptyTally = () =>
  Object.fromEntries(strata.map((s) => [s.key, { hit: 0, miss: 0, void: 0 }]))

/** Record one finished read. Unknown outcomes cost budget but carry no signal. */
export function record(tally, stratum, status) {
  const cell = tally[stratum]
  if (!cell) return tally
  if (status === '支持') cell.hit++
  else if (status === '过滤') cell.miss++
  else cell.void++
  return tally
}

/** Posterior expected yield of a stratum: prior + carried experience + this work. */
export function expected(key, tally, carry = emptyTally(), pending = 0) {
  const [a0, b0] = byKey.get(key).prior,
    here = tally[key] ?? { hit: 0, miss: 0 },
    before = carry[key] ?? { hit: 0, miss: 0 }
  const a = a0 + here.hit + carryWeight * before.hit,
    b = b0 + here.miss + carryWeight * before.miss + pendingMiss * pending
  return a / (a + b)
}

const byCitations = (a, b) =>
  Number(!!b.people?.length) - Number(!!a.people?.length) ||
  (b.citationCount || 0) - (a.citationCount || 0)
const byRichness = (a, b) =>
  (b.triage?.richness || 0) - (a.triage?.richness || 0) || (b.citationCount || 0) - (a.citationCount || 0)

/**
 * Choose the next papers to read.
 * `seats` papers come from the prestige channel (directory hits, then citation
 * count: who cites). The rest come from the yield channel (which stratum is
 * currently expected to produce supporting evidence: how it is cited).
 * Papers sharing an author name with the target are held back as a last resort.
 */
export function plan(pool, { tally, carry, count, seats = 0, floor = stopBelow }) {
  const free = pool.filter((p) => !p.read),
    outside = free.filter((p) => !p.overlap?.length),
    picks = [],
    taken = new Set()
  const take = (paper, channel, why, value) => {
    taken.add(paper)
    picks.push({ paper, channel, stratum: paper.triage.stratum, expected: value, why })
  }
  for (const paper of [...outside].sort(byCitations).slice(0, Math.min(seats, count)))
    take(
      paper,
      'prestige',
      paper.people?.length
        ? '声望席位：署名命中学术名录线索'
        : '声望席位：候选中被引最高（' + (paper.citationCount || 0) + ' 次）',
      expected(paper.triage.stratum, tally, carry),
    )
  const pending = Object.fromEntries(strata.map((s) => [s.key, 0]))
  let halted = ''
  while (picks.length < count) {
    let best = null
    for (const s of strata) {
      const next = outside.filter((p) => !taken.has(p) && p.triage.stratum === s.key).sort(byRichness)[0]
      if (!next) continue
      const value = expected(s.key, tally, carry, pending[s.key])
      if (!best || value > best.value) best = { next, value, key: s.key }
    }
    if (!best) {
      // Only same-name (possible self-citation) candidates remain.
      const rest = free.filter((p) => !taken.has(p)).sort(byRichness)[0]
      if (!rest) halted = '候选已读完'
      else if (expected(rest.triage.stratum, tally, carry) < floor)
        halted = '仅剩署名重合的候选，且预期收益低于 ' + floor
      else {
        take(rest, 'yield', '仅剩与代表作署名重合的候选', expected(rest.triage.stratum, tally, carry))
        continue
      }
      break
    }
    // Compare against the floor without the same-round pending discount.
    if (expected(best.key, tally, carry) < floor) {
      halted =
        '剩余各层的预期收益均低于 ' +
        floor +
        '（最高为' +
        stratumLabel(best.key) +
        ' ' +
        expected(best.key, tally, carry).toFixed(2) +
        '）'
      break
    }
    pending[best.key]++
    take(
      best.next,
      'yield',
      '收益席位：' +
        stratumLabel(best.key) +
        '层预期收益 ' +
        best.value.toFixed(2) +
        (best.next.triage.signals.length ? '；' + best.next.triage.signals.slice(0, 3).join('，') : ''),
      best.value,
    )
  }
  return { picks, halted }
}

/** Human-readable posterior table for the process record. */
export function describe(tally, carry) {
  return strata
    .map((s) => {
      const t = tally[s.key]
      return (
        s.label +
        ' ' +
        expected(s.key, tally, carry).toFixed(2) +
        (t.hit + t.miss + t.void ? '（已读 ' + (t.hit + t.miss + t.void) + '，命中 ' + t.hit + '）' : '')
      )
    })
    .join('；')
}

export function merge(carry, tally) {
  for (const s of strata) {
    carry[s.key].hit += tally[s.key].hit
    carry[s.key].miss += tally[s.key].miss
    carry[s.key].void += tally[s.key].void
  }
  return carry
}

/** After a round: keep digging, or stop, and say which intermediate evidence decided it. */
export function nextStep({
  supports,
  goal,
  extraLeft,
  budgetLeft,
  remaining,
  open,
  tally,
  carry,
  floor = stopBelow,
}) {
  if (!remaining) return { go: false, reason: '候选已全部读完' }
  if (extraLeft <= 0) return { go: false, reason: '补查名额已用完' }
  if (budgetLeft <= 0) return { go: false, reason: '本篇可用的模型调用份额已用完' }
  if (supports >= goal)
    return {
      go: false,
      reason:
        '已取得 ' + supports + ' 条正向证据，达到每篇 ' + goal + ' 条的目标，把预算留给证据不足的代表作',
    }
  // Only strata that still hold unread candidates can be read next.
  const live = strata.filter((s) => !open || open.includes(s.key)),
    best = Math.max(...live.map((s) => expected(s.key, tally, carry)))
  if (best < floor)
    return {
      go: false,
      reason:
        '剩余候选所在各层的预期收益最高仅 ' +
        best.toFixed(2) +
        '，低于 ' +
        floor +
        '，继续阅读大概率仍是背景提及',
    }
  return {
    go: true,
    reason:
      '正向证据 ' +
      supports +
      ' 条，未达每篇 ' +
      goal +
      ' 条的目标；最高预期收益 ' +
      best.toFixed(2) +
      '，继续补查',
  }
}

/** Per-channel and per-stratum reads and hits of a finished run, for reports and charts. */
export function yieldSummary(run) {
  const cell = () => ({ read: 0, hit: 0, miss: 0, void: 0 })
  const add = (c, e) => {
    c.read++
    if (e.status === '支持') c.hit++
    else if (e.status === '过滤') c.miss++
    else c.void++
  }
  const channels = { prestige: cell(), yield: cell() },
    layers = Object.fromEntries(strata.map((s) => [s.key, cell()])),
    rounds = {}
  let tracked = 0
  for (const e of run.evidence ?? []) {
    if (!e.channel || !layers[e.stratum]) continue
    tracked++
    add(channels[e.channel] ?? (channels[e.channel] = cell()), e)
    add(layers[e.stratum], e)
    add((rounds[e.round ?? 1] ??= cell()), e)
  }
  return { tracked, channels, layers, rounds }
}
