import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { titleKey } from './core.js'

export const positiveLabels = ['方法采用', '工作扩展', '数据复用', '正面评价']
export const negativeLabels = ['基线比较', '背景提及', '局限讨论']

export const experiments = [
  {
    id: 'r1',
    label: '第一轮 · 初始提示词',
    runId: '20261214020543-5a6fff08',
    note: '首轮模型返回 stop 时直接记未知，归档实际结果。',
  },
  {
    id: 'r2',
    label: '第二轮 · 修订提示词并扩读',
    runId: '20261214020845-f34fe8e9',
    note: '修订提示词并允许首轮 stop/expand 后扩读；尚无结果表守卫。',
  },
  {
    id: 'r3',
    label: '当前版 · 首次运行（E05 超时）',
    runId: '20261214145706-0251f7dd',
    note: '新增结果表守卫，身份修复生效。E05 本次 PDF 超时，属于基础设施失败。',
  },
  {
    id: 'r4',
    label: '当前版 · 网络恢复后重跑',
    runId: '20261215104931-3edcb877',
    note: '同代码同配置重试；E05 的 PDF 获取成功并正确过滤，E01 两次模型返回均为 expand，记为未知。',
  },
  {
    id: 'r5',
    label: '六篇 · 网络受限首次（仅 WebSRC 子集）',
    runId: '20261215115944-bef7047a',
    alignGoldByTitle: true,
    note: '整轮 6 篇 48 条证据；配对准确率只用其中 WebSRC 的 8 条（E17–E24 按题名对齐金标），整轮有 23 条网络超时未知。',
  },
  {
    id: 'r6',
    label: '六篇 · 续传修复重跑（仅 WebSRC 子集）',
    runId: '20261215132642-8960c28e',
    alignGoldByTitle: true,
    note: '整轮 6 篇 48 条证据；配对准确率只用其中 WebSRC 的 8 条（E17–E24 按题名对齐金标），整轮网络超时为 0。',
  },
]

const rootDir = fileURLToPath(new URL('..', import.meta.url))
const round = (value) => (value == null ? null : Math.round(value * 10000) / 10000)
const pct = (value) => (value == null ? '—' : (value * 100).toFixed(1) + '%')

export function statusFromTags(tags) {
  if (!Array.isArray(tags) || !tags.length) return null
  if (tags.every((tag) => positiveLabels.includes(tag))) return '支持'
  if (tags.every((tag) => negativeLabels.includes(tag))) return '过滤'
  return null
}

function sameTags(left = [], right = []) {
  const a = new Set(left),
    b = new Set(right)
  return a.size === b.size && [...a].every((tag) => b.has(tag))
}

function retrievalFailure(evidence) {
  const attempts = evidence.attempts ?? []
  return (
    evidence.status === '未知' &&
    !evidence.quote &&
    attempts.length > 0 &&
    attempts.every((attempt) => /^版本获取或解析失败/.test(String(attempt.reason ?? '')))
  )
}
function networkTimeoutEvidence(rows) {
  return rows
    .filter(
      (evidence) =>
        evidence.status === '未知' &&
        (evidence.attempts ?? []).length > 0 &&
        evidence.attempts.every((attempt) => /timeout|超时/i.test(String(attempt.reason ?? ''))),
    )
    .map((evidence) => evidence.id)
}

export function predictionFromEvidence(evidence) {
  const decided = ['支持', '过滤'].includes(evidence.status)
  return {
    status: decided ? evidence.status : '未知',
    tags: [...(evidence.tags ?? [])],
    retrievalFailure: retrievalFailure(evidence),
  }
}

