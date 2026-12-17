// Standalone, script-free report. Treat all source, model, and user text as untrusted.
import { plainTitle } from './core.js'
import { assessNotableCitation } from './notability.js'

const escape = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (char) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[char],
  )

function link(url, text, page) {
  const label = escape(text)
  try {
    const target = new URL(url)
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) return label
    if (Number.isSafeInteger(Number(page)) && Number(page) > 0) target.hash = 'page=' + Number(page)
    return `<a href="${escape(target.href)}" target="_blank" rel="noopener noreferrer">${label} ↗</a>`
  } catch {
    return label
  }
}

function dateTime(value) {
  const date = new Date(value)
  if (!Number.isFinite(+date)) return '时间未记录'
  return date.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
}

function excerpt(text, marker) {
  const at = marker ? text.indexOf(marker) : -1
  if (at < 0) return escape(text)
  return (
    escape(text.slice(0, at)) +
    '<mark>' +
    escape(marker) +
    '</mark>' +
    escape(text.slice(at + marker.length))
  )
}

function group(rows, render, empty = '') {
  return rows.length ? `<ul>${rows.map((item) => '<li>' + render(item) + '</li>').join('')}</ul>` : empty
}

const count = (value) => (Number.isSafeInteger(value) ? value : '—')
const status = (item) => (['支持', '过滤'].includes(item.status) ? item.status : '未知')
const cite = (item) => `<a class="ref" href="#e${item.index}">[${escape(item.id)}]</a>`
const labels = (item) => escape((item.tags ?? []).join(' · ') || '用途未知')
const byStatus = (items, category) => items.filter((item) => status(item) === category)
const authorshipLabel = (person) => {
  if (person.corresponding && person.authorPosition === 'first') return '第一作者兼通讯作者'
  if (person.corresponding && person.authorPosition === 'last') return '末位作者兼通讯作者'
  if (person.corresponding) return '通讯作者'
  if (person.authorPosition === 'first') return '第一作者'
  if (person.authorPosition === 'last') return '末位作者'
  if (person.authorPosition === 'middle') return '共同署名作者'
  return ''
}
const scholarLabels = (assessment) =>
  assessment.scholars
    .map(
      (person) =>
        person.name +
        '（' +
        [person.honor, person.year, authorshipLabel(person)].filter(Boolean).join(' · ') +
        '）',
    )
    .join('、')
const positiveTags = [
  ['方法采用', '明确采用原方法'],
  ['工作扩展', '直接改进或扩展原工作'],
  ['数据复用', '实际使用其数据，不等同于方法采用'],
  ['正面评价', '明确正面评价'],
]
const negativeTags = [
  ['基线比较', '作为基线或成绩对比'],
  ['背景提及', '背景、枚举或方法区别'],
  ['局限讨论', '负面结果或局限'],
]

function tagGroups(rows, definitions) {
  return definitions
    .map(([tag, description]) => {
      const subset = rows.filter((item) => (item.tags ?? []).includes(tag))
      return subset.length
        ? `<b>${escape(tag)}</b>（${escape(description)}）${subset.length} 篇 ${subset.map(cite).join('、')}`
        : ''
    })
    .filter(Boolean)
    .join('；')
}

const layerNames = {
  use: '实质使用线索',
  result: '结果对比线索',
  blind: '索引无语境',
  survey: '综述类论文',
  background: '仅背景线索',
}
const channelNames = { prestige: '声望席位', yield: '收益席位' }
const typeNames = {
  method: '方法或模型',
  dataset: '数据集',
  benchmark: '评测基准',
  tool: '工具或系统',
  finding: '实证发现',
  survey: '综述',
}
const reviewNames = {
  uphold: '维持',
  narrow: '收窄标签',
  reject: '改判为过滤',
  doubt: '存疑，建议人工核对',
}
const rate = (cell) =>
  cell.hit + cell.miss ? Math.round((100 * cell.hit) / (cell.hit + cell.miss)) + '%' : '—'

function profileLine(work) {
  const profile = work.profile
  if (!profile) return ''
  const types = (profile.types ?? []).map((t) => typeNames[t] ?? t).join('＋')
  return `<p class="profile"><b>贡献画像</b>　${escape(types)}${profile.names?.length ? '　专有名称 ' + escape(profile.names.join('、')) : ''}${profile.contribution ? '　' + escape(profile.contribution) : ''}　预期的实质引用形式：${escape((profile.expect ?? []).join('、') || '未记录')}。${profile.source === 'title' ? '未取得模型画像，仅据题名推断。' : '专有名称均在题名或摘要中逐字出现。'}</p>`
}

function readingLine(work, records) {
  if (!work.reading) return ''
  const layers = Object.entries(work.layers ?? {})
    .map(([key, size]) => (layerNames[key] ?? key) + ' ' + size)
    .join('，')
  const seats = Object.keys(channelNames)
    .map((key) => {
      const rows = records.filter((item) => item.channel === key)
      return rows.length
        ? `${channelNames[key]} ${rows.length} 篇（支持 ${byStatus(rows, '支持').length}）`
        : ''
    })
    .filter(Boolean)
    .join('，')
  return `<p class="coverage"><b>阅读决策</b>　${layers ? '读全文前按引文索引语境分层：' + escape(layers) + '。' : ''}共 ${count(work.reading.rounds)} 轮${seats ? '：' + seats : ''}。${work.reading.stop ? '停止依据：' + escape(work.reading.stop) + '。' : ''}</p>`
}

function yieldSection(run) {
  const y = run.yield
  if (!y?.tracked) return ''
  const row = (name, cell) =>
    `<tr><td>${escape(name)}</td><td>${cell.read}</td><td>${cell.hit}</td><td>${cell.miss}</td><td>${cell.void}</td><td>${rate(cell)}</td></tr>`
  const head =
    '<thead><tr><th>分组</th><th>已读</th><th>支持</th><th>过滤</th><th>未知</th><th>支持率</th></tr></thead>'
  const decisions = (run.events ?? []).filter((event) => event.decision)
  return `<section id="decisions"><h2><small>03</small> 阅读决策与收益</h2>
    <p>阅读预算有限时，按被引量读到的多是只在相关工作里提一句的高被引论文。本次把“谁在引用”和“怎么引用”分成两个通道：声望席位按名录线索与被引量取，收益席位按引文索引给出的语境与意图分层，优先读预期更可能给出正向证据的层，并用每次判读结果更新预期。下表是本次运行的实际结果，支持率按已判定（支持与过滤）计算。</p>
    <table class="yield">${head}<tbody>
      ${Object.keys(channelNames)
        .filter((key) => y.channels[key]?.read)
        .map((key) => row(channelNames[key], y.channels[key]))
        .join('')}
      ${Object.keys(layerNames)
        .filter((key) => y.layers[key]?.read)
        .map((key) => row('分层 · ' + layerNames[key], y.layers[key]))
        .join('')}
      ${
        Object.keys(y.rounds ?? {}).length > 1
          ? Object.entries(y.rounds)
              .map(([round, cell]) => row(round === '1' ? '首批' : '补查第 ' + round + ' 轮', cell))
              .join('')
          : ''
      }
    </tbody></table>
    <p class="small">分层只决定读哪些论文，不作为引用性质的证据；每条结论仍以全文中可逐字回查的短引为准。样本量小，支持率只描述本次运行。</p>
    ${
      decisions.length
        ? `<details open><summary>智能体决策记录（${decisions.length}）</summary>${group(
            decisions,
            (event) =>
              `<span class="meta">${escape(event.stage)}　${escape(event.decision.subject ?? '')}</span><br><b>${escape(event.action)}</b>　依据：${escape(event.decision.trigger)}<br>决定：${escape(event.decision.choice)}`,
          )}</details>`
        : ''
    }
  </section>`
}