export function evaluatePredictions(cases, predictions) {
  const classes = ['支持', '过滤'],
    tp = { 支持: 0, 过滤: 0 },
    fp = { 支持: 0, 过滤: 0 },
    fn = { 支持: 0, 过滤: 0 },
    confusion = {
      支持: { 支持: 0, 过滤: 0, 未知: 0 },
      过滤: { 支持: 0, 过滤: 0, 未知: 0 },
    }
  let decided = 0,
    correct = 0,
    tagCorrect = 0
  for (const item of cases) {
    const predicted = predictions[item.id] ?? { status: '未知', tags: [] },
      gold = item.gold.status,
      guessed = classes.includes(predicted.status) ? predicted.status : '未知'
    confusion[gold][guessed]++
    if (guessed !== '未知') {
      decided++
      if (guessed === gold) {
        correct++
        if (sameTags(predicted.tags, item.gold.tags)) tagCorrect++
      }
    }
    for (const label of classes) {
      if (guessed === label && gold === label) tp[label]++
      else if (guessed === label) fp[label]++
      else if (gold === label) fn[label]++
    }
  }
  const perClass = {}
  for (const label of classes) {
    const precision = tp[label] + fp[label] ? tp[label] / (tp[label] + fp[label]) : 0
    const recall = tp[label] + fn[label] ? tp[label] / (tp[label] + fn[label]) : 0
    perClass[label] = {
      precision: round(precision),
      recall: round(recall),
      f1: round(precision + recall ? (2 * precision * recall) / (precision + recall) : 0),
    }
  }
  return {
    total: cases.length,
    decided,
    coverage: round(decided / Math.max(1, cases.length)),
    correct,
    endToEndAccuracy: round(correct / Math.max(1, cases.length)),
    selectiveAccuracy: round(decided ? correct / decided : null),
    tagExactAccuracyOnDecided: round(decided ? tagCorrect / decided : null),
    perClass,
    macroF1: round((perClass.支持.f1 + perClass.过滤.f1) / 2),
    falseSupports: fp.支持,
    falseFilters: fp.过滤,
    confusion,
  }
}

export function auditTrace(evidenceRows) {
  const checks = [
    'quoteLength',
    'quoteInContext',
    'markerWithinQuote',
    'page',
    'section',
    'source',
    'fingerprint',
    'labelSchema',
  ]
  const passed = Object.fromEntries(checks.map((name) => [name, 0])),
    failures = []
  let decided = 0,
    complete = 0
  for (const item of evidenceRows) {
    if (!['支持', '过滤'].includes(item.status)) continue
    decided++
    const result = {
      quoteLength: typeof item.quote === 'string' && item.quote.length >= 20 && item.quote.length <= 480,
      quoteInContext: typeof item.context === 'string' && item.context.includes(item.quote),
      markerWithinQuote:
        typeof item.marker === 'string' && item.marker.length > 0 && item.quote.includes(item.marker),
      page: Number.isInteger(item.page) && item.page > 0,
      section: typeof item.section === 'string' && item.section.trim().length > 0,
      source:
        typeof item.pdf === 'string' &&
        item.pdf.startsWith('https://') &&
        ['ACL Anthology', 'arXiv'].includes(item.version),
      fingerprint:
        /^[a-f0-9]{64}$/.test(item.sha256 ?? '') &&
        (item.attempts ?? []).some(
          (attempt) => attempt.pdf === item.pdf && attempt.sha256 === item.sha256,
        ),
      labelSchema: statusFromTags(item.tags) === item.status,
    }
    for (const name of checks) if (result[name]) passed[name]++
    if (Object.values(result).every(Boolean)) complete++
    else failures.push(item.id)
  }
  return {
    decided,
    complete,
    rate: round(complete / Math.max(1, decided)),
    checks: passed,
    failures,
  }
}

function parseLog(log) {
  try {
    return JSON.parse(log?.text ?? '')
  } catch {
    return null
  }
}

function rawDecision(log) {
  const obj = parseLog(log)
  if (obj?.action !== 'decide') return null
  const status = statusFromTags(obj.tags)
  if (!status) return null
  return { status, tags: [...new Set(obj.tags)] }
}

/** Offline counterfactual: keep only each case's first recorded response. */
export function predictionsWithoutExpansion(cases, outputs) {
  const result = {}
  for (const item of cases) {
    const first = outputs
      .filter((log) => log.id === item.id)
      .sort((left, right) => left.attempt - right.attempt)[0]
    result[item.id] = rawDecision(first) ?? { status: '未知', tags: ['用途未知'] }
  }
  return result
}