function narrative(work, records) {
  const support = byStatus(records, '支持'),
    filtered = byStatus(records, '过滤'),
    unknown = byStatus(records, '未知')
  if (!records.length)
    return '<p class="finding"><b>综合判断</b>　本次未纳入可核查的后续文献，不能形成该代表作的正向影响判断。</p>'
  const findings = [`本次实际核查 <b>${records.length}</b> 篇后续论文。`]
  if (support.length) {
    const groups = tagGroups(support, positiveTags)
    findings.push(
      `其中 <b>${support.length}</b> 篇提供支持性证据${groups ? '（按标签计，一条证据可有多个标签）：' + groups : ''}。`,
    )
  } else {
    findings.push('本次核查尚未取得可计入的支持性证据，这不等于相关影响不存在。')
  }
  if (filtered.length) {
    const groups = tagGroups(filtered, negativeTags)
    findings.push(
      `按规则过滤 <b>${filtered.length}</b> 篇${groups ? '：' + groups : ''}；这些记录不计入正向影响统计。`,
    )
  }
  if (unknown.length)
    findings.push(
      `另有 <b>${unknown.length}</b> 篇用途未知，未形成可回查的支持或过滤判断，不计入正向统计。`,
    )
  const notable = support
    .map((item) => ({ item, assessment: assessNotableCitation(item) }))
    .filter((entry) => entry.assessment)
  if (notable.length) {
    const lead = notable.filter((entry) => entry.assessment.level === 'lead').length
    const honors = [...new Set(notable.flatMap((entry) => entry.assessment.scholars.map((p) => p.honor)))]
    const late = notable.some((entry) =>
      entry.assessment.scholars.some((person) => Number(person.year) > Number(entry.item.year)),
    )
    findings.push(
      `支持性证据中有 <b>${notable.length}</b> 篇属于<b>知名学者正向引用</b>（论文层面），其作者含经姓名与机构交叉核实的 ${honors.map(escape).join('、')}${lead ? `，其中 ${lead} 篇该学者为第一、通讯或末位作者` : ''}${late ? '（其中部分名录年份晚于引用论文索引年份，仅说明后来入选）' : ''}；这是论文层面的正向证据，不等于该学者个人给出肯定评价。`,
    )
  }
  findings.push('以上判断仅限本次实际读取的版本与短引。')
  return `<p class="finding"><b>综合判断</b>　${findings.join('')}</p>`
}

function summarize(work, index, records) {
  const support = byStatus(records, '支持')
  const notable = support
    .map((item) => ({ item, assessment: assessNotableCitation(item) }))
    .filter((entry) => entry.assessment)
  const filtered = byStatus(records, '过滤')
  const unknown = byStatus(records, '未知')
  return `<article id="w${index}">
    <div class="meta">${escape(work.year)}　/　${link(work.url, '代表作原页')}　${work.source ? link(work.source, '后续引文索引' + (work.index ? '（' + work.index + '）' : '')) : ''}</div>
    <h3>${escape(plainTitle(work.title))}</h3>
    <p class="small">${escape(work.authors?.join(', '))}</p>
    <p>${work.identityUrl ? link(work.identityUrl, work.identity || '署名与机构记录') : escape(work.identity)}</p>
    ${work.direction ? `<p class="small">研究方向　${escape(work.direction)}${work.seat ? '（方向覆盖席位）' : ''}</p>` : ''}
    ${profileLine(work)}
    ${work.abstract ? `<details><summary>代表作摘要原文</summary><p lang="en">${escape(work.abstract)}</p></details>` : ''}
    <p class="coverage">收集引文记录 ${count(work.found)} 条，去重后 ${count(work.unique)} 篇，符合筛选条件 ${count(work.eligible)} 篇，纳入核查 ${records.length} 篇。</p>
    ${readingLine(work, records)}
    ${narrative(work, records)}
    ${group(
      support,
      (item) => `<strong>${labels(item)}</strong>　${escape(item.reason)} ${cite(item)}`,
      `<p>${records.length ? '本次核查尚无充分证据支持正向结论。' : '本次未取得可供核查的后续论文记录。'}</p>`,
    )}
    ${notable.length ? `<div class="notable-note"><b>知名学者正向引用（论文层面）</b>　${notable.map(({ item, assessment }) => escape(scholarLabels(assessment)) + ' ' + cite(item) + '（' + labels(item) + '）').join('；')}。判定要求论文被判为支持性证据，且作者中含姓名与机构交叉核实的 ACL Fellow；引文表述归于整篇论文，不能据此推断该学者个人意见。</div>` : ''}
    ${filtered.length ? `<p>已过滤 ${filtered.length} 篇　${filtered.map((item) => labels(item) + ' ' + cite(item)).join('，')}。</p>` : ''}
    ${unknown.length ? `<p>尚无法判断用途 ${unknown.length} 篇　${unknown.map(cite).join(' ')}。这些记录不计入正向结论。</p>` : ''}
  </article>`
}

function evidenceCard(item, works) {
  const work = works.findIndex((w) => w.doi === item.target)
  const notable = assessNotableCitation(item)
  const where = [item.version, item.page ? 'PDF 第 ' + item.page + ' 页' : '', item.section]
    .filter(Boolean)
    .join(' · ')
  const badge = status(item)
  return `<article id="e${item.index}">
    <div class="meta"><b>${escape(item.id)}</b>　<span class="badge" data-kind="${badge}">${badge}</span>　${labels(item)}</div>
    <h3>${link(item.url, plainTitle(item.title))}</h3>
    <p class="small">${escape(item.year)}　${escape((item.authors ?? []).map((a) => a.name).join(', '))}</p>
    ${work >= 0 ? `<p class="small">引用了 <a href="#w${work}">${escape(works[work].title)}</a></p>` : ''}
    ${item.quote ? `<blockquote lang="en">${excerpt(item.quote, item.marker)}</blockquote>` : '<p class="muted">无可展示的正文短引。</p>'}
    ${item.pdf ? `<p class="meta">${link(item.pdf, where || '查看全文', item.page)}</p>` : `<p class="meta">${escape(where)}</p>`}
    ${item.context && item.context !== item.quote ? `<details><summary>展开引用语境</summary><p lang="en">${excerpt(item.context, item.marker)}</p></details>` : ''}
    ${item.reference ? `<details><summary>后续论文中的参考条目</summary><p lang="en">${escape(item.reference)}</p></details>` : ''}
    <p>${escape(item.reason)}</p>
    ${notable ? `<p class="notable-note"><b>知名学者正向引用（论文层面）</b>　${escape(scholarLabels(notable))}；该引文被判定为 ${escape(notable.positiveTags.join('、'))}。这只说明已核实的学者参与了这篇正向引用的论文，这不等于该学者个人给出显性评价。</p>` : ''}
    ${item.review && reviewNames[item.review.verdict] ? `<p class="review" data-verdict="${escape(item.review.verdict)}"><b>反方复审　${reviewNames[item.review.verdict]}</b>　${escape(item.review.reason)}${item.review.before ? '　初判标签：' + escape(item.review.before.join('、')) : ''}</p>` : ''}
    ${item.channel ? `<p class="small"><b>为什么读这篇</b>　${escape(channelNames[item.channel] ?? item.channel)} · ${escape(layerNames[item.stratum] ?? item.stratum)}${item.round > 1 ? ' · 补查第 ' + escape(item.round) + ' 轮' : ''}${item.triage?.signals?.length ? '　索引线索：' + escape(item.triage.signals.join('，')) : ''}</p>` : ''}
    <div class="identity">
      ${item.overlap?.length ? `<p><b>署名重合线索</b>　${escape(item.overlap.join('、'))}。仅凭姓名无法认定自引。</p>` : ''}
      ${item.institutions?.length ? `<p><b>共同署名机构</b>　${escape(item.institutions.join('、'))}</p>` : ''}
      ${group(
        item.people ?? [],
        (
          p,
        ) => `<b>${p.confidence === 'verified' ? '身份已核实' : '同名待核实'}</b>　${escape(p.name)}　${link(p.source, [p.year, '名录出处'].filter(Boolean).join(' '))}
        <br>${escape(p.detail)} ${escape(p.basis)}`,
        '<p>本次未确认名录中的学者身份。</p>',
      )}
      ${group(
        item.scholars ?? [],
        (p) =>
          `<b>高被引学者线索</b>　${escape(p.name)}　${link(p.source, 'OpenAlex 作者档案')}<br>h 指数 ${count(p.h)}，累计被引 ${count(p.cited)}。按作者 ID 查得，只作线索，不等同于名录荣誉。${escape(p.caution ?? '')}`,
      )}
      ${item.identityIssue ? '<p>' + escape(item.identityIssue) + '</p>' : ''}
      ${item.identityUrl ? link(item.identityUrl, '作者与机构记录') : ''}
    </div>
  </article>`
}