/** Offline counterfactual: take the first valid decide, ignoring the table guard. */
export function predictionsIgnoringGuard(cases, outputs) {
  const result = {}
  for (const item of cases) {
    let found = null
    for (const log of outputs
      .filter((entry) => entry.id === item.id)
      .sort((left, right) => left.attempt - right.attempt)) {
      found = rawDecision(log)
      if (found) break
    }
    result[item.id] = found ?? { status: '未知', tags: ['用途未知'] }
  }
  return result
}

function difference(full, variant, cases) {
  const result = []
  for (const item of cases) {
    const after = full[item.id] ?? { status: '未知', tags: [] },
      before = variant[item.id] ?? { status: '未知', tags: [] }
    if (after.status !== before.status || !sameTags(after.tags, before.tags))
      result.push({
        id: item.id,
        gold: item.gold.status,
        off: { status: before.status, tags: before.tags },
        full: { status: after.status, tags: after.tags },
      })
  }
  return result
}

function tokenUsage(outputs) {
  return outputs.reduce(
    (total, log) => {
      const usage = log.usage ?? {}
      total.prompt += usage.prompt_tokens ?? 0
      total.completion += usage.completion_tokens ?? 0
      total.total += usage.total_tokens ?? 0
      return total
    },
    { prompt: 0, completion: 0, total: 0 },
  )
}

async function loadExperiment(definition, root) {
  const directory = join(root, 'runs', definition.runId)
  const [run, outputs] = await Promise.all([
    readFile(join(directory, 'run.json'), 'utf8').then(JSON.parse),
    readFile(join(directory, 'outputs.json'), 'utf8').then(JSON.parse),
  ])
  return { definition, run, logs: outputs.outputs }
}