function methods(run) {
  const { input = {}, rules = [], pool = [], issues = [], stats = {}, events = [] } = run
  const entryLinks = [
    input.authorId ? link('https://openalex.org/' + input.authorId, 'OpenAlex 作者入口') : '',
    input.profile ? link(input.profile, 'ACL 作者页') : '',
  ]
    .filter(Boolean)
    .join('　')
  const numbered = run.yield?.tracked ? '04' : '03'
  return `<section id="scope"><h2><small>${numbered}</small> 范围、筛选与局限</h2>
    <p>${entryLinks || '作者检索'}　${escape(input.english)}　${escape(input.institution)}
    ${input.coauthor ? '　合作者线索 ' + escape(input.coauthor) : ''}</p>
    ${input.authorId ? '<p>OpenAlex 作者 ID 只用于发现作品；代表作仍逐篇核对作者 ID、英文署名与机构，不吻合时不入选。作者 ID 可能误合并同名作者，不能单独作为归属依据。</p>' : ''}
    <p>发表年份 ${escape(input.from ?? '—')}–${escape(input.to ?? '—')}，后续文献截至 ${escape(input.until ?? '—')} 年。题名关键词${input.focus ? '为“' + escape(input.focus) + '”' : '不限'}。
    ${input.source ? '全文来源为 ' + (input.source === 'acl' ? 'ACL Anthology' : 'ACL Anthology 与 arXiv') + '。' : ''}
    ${input.order === 'lead' ? '优先第一作者或通讯作者' : input.order === 'cited' ? '优先高被引论文' : input.order === 'coverage' ? '先保证研究方向覆盖，再优先第一作者或通讯作者' : '排序未记录'}，最多选 ${count(input.works)} 篇代表作，每篇首批纳入至多 ${count(input.limit)} 篇后续论文${input.extra ? '，证据不足时全程最多再补查 ' + count(input.extra) + ' 篇' : ''}。${input.reading === 'cited' ? '阅读顺序为固定排序（对照设置）。' : input.reading === 'adaptive' ? '阅读顺序为证据收益自适应。' : ''}${input.review === 'off' ? '未启用反方复审（对照设置）。' : input.review === 'on' ? '正向结论经反方复审。' : ''}</p>
    ${group(rules, escape)}
    <p>网络请求 ${count(stats.http)} / ${count(input.httpBudget)} 次，缓存命中 ${count(stats.hits)} 次，模型调用 ${count(stats.calls)} / ${count(input.modelBudget)} 次。模型为 ${escape(run.model || '未记录')}。</p>
    ${
      pool.length
        ? `<details open><summary>候选发表记录与筛选依据（${pool.length}）</summary>
      <table><thead><tr><th>年份</th><th>题名</th><th>被引</th><th>筛选</th></tr></thead>
      <tbody>${pool.map((p) => `<tr><td>${escape(p.year)}</td><td>${p.doi ? link('https://doi.org/' + p.doi, plainTitle(p.title)) : escape(plainTitle(p.title))}</td><td>${count(p.count)}</td><td><b>${p.selected ? '入选' : '未选'}</b>　${escape(p.reason)}</td></tr>`).join('')}</tbody></table>
    </details>`
        : ''
    }
    <h3>解读边界</h3>
    <p>仅统计本次核查的引用关系。同一后续论文引用多篇代表作时，按代表作分别计数。同一关系中的多处引用或多个标签只计一次。已判定包括支持和过滤，用途未知单列。</p>
    <p><b>“知名学者正向引用”判定：</b>同时满足两项条件才计入：① 这篇后续论文被判定为<b>支持</b>（方法采用、工作扩展、数据复用或明确正面评价）；② 作者中至少一人经姓名与 OpenAlex 机构交叉核实为名录学者（当前接入 ACL Fellow，可继续扩展其他荣誉名录）。这是<b>论文层面</b>的判定；若名录学者为第一、通讯或末位作者会单独标明，但共同署名或论文中的评价仍不能自动等同于该学者个人作出显性评价；名单未命中也不代表没有荣誉。</p>
    <p>数据复用只支持资源层面的结论。共同署名与机构信息无法证明个人评价或机构认可。名录覆盖有限，未匹配不代表没有相关荣誉。索引缺漏、版本差异和正文解析误差均可能影响判断，短引与页码供复核。</p>
    ${issues.length ? '<h3>本次运行限制</h3>' + group(issues, escape) : ''}
    ${
      events.length
        ? `<details><summary>过程记录（${events.length}）</summary>${group(
            events,
            (event) =>
              `<span class="meta">${escape(event.time)}　${escape(event.stage)}</span><br><b>${escape(event.action)}</b>　${escape(event.detail)} ${event.url ? link(event.url, '来源') : ''}`,
          )}</details>`
        : ''
    }
  </section>`
}