export async function buildEvaluation({ root = rootDir } = {}) {
  const gold = await readFile(join(root, 'evals/gold.json'), 'utf8').then(JSON.parse)
  const loaded = await Promise.all(experiments.map((definition) => loadExperiment(definition, root)))
  const full = {}
  const prepared = loaded.map(({ definition, run, logs }) => {
    let evaluationRows = run.evidence,
      predictions
    if (definition.alignGoldByTitle) {
      predictions = {}
      evaluationRows = gold.cases.map((goldCase) => {
        const matches = run.evidence.filter((item) => titleKey(item.title) === titleKey(goldCase.title))
        if (matches.length !== 1)
          throw Error(definition.runId + ' · 金标题名未唯一对齐：' + goldCase.id + ' / ' + matches.length)
        predictions[goldCase.id] = predictionFromEvidence(matches[0])
        return matches[0]
      })
    } else {
      predictions = Object.fromEntries(
        run.evidence.map((item) => [item.id, predictionFromEvidence(item)]),
      )
    }
    full[definition.id] = predictions
    const failed = Object.entries(predictions)
      .filter(([, value]) => value.retrievalFailure)
      .map(([id]) => id)
    return {
      id: definition.id,
      label: definition.label,
      note: definition.note,
      runId: definition.runId,
      evaluationScope: definition.alignGoldByTitle
        ? 'WebSRC 子集：8 条（按题名对齐整轮 E17–E24）'
        : 'WebSRC 8 条证据',
      predictions,
      retrievalFailures: failed,
      trace: auditTrace(evaluationRows),
      fullRun: {
        works: run.works.length,
        evidence: run.evidence.length,
        status: run.status,
        counts: {
          supported: run.evidence.filter((item) => item.status === '支持').length,
          filtered: run.evidence.filter((item) => item.status === '过滤').length,
          unknown: run.evidence.filter((item) => item.status === '未知').length,
        },
        networkTimeoutEvidence: networkTimeoutEvidence(run.evidence),
        perWork: run.works.map((work) => {
          const rows = run.evidence.filter((item) => item.target === work.doi)
          return {
            title: work.title,
            year: work.year,
            found: work.found,
            unique: work.unique,
            eligible: work.eligible,
            evidence: rows.length,
            supported: rows.filter((item) => item.status === '支持').length,
            filtered: rows.filter((item) => item.status === '过滤').length,
            unknown: rows.filter((item) => item.status === '未知').length,
            networkTimeouts: networkTimeoutEvidence(rows).length,
          }
        }),
      },
      usage: {
        calls: run.stats.calls,
        http: run.stats.http,
        cacheHits: run.stats.hits,
        httpBudget: run.input.httpBudget,
        modelBudget: run.input.modelBudget,
        counts: {
          found: run.stats.found,
          unique: run.stats.unique,
          eligible: run.stats.eligible,
          supported: run.stats.supported,
          filtered: run.stats.filtered,
          unknown: run.stats.unknown,
        },
        tokens: tokenUsage(logs),
      },
      _run: run,
      _logs: logs,
    }
  })

  const failedAnywhere = new Set(prepared.flatMap((item) => item.retrievalFailures))
  const highConfidence = gold.cases.filter((item) => item.gold.confidence === 'high')
  const commonCases = gold.cases.filter((item) => !failedAnywhere.has(item.id))
  for (const item of prepared) {
    item.metrics = evaluatePredictions(gold.cases, item.predictions)
    item.highConfidence = evaluatePredictions(highConfidence, item.predictions)
    item.commonRetrievable = evaluatePredictions(commonCases, item.predictions)
  }

  const r2 = prepared.find((item) => item.id === 'r2'),
    r3 = prepared.find((item) => item.id === 'r3'),
    r4 = prepared.find((item) => item.id === 'r4')
  const variants = [
    {
      id: 'r2-expansion-off',
      label: '第二轮 · 关闭首轮后的扩读',
      baseExperiment: 'r2',
      module: '上下文扩读',
      counterfactual: '仅保留每条证据的首个原始模型响应；首轮为 expand 或 stop 时记未知。不调用模型。',
      predictions: predictionsWithoutExpansion(gold.cases, r2._logs),
    },
    {
      id: 'r3-expansion-off',
      label: '当前版 · 关闭首轮后的扩读',
      baseExperiment: 'r3',
      module: '上下文扩读',
      counterfactual: '仅保留每条证据的首个原始模型响应；不调用模型。',
      predictions: predictionsWithoutExpansion(gold.cases, r3._logs),
    },
    {
      id: 'r3-guard-off',
      label: '当前版 · 忽略结果表过滤守卫',
      baseExperiment: 'r3',
      module: '结果表过滤守卫',
      counterfactual:
        '忽略结果表守卫，取每条证据首个可接受的原始 decide；保留已记录的扩读与版本切换。不调用模型。',
      predictions: predictionsIgnoringGuard(gold.cases, r3._logs),
    },
    {
      id: 'r4-expansion-off',
      label: '重跑版 · 关闭首轮后的扩读',
      baseExperiment: 'r4',
      module: '上下文扩读',
      counterfactual: '仅保留每条证据的首个原始模型响应；不调用模型。',
      predictions: predictionsWithoutExpansion(gold.cases, r4._logs),
    },
    {
      id: 'r4-guard-off',
      label: '重跑版 · 忽略结果表过滤守卫',
      baseExperiment: 'r4',
      module: '结果表过滤守卫',
      counterfactual:
        '忽略结果表守卫，取每条证据首个可接受的原始 decide；保留已记录的扩读与版本切换。不调用模型。',
      predictions: predictionsIgnoringGuard(gold.cases, r4._logs),
    },
  ]
  const ablations = variants.map((variant) => {
    const baseline = prepared.find((item) => item.id === variant.baseExperiment)
    return {
      ...variant,
      metrics: evaluatePredictions(gold.cases, variant.predictions),
      baselineMetrics: baseline.metrics,
      differences: difference(full[variant.baseExperiment], variant.predictions, gold.cases),
    }
  })
  const repeatability = {
    baseline: 'r3',
    retry: 'r4',
    changed: difference(full.r4, full.r3, gold.cases),
    deltas: {
      coverage: round(r4.metrics.coverage - r3.metrics.coverage),
      endToEndAccuracy: round(r4.metrics.endToEndAccuracy - r3.metrics.endToEndAccuracy),
      selectiveAccuracy: round(r4.metrics.selectiveAccuracy - r3.metrics.selectiveAccuracy),
      macroF1: round(r4.metrics.macroF1 - r3.metrics.macroF1),
    },
    note: '相同代码与默认配置的两次真实运行；E05 网络恢复，E01 模型本次两次均未决定。整体准确率相同，但逐条错误互换，说明单次结果存在运行波动。',
  }

  return {
    schemaVersion: 1,
    method:
      'evals/gold.json 的单评审参考标签对照 runs/ 中四轮 WebSRC 单篇运行，以及两轮六篇代表作运行中按题名对齐的 WebSRC 子集；未知按弃权处理。消融为对已保存模型响应的离线反事实回放。',
    sample: {
      cases: gold.cases.length,
      support: gold.cases.filter((item) => item.gold.status === '支持').length,
      filter: gold.cases.filter((item) => item.gold.status === '过滤').length,
      highConfidence: highConfidence.length,
      commonRetrievable: commonCases.length,
      excludedFromCommon: [...failedAnywhere],
      adjudicationStatus: gold.adjudication.status,
    },
    cases: gold.cases.map((item) => ({
      id: item.id,
      title: item.title,
      goldStatus: item.gold.status,
      goldTags: item.gold.tags,
      confidence: item.gold.confidence,
    })),
    experiments: prepared.map(({ _run, _logs, ...item }) => item),
    ablations: ablations.map(({ predictions, ...item }) => item),
    repeatability,
  }
}