export function renderReport(run) {
  const { input = {}, works = [], stats = {}, evidence = [] } = run
  const title = escape(input.name || input.english || '学者') + '的学术影响力调研'
  const state =
    {
      completed: '已完成',
      partial: '部分完成',
      failed: '运行失败',
      cancelled: '已取消',
      running: '运行中',
    }[run.status] || '状态未记录'
  const rows = evidence.map((item, index) => ({ ...item, index }))
  const metrics = [
    ['代表作', works.length],
    ['引文去重后', stats.unique],
    ['已判定', stats.checked],
    ['支持', stats.supported],
    ['过滤', stats.filtered],
    ['未知', stats.unknown],
    ['知名学者正向', rows.filter((item) => assessNotableCitation(item)).length],
  ]
  return `<!doctype html>
<html lang="zh-CN"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <title>${title}</title><style>${style}</style>
</head><body><main id="top">
  <header><div class="mast"><b>CITELENS　/　引文调研</b><span>${escape(state)}${run.replayOf ? '　离线回放（取自归档 ' + escape(run.replayOf) + '，未联网、未调用模型）' : ''}</span></div>
    <h1>${title}</h1>
    <p class="meta">${escape(input.institution)}　${escape(dateTime(run.createdAt))}（北京时间）</p>
    <dl>${metrics.map(([label, value]) => `<div><dt>${label}</dt><dd>${count(value)}</dd></div>`).join('')}</dl>
    <p>本次从 ${count(stats.found)} 条后续引文记录中筛得 ${count(stats.eligible)} 条候选，纳入核查 ${rows.length} 条。各项合计按引用关系计数，结论限于下列证据。</p>
    <nav><a href="#summary">01　代表作与发现</a><a href="#evidence">02　证据索引</a>${run.yield?.tracked ? '<a href="#decisions">03　阅读决策与收益</a><a href="#scope">04　范围与局限</a>' : '<a href="#scope">03　范围与局限</a>'}</nav>
  </header>
  <section id="summary"><h2><small>01</small> 代表作与发现</h2>
    ${
      works
        .map((work, i) =>
          summarize(
            work,
            i,
            rows.filter((item) => item.target === work.doi),
          ),
        )
        .join('') || '<p>未选定代表作，无法形成影响力判断。</p>'
    }
  </section>
  <section id="evidence"><h2><small>02</small> 证据索引</h2>
    ${rows.map((item) => evidenceCard(item, works)).join('') || '<p>没有可展示的核查记录。</p>'}
  </section>
  ${yieldSection(run)}
  ${methods(run)}
  <footer><a href="#top">返回页首 ↑</a><span>运行编号　${escape(run.id)}</span></footer>
</main></body></html>`
}