function predictionText(prediction) {
  return prediction?.status && prediction.status !== '未知'
    ? prediction.status + '（' + (prediction.tags ?? []).join('、') + '）'
    : '未知'
}

export function renderMarkdown(result) {
  const lines = [
    '# CiteLens 小样本自动评测结果',
    '',
    '> 本文件由 `npm run eval` 根据 `evals/gold.json` 与 `runs/` 自动生成。评测口径、解释和局限见 `docs/EVALUATION.md`。参考标签为单评审草稿，正式提交前应由组员确认。',
    '',
    '## 1. 样本与口径',
    '',
    `- 配对样本：${result.sample.cases} 篇后续引用文献；参考标签为支持 ${result.sample.support} 条、过滤 ${result.sample.filter} 条。`,
    `- 高置信度子集：${result.sample.highConfidence} 条，排除中等置信度的 E08。`,
    `- 共同可评集：${result.sample.commonRetrievable} 条，排除在某一轮因 PDF/解析失败的条目：${result.sample.excludedFromCommon.join('、') || '无'}。`,
    '- 前四轮是 WebSRC 单篇运行；后两轮是六篇代表作运行，准确率只用其中按题名对齐的 WebSRC 8 条证据（原编号 E17–E24）参与，其余五篇没有金标、不计入准确率。后两轮的模型调用/总 token 是整轮六篇成本，不能当作单篇成本比较。',
    '- “未知”是系统弃权，不是金标类别。端到端准确率把弃权记为未答对；覆盖内准确率只统计实际给出了支持/过滤的条目。',
    '',
    '## 2. 主结果',
    '',
    '| 实验 | 已判定/总数 | 覆盖率 | 端到端准确率 | 覆盖内准确率 | 宏平均 F1 | 假支持 | 假过滤 | 标签完全一致 | 短引可回查 | 模型调用 | 总 token |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ]
  for (const item of result.experiments) {
    const m = item.metrics
    lines.push(
      `| ${item.label} | ${m.decided}/${m.total} | ${pct(m.coverage)} | ${pct(m.endToEndAccuracy)} | ${pct(m.selectiveAccuracy)} | ${m.macroF1.toFixed(3)} | ${m.falseSupports} | ${m.falseFilters} | ${pct(m.tagExactAccuracyOnDecided)} | ${pct(item.trace.rate)} | ${item.usage.calls}/${item.usage.modelBudget} | ${item.usage.tokens.total} |`,
    )
  }
  lines.push(
    '',
    '### 混淆矩阵（行=金标，列=系统预测）',
    '',
    '| 实验 | 金标 | 预测支持 | 预测过滤 | 预测未知 |',
    '| --- | --- | ---: | ---: | ---: |',
  )
  for (const item of result.experiments)
    for (const gold of ['支持', '过滤'])
      lines.push(
        `| ${item.label} | ${gold} | ${item.metrics.confusion[gold].支持} | ${item.metrics.confusion[gold].过滤} | ${item.metrics.confusion[gold].未知} |`,
      )

  lines.push(
    '',
    '### 子集敏感性',
    '',
    '| 实验 | 高置信度覆盖率 | 高置信度端到端准确率 | 共同可评集覆盖率 | 共同可评集端到端准确率 |',
    '| --- | ---: | ---: | ---: | ---: |',
  )
  for (const item of result.experiments)
    lines.push(
      `| ${item.label} | ${pct(item.highConfidence.coverage)} | ${pct(item.highConfidence.endToEndAccuracy)} | ${pct(item.commonRetrievable.coverage)} | ${pct(item.commonRetrievable.endToEndAccuracy)} |`,
    )

  const beforeRepeat = result.experiments.find((item) => item.id === result.repeatability.baseline)
  const afterRepeat = result.experiments.find((item) => item.id === result.repeatability.retry)
  lines.push(
    '',
    '### 同配置重试：网络恢复与模型波动',
    '',
    '| 实验 | 已判定/总数 | 覆盖率 | 端到端准确率 | 覆盖内准确率 | 宏平均 F1 | 假支持 | 假过滤 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  )
  for (const item of [beforeRepeat, afterRepeat]) {
    const m = item.metrics
    lines.push(
      `| ${item.label} | ${m.decided}/${m.total} | ${pct(m.coverage)} | ${pct(m.endToEndAccuracy)} | ${pct(m.selectiveAccuracy)} | ${m.macroF1.toFixed(3)} | ${m.falseSupports} | ${m.falseFilters} |`,
    )
  }
  lines.push('', '| 条目 | 参考标签 | 首次运行 | 重跑 | 变化 |', '| --- | --- | --- | --- | --- |')
  for (const entry of result.repeatability.changed)
    lines.push(
      `| ${entry.id} | ${entry.gold} | ${predictionText(entry.off)} | ${predictionText(entry.full)} | ${entry.off.status}→${entry.full.status} |`,
    )
  lines.push('', `> ${result.repeatability.note}`, '')

  const multi = result.experiments.filter((item) => item.fullRun?.works > 1)
  if (multi.length) {
    lines.push(
      '### 六篇代表作的整轮运行对照（非全部金标）',
      '',
      '整轮支持/过滤是系统输出，只有 WebSRC 的 8 条有上述配对金标；其余五篇没有人工参考标签，不能把整轮“支持/过滤”都当成已验证的正确判断。这里用于展示覆盖、网络失败与成本变化。',
      '',
      '| 实验 | 代表作 | 全部证据 | 支持 | 过滤 | 未知 | 其中网络超时未知 | 模型调用 | HTTP 请求 | 缓存命中 | 总 token |',
      '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    )
    for (const item of multi) {
      const run = item.fullRun,
        usage = item.usage
      lines.push(
        `| ${item.label} | ${run.works} | ${run.evidence} | ${run.counts.supported} | ${run.counts.filtered} | ${run.counts.unknown} | ${run.networkTimeoutEvidence.length} | ${usage.calls}/${usage.modelBudget} | ${usage.http}/${usage.httpBudget} | ${usage.cacheHits} | ${usage.tokens.total} |`,
      )
    }
    const latest = multi.at(-1)
    lines.push(
      '',
      '#### 最新运行的逐篇覆盖（整轮六篇系统输出）',
      '',
      '| 代表作 | 合格候选 | 证据 | 支持 | 过滤 | 未知 | 其中网络超时未知 |',
      '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
    )
    for (const work of latest.fullRun.perWork)
      lines.push(
        `| ${work.title.replaceAll('|', '\\|')} | ${work.eligible} | ${work.evidence} | ${work.supported} | ${work.filtered} | ${work.unknown} | ${work.networkTimeouts} |`,
      )
  }

  lines.push(
    '',
    '## 3. 逐条结果',
    '',
    '| 编号 | 参考标签 | 置信度 | ' + result.experiments.map((item) => item.label).join(' | ') + ' |',
    '| --- | --- | --- | ' + result.experiments.map(() => '---').join(' | ') + ' |',
  )
  for (const item of result.cases)
    lines.push(
      `| ${item.id} | ${item.goldStatus}（${item.goldTags.join('、')}） | ${item.confidence} | ` +
        result.experiments
          .map((experiment) => predictionText(experiment.predictions[item.id]))
          .join(' | ') +
        ' |',
    )

  lines.push(
    '',
    '## 4. 离线消融（不新增模型调用）',
    '',
    '| 消融 | 模块 | 覆盖 | 端到端准确率 | 覆盖内准确率 | 宏平均 F1 | 过滤精度 | 与完整系统相比发生变化的条目 |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |',
  )
  for (const item of result.ablations) {
    const m = item.metrics
    const changed = item.differences.length
      ? item.differences
          .map((entry) => `${entry.id}：${entry.off.status}→${entry.full.status}（金标${entry.gold}）`)
          .join('；')
      : '无'
    lines.push(
      `| ${item.label} | ${item.module} | ${pct(m.coverage)} | ${pct(m.endToEndAccuracy)} | ${pct(m.selectiveAccuracy)} | ${m.macroF1.toFixed(3)} | ${pct(m.perClass.过滤.precision)} | ${changed} |`,
    )
  }

  lines.push(
    '',
    '## 5. 程序化证据回查',
    '',
    '“短引可回查率”检查已判定证据的短引长度、短引是否逐字包含于保存语境、是否包含引文标记、页码/章节、来源版本、PDF SHA-256 与标签互斥性。**它只验证文本与定位可回查，不代表语义蕴含正确**；语义判断的准确率见前面的金标对照。',
    '',
    '| 实验 | 已判定 | 全部检查通过 | 通过率 | 未通过条目 |',
    '| --- | ---: | ---: | ---: | --- |',
  )
  for (const item of result.experiments)
    lines.push(
      `| ${item.label} | ${item.trace.decided} | ${item.trace.complete} | ${pct(item.trace.rate)} | ${item.trace.failures.join('、') || '无'} |`,
    )
  lines.push(
    '',
    '## 6. 运行成本',
    '',
    '| 实验 | 检索请求/预算 | 缓存命中 | 模型调用/预算 | 输入 token | 输出 token | 总 token |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
  )
  for (const item of result.experiments) {
    const u = item.usage
    lines.push(
      `| ${item.label} | ${u.http}/${u.httpBudget} | ${u.cacheHits} | ${u.calls}/${u.modelBudget} | ${u.tokens.prompt} | ${u.tokens.completion} | ${u.tokens.total} |`,
    )
  }
  lines.push(
    '',
    '> 四轮运行并非严格控制变量的重复实验；历史提示词、模型输出波动、网络失败与不同缓存状态都可能影响结果。详见 `docs/EVALUATION.md`。',
    '',
  )
  return lines.join('\n')
}

async function main() {
  const result = await buildEvaluation()
  await writeFile(join(rootDir, 'evals/results.json'), JSON.stringify(result, null, 2) + '\n')
  await writeFile(join(rootDir, 'evals/RESULTS.md'), renderMarkdown(result))
  console.log('已写入 evals/results.json 与 evals/RESULTS.md')
  for (const item of result.experiments)
    console.log(
      `${item.id}: coverage=${pct(item.metrics.coverage)} accuracy=${pct(item.metrics.endToEndAccuracy)} selective=${pct(item.metrics.selectiveAccuracy)} macroF1=${item.metrics.macroF1.toFixed(3)} trace=${pct(item.trace.rate)}`,
    )
  for (const item of result.ablations)
    console.log(
      `${item.id}: coverage=${pct(item.metrics.coverage)} accuracy=${pct(item.metrics.endToEndAccuracy)} filterPrecision=${pct(item.metrics.perClass.过滤.precision)} changes=${item.differences.map((entry) => entry.id).join(',') || 'none'}`,
    )
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main()