const style = `
:root{--ink:#19342d;--accent:#006148;--line:#d8dfd6;--gray:#576b63;--serif:Georgia,"Songti SC","Noto Serif CJK SC",SimSun,serif}
*{box-sizing:border-box}
body{margin:0;background:#f9f8f2;color:var(--ink);font:16px/1.85 system-ui,"Microsoft YaHei",sans-serif;overflow-wrap:anywhere}
main{max-width:950px;margin:auto;padding:clamp(18px,6vw,70px)}
header{border-top:5px solid var(--ink);padding-top:18px}
.mast,footer,nav{display:flex;flex-wrap:wrap;gap:12px 24px;align-items:center;justify-content:space-between;font-size:14px}
.mast b{letter-spacing:.14em}
h1,h2,h3,dd{font-family:var(--serif);line-height:1.35;text-wrap:pretty}
h1{font-size:clamp(30px,5vw,46px);margin:36px 0 14px}h2{font-size:28px;margin:64px 0 0;padding-bottom:16px;border-bottom:2px solid}
h3{font-size:23px;margin:12px 0}small{font:italic 22px Georgia;color:var(--accent);margin-right:12px}
a,summary{color:var(--accent);text-decoration-thickness:1px;text-underline-offset:4px}
a:hover,summary:hover{color:#914105}
h3 a{color:inherit;text-decoration:none}h3 a:hover{text-decoration:underline}
nav{justify-content:flex-start;margin-top:26px}nav a,.ref{font-size:14px;font-weight:600;white-space:nowrap}
dl{display:grid;grid-template-columns:repeat(7,1fr);gap:16px;margin:30px 0 18px;background:var(--ink);color:#fff;padding:24px}
dt{font-size:14px;color:#dae5da}dd{font-size:32px;margin:2px 0 0;font-variant-numeric:lining-nums}
.notable-note{margin:14px 0;padding:12px 16px;background:#fbf3df;border-left:3px solid #b88125;border-radius:4px;line-height:1.7}
article{padding:28px 0;border-bottom:1px solid var(--line)}
article:target{box-shadow:-5px 0 #bf8f3e;padding-left:16px}
p{margin:12px 0}.small,.meta,.muted,footer{color:var(--gray);font-size:14px}.meta b{color:var(--ink);font-size:16px}
.coverage,.identity{font-size:14px;border-left:2px solid #96ac9d;padding-left:14px}
.finding{background:#ebf0e7;border-left:3px solid var(--accent);padding:12px 16px}
.profile{font-size:14px;background:#f1efe4;padding:10px 14px;border-left:3px solid #bf8f3e}
.review{font-size:14px;padding:8px 14px;border-left:3px solid var(--accent);background:#eef3ec}
.review[data-verdict="reject"],.review[data-verdict="doubt"]{border-left-color:#b4530a;background:#fbf1dd}
.review[data-verdict="narrow"]{border-left-color:#bf8f3e;background:#f7f1e0}
.yield td:first-child{white-space:normal}.yield td:nth-child(n+2),.yield th:nth-child(n+2){text-align:right;width:auto;font-variant-numeric:tabular-nums}
.identity{color:#42574d}.identity p{margin:6px 0}.identity li{margin:4px 0}
.badge{padding:3px 7px;border-radius:3px;background:#e2e6e5;color:var(--ink);font-weight:600}
.badge[data-kind="支持"]{background:#d3e9d9;color:#125038}.badge[data-kind="未知"]{background:#f7e9cc;color:#764409}
blockquote{margin:18px 0;padding:16px 22px;background:#ebeee4;border-left:3px solid var(--accent);font:18px/1.6 var(--serif)}
mark{background:#ffe69c;color:inherit}details{margin:12px 0;font-size:14px}details p[lang]{font:17px/1.6 var(--serif)}
summary{cursor:pointer;font-weight:600}ul{padding-left:1.2em}li{margin:12px 0}li::marker{color:var(--accent)}
table{border-collapse:collapse;width:100%;margin-top:10px;font-size:14px;line-height:1.6}td,th{padding:10px 6px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
td:first-child,th{white-space:nowrap}td:nth-child(2){width:45%}
footer{border-top:1px solid var(--ink);padding-top:16px;margin-top:50px}
@media(max-width:620px){dl{grid-template-columns:repeat(3,1fr);padding:14px;gap:8px}nav{gap:8px 14px}td,th{padding:6px 3px;font-size:12px}td:nth-child(2){width:35%}h2{font-size:24px}}
@media print{
  @page{margin:17mm}
  body{background:white;font-size:10.5pt}main{padding:0;max-width:none}
  nav,footer a,details:not([open]){display:none}
  h1,h2,h3,.meta{break-after:avoid}blockquote,tr,dl,li{break-inside:avoid}
  h1{font-size:24pt}h2{font-size:18pt;margin-top:24pt}h3{font-size:14pt}blockquote{font-size:12pt}
  article{padding:14px 0}article:target{padding-left:0;box-shadow:none}
  dl{grid-template-columns:repeat(7,1fr);background:white;border-block:1px solid;color:inherit;padding:12px 0}
  dt,a{color:inherit}dd{font-size:20pt}a{text-decoration:none}p{orphans:3;widows:3}
}
`
