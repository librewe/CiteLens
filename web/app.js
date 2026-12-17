'use strict'
const $ = (id) => document.getElementById(id)
const x = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const cleanTitle = (value) => {
  let text = String(value ?? '')
  for (let i = 0; i < 6; i++) {
    const next = text.replace(
      /\\(?:textrm|textnormal|text|mathrm|mathit|mathbf|mathsf|mathtt|emph|textit|textbf|operatorname|mbox|url)\s*\{([^{}]*)\}/g,
      '$1',
    )
    if (next === text) break
    text = next
  }
  return text
    .replace(/[_^{}$]/g, ' ')
    .replace(/\s+([,.;:!?\])])/g, '$1')
    .replace(/([([{])\s+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}
const icon = (i, s = 17) => `<i data-lucide="${i}" width="${s}" height="${s}" stroke-width="1.8"></i>`
const draw = () => window.lucide?.createIcons()
const positiveImpactTags = ['方法采用', '工作扩展', '数据复用', '正面评价']
const notableCitation = (e) => {
  const scholars = (e.people ?? []).filter((person) => person.confidence === 'verified')
  const tags = (e.tags ?? []).filter((tag) => positiveImpactTags.includes(tag))
  if (e.status !== '支持' || !scholars.length || !tags.length) return null
  const lead = scholars.some(
    (person) => person.corresponding || ['first', 'last'].includes(person.authorPosition),
  )
  return { level: lead ? 'lead' : 'other', scholars, tags }
}
const authorshipLabel = (person) => {
  if (person.corresponding && person.authorPosition === 'first') return '第一作者兼通讯作者'
  if (person.corresponding && person.authorPosition === 'last') return '末位作者兼通讯作者'
  if (person.corresponding) return '通讯作者'
  if (person.authorPosition === 'first') return '第一作者'
  if (person.authorPosition === 'last') return '末位作者'
  if (person.authorPosition === 'middle') return '共同署名作者'
  return ''
}
const statuses = {
  running: '探索中',
  completed: '已完成',
  failed: '未完成',
  partial: '部分完成',
  cancelled: '已停止',
  interrupted: '已中断',
}
const date = (v, clock = false) =>
  new Date(v)
    .toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' })
    .slice(0, clock ? 16 : 10)
    .replaceAll('-', '.')
const link = (url, text, cls = '') =>
  /^https?:\/\/|^\/api\//.test(url)
    ? `<a href="${x(url)}" target="_blank" rel="noopener" class="${cls}">${text}${icon('arrow-up-right', 14)}</a>`
    : text
const action = (id, label, ico, cls = '') =>
  `<button type="button" data-act="${x(id)}" class="${cls}">${ico ? icon(ico) : ''}${label}</button>`
let index,
  run,
  view = 'evidence',
  filter = '全部',
  work = '',
  query = '',
  timer,
  epoch = 0
const layerNames = {
  use: '实质使用线索',
  result: '结果对比线索',
  blind: '索引无语境',
  survey: '综述类论文',
  background: '仅背景线索',
}
const channelNames = { prestige: '声望席位', yield: '收益席位' }
const channelHints = { prestige: '谁在引用：名录线索与被引量', yield: '怎么引用：按预期证据收益' }
const typeNames = {
  method: '方法或模型',
  dataset: '数据集',
  benchmark: '评测基准',
  tool: '工具或系统',
  finding: '实证发现',
  survey: '综述',
}
const reviewNames = { uphold: '复审维持', narrow: '复审收窄', reject: '复审改判', doubt: '复审存疑' }
const agentic = () => run.events.some((e) => e.decision) || run.evidence.some((e) => e.channel)
// Reads and outcomes of a group of evidence records.
const tallyOf = (list) => ({
  read: list.length,
  hit: list.filter((e) => e.status === '支持').length,
  miss: list.filter((e) => e.status === '过滤').length,
  none: list.filter((e) => e.status !== '支持' && e.status !== '过滤').length,
})
const meter = (t, most) =>
  `<div class="meter" style="width:${most ? Math.max(4, Math.round((100 * t.read) / most)) : 0}%">${[
    ['hit', t.hit],
    ['miss', t.miss],
    ['none', t.none],
  ]
    .map(([k, n]) => (n ? `<i class="${k}" style="flex:${n}"></i>` : ''))
    .join('')}</div>`
const hitRate = (t) => (t.hit + t.miss ? Math.round((100 * t.hit) / (t.hit + t.miss)) + '%' : '—')
const dialog = $('dialog')
let toastTimer
function toast(msg) {
  $('toast').textContent = msg
  $('toast').classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), 3800)
}
async function api(path = '', body) {
  const r = await fetch(
    '/api/runs' + path,
    body
      ? {
          method: 'POST',
          body: JSON.stringify(body),
          headers: { 'Content-Type': 'application/json', 'X-Citelens': 'local' },
        }
      : {},
  )
  const data = await r.json()
  if (!r.ok) throw Error(data.error)
  return data
}
const file = (f) => '/api/runs/' + run.id + '/' + f
function reset() {
  view = 'evidence'
  filter = '全部'
  query = ''
  work = ''
}
async function boot(id) {
  clearTimeout(timer)
  const seq = ++epoch
  const info = await api()
  id = info.list.find((i) => i.id === (id || location.hash.slice(1)))?.id || info.list[0]?.id
  const item = id ? await api('/' + id) : null
  if (seq !== epoch) return
  index = info
  run = item
  if (id) history.replaceState(null, '', '#' + id)
  render()
  if (info.active) timer = setTimeout(() => boot(id).catch((e) => toast(e.message)), 2500)
}
function side() {
  return `<div class="brand"><img src="/mark.svg" width="34" alt="">引迹<span>CiteLens</span></div>
  ${action('new', '新建探索', 'plus', 'new primary')}
  <div class="recents">${icon('history', 16)}探索历史 <b>${index.list.length}</b></div>
  <div class="history">${index.list.map((i) => action('open:' + i.id, `<div><strong>${x(i.name)}<small>${x(i.focus || '学术引用')}</small></strong><span>${date(i.createdAt, true).slice(5)} · ${i.status === 'completed' ? i.total + ' 篇后续论文' : statuses[i.status]}</span></div>`, 'book-open', i.id === run?.id ? 'current' : '')).join('') || '<p>还没有探索记录</p>'}</div>
  <div class="bottom">${action('guide', '使用说明', 'circle-help')}<div class="model"><i class="dot ${index.ready ? '' : 'off'}"></i>${x(index.model || 'deepseek-flash')} <span>${index.ready ? '已配置' : '未配置'}</span></div></div>`
}
function render() {
  $('side').innerHTML = side()
  const current = document.activeElement?.id === 'search'
  const caret = current ? $('search').selectionStart : 0
  const active = run?.status === 'running'
  const menu =
    '<button data-act="menu" class="menu" aria-label="打开探索历史">' + icon('menu') + '</button>'
  if (!run) {
    $('main').innerHTML =
      `${menu}<div class="empty"><img alt="" src="/mark.svg" width="62"><h1>追踪一篇论文，读懂一次引用。</h1>${action('new', '新建探索', 'plus', 'primary')}</div>`
    draw()
    return
  }
  const s = run.stats,
    i = run.input
  const tabs = [
    ['evidence', '证据库', 'library'],
    ['works', '代表作筛选', 'book-marked'],
    ['trace', '探索过程', 'route'],
  ]
  if (agentic()) tabs.splice(1, 0, ['agent', '阅读决策', 'brain-circuit'])
  else if (view === 'agent') view = 'evidence'

  const names = new Set(
    run.evidence.flatMap((e) => e.people.filter((p) => p.confidence === 'verified').map((p) => p.name)),
  )
  $('main').innerHTML =
    `<header><div>${menu}${icon('panel-left', 18)}<span>探索历史</span>${icon('chevron-right', 14)}<strong>${x(i.name)}的引用调研</strong></div>
    <div>${active ? action('cancel', '停止探索', 'square', 'outline') : action('reuse', '沿用配置', 'copy', 'quiet')}
    ${!active && run.status !== 'failed' ? link(file('report.html'), '调研报告', 'outline') : ''}
    ${!active ? action('export', '导出', 'download', 'primary') : ''}</div></header>
    <div class="wrap"><section class="intro"><div><div class="title"><h1>${x(i.name)}</h1><span class="status ${run.status}"><i class="dot"></i>${statuses[run.status]}</span>${run.replayOf ? `<span class="status replay" title="候选、定位与判读取自归档 ${x(run.replayOf)}，未联网、未调用模型"><i class="dot"></i>离线回放</span>` : ''}</div>
    <p>${x(i.institution === 'Shanghai Jiao Tong University' ? '上海交通大学' : i.institution)} <em></em> ${x(i.english)} <em></em> ${i.from}–${i.to} 年发表</p></div>
    ${action('settings', date(run.createdAt, true) + ' · 调研范围', 'sliders-horizontal', 'quiet')}</section>
    <section class="hero"><canvas id="field" aria-hidden="true"></canvas>
      <div class="kicker">${icon('book-open', 16)}${run.works.length === 1 ? '入选代表作' : '代表作概览'}<b> / </b>${x(i.focus || '全部方向')}</div>
      ${run.works.length === 1 ? `<h2>${link(run.works[0].url, x(cleanTitle(run.works[0].title)))}</h2>` : `<h2>${run.works.length ? run.works.length + ' 篇代表作的引用调研' : active ? '正在梳理发表记录' : '尚未确认代表作'}</h2>`}
      <div class="meta">${run.works.length === 1 ? `${x(run.works[0].year)} · ${x(run.works[0].doi.split('/').pop().split('.')[1]?.split('-')[0].toUpperCase())} <em></em> ${x(run.works[0].role)} <em></em> ` : ''}后续文献截至 ${i.until} 年</div>
      ${run.works.length > 1 ? `<div class="hero-works">${run.works.map((w, j) => `<button type="button" data-act="pickwork:${j}"><span>${String(j + 1).padStart(2, '0')}</span><strong>${x(cleanTitle(w.title))}</strong><small>${x(w.year)} · ${x(w.role)} · 被引 ${x(w.count)}</small></button>`).join('')}</div>` : ''}
    </section>
    <div class="metrics">${[
      ['检索引文', s.found, 'scan-search', 'trace'],
      ['纳入核查', run.evidence.length, 'files', '全部'],
      ['正向证据', s.supported, 'circle-check-big', '支持'],
      ['已过滤', s.filtered, 'list-filter', '过滤'],
      ['用途未知', s.unknown, 'circle-dashed', '未知'],
      ['知名学者正向', run.evidence.filter((e) => notableCitation(e)).length, 'award', '知名学者正向'],
    ]
      .map(
        ([label, count, ic, d], n) =>
          `<button class="metric m${n}" data-act="${d === 'trace' ? 'tab:trace' : 'filter:' + d}"><span>${icon(ic, 16)}${label}</span><strong>${count}</strong></button>`,
      )
      .join('')}</div>
    ${active ? `<div class="notice"><span class="dot"></span>${x(run.events.at(-1)?.detail)} · 模型调用 ${s.calls}/${i.modelBudget}</div>` : ''}
    ${run.issues.length ? `<details class="notice" ${!run.evidence.length ? 'open' : ''}><summary>查看 ${run.issues.length} 项覆盖限制</summary>${run.issues.map((v) => `<p>${x(v)}</p>`).join('')}</details>` : ''}
    <nav>${tabs.map(([k, label, ic]) => action('tab:' + k, label + (k === 'evidence' ? ' <small>' + run.evidence.length + '</small>' : ''), ic, k === view ? 'active' : '')).join('')}</nav>
    ${view === 'evidence' ? evidence() : view === 'works' ? selection() : view === 'agent' ? agent() : trace()}
    <footer>每篇代表作与后续论文的组合仅计一次 · ${names.size} 位名录身份已核实 · 实质性判断以原文为准</footer></div>`
  draw()
  landscape()
  if (current && $('search')) {
    $('search').focus()
    $('search').setSelectionRange(caret, caret)
  }
}
function chips(e) {
  return (
    e.tags
      .map(
        (t) =>
          `<span class="tag ${e.status === '支持' ? 'green' : e.status === '未知' ? 'orange' : ''}">${x(t)}</span>`,
      )
      .join('') +
    (reviewNames[e.review?.verdict]
      ? `<span class="tag review ${x(e.review.verdict)}">${x(reviewNames[e.review.verdict])}</span>`
      : '')
  )
}
function evidence() {
  return `<div class="tools"><div class="filters">${['全部', '支持', '过滤', '未知', '身份线索', '知名学者正向'].map((k, j) => action('filter:' + k, ['全部', '正向', '过滤', '未知', '身份线索', '知名学者正向'][j], null, filter === k ? 'selected' : '')).join('')}</div>
    ${run.works.length > 1 ? `<select id="work"><option value="">所有代表作</option>${run.works.map((w, j) => `<option ${w.doi === work ? 'selected' : ''} value="${x(w.doi)}">${j + 1} · ${x(cleanTitle(w.title).slice(0, 28))}</option>`).join('')}</select>` : ''}
    <label class="search" aria-label="搜索论文或作者">${icon('search', 16)}<input id="search" type="search" placeholder="搜索论文、作者或原文" value="${x(query)}"></label></div>
    <div id="rows">${rows()}</div>`
}
function rows() {
  const list = run.evidence.filter(
    (e) =>
      (!work || e.target === work) &&
      (filter === '全部' ||
        (filter === '身份线索'
          ? e.people.length
          : filter === '知名学者正向'
            ? notableCitation(e)
            : e.status === filter)) &&
      [e.id, e.title, e.reason, e.quote, ...e.tags, ...e.authors.map((a) => a.name), ...e.institutions]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  return list.length
    ? `<div class="table"><div class="row heading"><span>编号</span><span>后续论文</span><span>引用性质</span><span>原文定位</span></div>
  ${list
    .map(
      (
        e,
      ) => `<button class="row paper" data-act="detail:${e.id}"><span class="eid">${e.id}</span><span class="paperinfo"><strong>${x(cleanTitle(e.title))}</strong>
    <span class="by">${x(e.authors[0]?.name)}${e.authors.length > 1 ? ' et al.' : ''} · ${x(e.year)}${e.people.length ? ` <b>${icon('badge-check', 14)}${x(e.people[0].name)} · ${e.people[0].confidence === 'verified' ? 'ACL Fellow ' + e.people[0].year : '同名待核'}</b>` : ''}${e.scholars?.length ? ` <b>${icon('trending-up', 14)}${x(e.scholars[0].name)} · h 指数 ${x(e.scholars[0].h)}</b>` : ''}${e.channel ? ` <span class="why">${x(channelNames[e.channel])} · ${x(layerNames[e.stratum] ?? '')}${e.round > 1 ? ' · 补查' : ''}</span>` : ''}</span></span>
    <span class="tags">${chips(e)}${notableCitation(e) ? `<span class="tag notable">${icon('award', 13)}知名学者正向</span>` : ''}</span><span class="loc">${e.page ? icon('file-text', 15) + ' p. ' + e.page : '—'}</span>${icon('chevron-right', 16)}</button>`,
    )
    .join('')}</div>`
    : `<div class="blank">${icon('search-x', 28)}${run.evidence.length ? '没有符合当前条件的记录' : '暂无证据记录'}${run.evidence.length ? action('clear', '重置筛选') : ''}</div>`
}
function selection() {
  return `<section class="section"><h3>发表记录 · ${run.pool.length}</h3><p>${x(run.rules[0])}</p><p>${x(run.rules[1])}</p>
  ${[...run.pool]
    .sort((a, b) => Number(b.selected) - Number(a.selected))
    .map(
      (w) =>
        `<div class="record"><span class="tag ${w.selected ? 'green' : ''}">${w.selected ? '入选' : '未入选'}</span><div>${link(w.url, x(cleanTitle(w.title)))}<p>${w.year} · ${x(w.reason)} ${w.identityUrl ? link(w.identityUrl, '核对署名') : ''}</p>${profileChips(run.works.find((v) => v.doi && v.doi === w.doi))}</div></div>`,
    )
    .join('')}</section>`
}
function profileChips(w) {
  const p = w?.profile
  if (!p) return ''
  return `<p class="profile">${(p.types ?? []).map((t) => `<span class="tag gold">${x(typeNames[t] ?? t)}</span>`).join('')}${(p.names ?? []).map((n) => `<span class="tag">${x(n)}</span>`).join('')}${w.direction ? `<span class="tag">${x(w.direction)}</span>` : ''} ${x(p.contribution)}${p.expect?.length ? ' <small>预期实质引用：' + x(p.expect.join('、')) + '</small>' : ''}</p>`
}
function decisionCard(v) {
  const id = v.decision.subject
  return `<div class="decision"><div class="dhead"><span class="tag gold">${x(v.stage)}</span><b>${x(v.action)}</b>${id ? (run.evidence.some((e) => e.id === id) ? action('detail:' + id, id, null, 'eidlink') : `<span class="subject">${x(id)}</span>`) : ''}<time>${date(v.time, true).slice(-5)}</time></div>
    <p><span class="lbl">依据</span>${x(v.decision.trigger)}</p><p><span class="lbl">决定</span>${x(v.decision.choice)}</p></div>`
}
function agent() {
  const tracked = run.evidence.filter((e) => e.channel),
    decisions = run.events.filter((e) => e.decision),
    channels = Object.keys(channelNames).map((k) => [k, tallyOf(tracked.filter((e) => e.channel === k))]),
    layers = Object.keys(layerNames)
      .map((k) => [k, tallyOf(tracked.filter((e) => e.stratum === k))])
      .filter(([, t]) => t.read),
    most = Math.max(1, ...layers.map(([, t]) => t.read)),
    reviews = run.evidence.filter((e) => e.review && reviewNames[e.review.verdict]),
    kinds = [...new Set(decisions.map((e) => e.action))]
  return `<section class="section agent">
  <h3>把阅读预算花在哪里</h3>
  <p>按被引量排序读到的，多是只在相关工作里提一句的高被引论文。这里把“谁在引用”和“怎么引用”分成两条通道：声望席位照旧看名录线索与被引量；收益席位在读全文之前，先用引文索引给出的引用语境与意图把候选分层，优先读更可能给出正向证据的层，并用每次判读结果更新预期。</p>
  ${
    tracked.length
      ? `<div class="channels">${channels
          .map(
            ([k, t]) =>
              `<div class="channel ${k}"><span>${x(channelNames[k])}</span><small>${x(channelHints[k])}</small><strong>${t.hit}<i> / ${t.read}</i></strong><small>正向证据 / 已读 · 支持率 ${hitRate(t)}</small></div>`,
          )
          .join(
            '',
          )}<div class="channel plain"><span>反方复审</span><small>只复审正向结论</small><strong>${reviews.length}<i> 条</i></strong><small>${
          ['uphold', 'narrow', 'reject', 'doubt']
            .map((k) => [k, reviews.filter((e) => e.review.verdict === k).length])
            .filter(([, n]) => n)
            .map(([k, n]) => reviewNames[k].slice(2) + ' ' + n)
            .join(' · ') || '本次没有需要复审的正向结论'
        }</small></div></div>
  <h3>各层的实际收益</h3>
  <div class="layers">${layers.map(([k, t]) => `<div class="layer"><span>${x(layerNames[k])}</span>${meter(t, most)}<b>支持 ${t.hit} / 已读 ${t.read}</b></div>`).join('')}</div>
  <p class="legend"><i class="hit"></i>支持 <i class="miss"></i>过滤 <i class="none"></i>未知　分层只决定读哪些论文，不作为引用性质的证据。</p>`
      : ''
  }
  <h3>逐篇阅读过程</h3>
  ${run.works
    .map((w, j) => {
      const list = tracked.filter((e) => e.target === w.doi),
        t = tallyOf(list),
        sizes = Object.entries(w.layers ?? {})
      return `<div class="workplan"><div class="whead"><span>${String(j + 1).padStart(2, '0')}</span>${action('pickwork:' + j, x(cleanTitle(w.title)), null, 'wtitle')}<b>${t.hit} 条正向 / 读 ${t.read} 篇</b></div>
      ${profileChips(w)}
      ${sizes.length ? `<p class="sizes">候选分层　${sizes.map(([k, n]) => `${x(layerNames[k] ?? k)} <b>${list.filter((e) => e.stratum === k).length}</b>/${x(n)}`).join('　')}　<small>已读/候选</small></p>` : ''}
      ${w.reading ? `<p class="stop">${icon('octagon-pause', 14)} 共 ${x(w.reading.rounds)} 轮。${x(w.reading.stop || '首批读完')}</p>` : ''}</div>`
    })
    .join('')}
  <h3>决策记录 · ${decisions.length}</h3>
  <p class="kinds">${kinds.map((k) => `<span class="tag">${x(k)} ${decisions.filter((e) => e.action === k).length}</span>`).join('')}</p>
  ${decisions.map(decisionCard).join('') || '<p>本次运行没有记录决策。</p>'}
  </section>`
}
function trace() {
  return `<div class="section"><h3>筛选路径</h3><div class="path">${['引文记录', '合并版本', '满足范围', '纳入核查'].map((v, j) => `<span>${v} <strong>${[run.stats.found, run.stats.unique, run.stats.eligible, run.evidence.length][j]}</strong></span>`).join(icon('arrow-right', 16))}</div>
  ${run.rules
    .slice(2)
    .map((v) => `<p>${x(v)}</p>`)
    .join('')}
  <h3>决策与记录</h3><label><input type="checkbox" id="network"> 显示网络与缓存记录</label>
  <div class="timeline">${run.events.map((v) => `<div class="step ${v.stage === '检索' ? 'network' : ''} ${v.decision ? 'decided' : ''}"><time>${date(v.time, true).slice(-5)}</time><div><b>${x(v.action)}</b> ${link(v.url, v.url ? '来源' : '')}${v.decision ? `<p>${v.decision.subject ? x(v.decision.subject) + ' · ' : ''}<span class="lbl">依据</span>${x(v.decision.trigger)}</p><p><span class="lbl">决定</span>${x(v.decision.choice)}</p>` : `<p>${x(v.detail)}</p>`}</div></div>`).join('')}</div></div>`
}
let resize
function landscape() {
  resize?.disconnect()
  const c = $('field')
  if (!c) return
  function paint() {
    const d = Math.min(2, window.devicePixelRatio || 1),
      w = c.clientWidth,
      h = c.clientHeight
    c.width = w * d
    c.height = h * d
    const ctx = c.getContext('2d')
    ctx.scale(d, d)
    for (let j = 0; j < 68; j++) {
      const v = j / 67
      ctx.beginPath()
      for (let k = 0; k <= 210; k++) {
        const u = k / 210
        const y =
          h *
          (0.79 +
            0.52 * v -
            0.62 * Math.exp(-((u - 0.56 - 0.29 * v) ** 2) / 0.028) -
            0.26 * Math.sin(u * 6.7 - v * 3.5 + 1.1) -
            0.21 * u)
        ctx.lineTo(u * w, y)
      }
      ctx.strokeStyle = 'rgba(173,243,194,' + (0.55 - v * 0.37) + ')'
      ctx.lineWidth = 0.72
      ctx.stroke()
    }
  }
  resize = new ResizeObserver(paint)
  resize.observe(c)
  paint()
}
function show(title, html, kind = '') {
  dialog.className = kind
  dialog.innerHTML = `<div class="bar"><h3>${title}</h3>${action('close', '关闭', 'x', 'icon')}</div><div class="inner">${html}</div>`
  if (!dialog.open) dialog.showModal()
  dialog.scrollTop = 0
  draw()
}
function highlight(context, part) {
  const j = context.indexOf(part)
  return j < 0
    ? x(context)
    : x(context.slice(0, j)) + '<mark>' + x(part) + '</mark>' + x(context.slice(j + part.length))
}
function detail(id) {
  const e = run.evidence.find((v) => v.id === id),
    w = run.works.find((w) => w.doi === e.target),
    notable = notableCitation(e)
  const decisions = run.events.filter(
    (a) => a.detail.startsWith(id + ' · ') && (a.stage === '判读' || a.decision),
  )
  show(
    '证据详情　' + id,
    `<div class="tags">${chips(e)}</div>
  <h2>${link(e.url, x(cleanTitle(e.title)))}</h2><p>${e.year} · ${x(e.authors.map((a) => a.name).join(', '))}</p>
  <div class="target">${icon('corner-down-right', 16)} 引用了 ${link(w.url, x(cleanTitle(w.title)))}</div>
  <h4>判断依据</h4><p class="reason">${x(e.reason)}</p>
  ${reviewNames[e.review?.verdict] ? `<div class="reviewbox ${x(e.review.verdict)}"><b>${icon('scale', 15)} 反方${x(reviewNames[e.review.verdict])}</b><p>${x(e.review.reason)}</p>${e.review.before ? `<p>初判标签：${x(e.review.before.join('、'))} → 现为：${x(e.tags.join('、'))}</p>` : ''}</div>` : ''}
  ${e.channel ? `<h4>为什么读这篇</h4><p>${x(channelNames[e.channel])} · ${x(layerNames[e.stratum] ?? '')}${e.round > 1 ? ' · 补查第 ' + x(e.round) + ' 轮' : ''}</p><p>${x(e.triage?.why)}</p>${e.triage?.signals?.length ? `<p class="signals">${e.triage.signals.map((v) => `<span class="tag">${x(v)}</span>`).join('')}</p>` : ''}` : ''}
  ${
    notable
      ? `<div class="notable-box"><h4>知名学者正向引用（论文层面）</h4><p>${notable.scholars.map((p) => `<strong>${x(p.name)}</strong>（${x(p.honor || 'ACL Fellow')}${p.year ? ' · ' + x(p.year) : ''}${authorshipLabel(p) ? ' · ' + x(authorshipLabel(p)) : ''}）`).join('、')}。该论文被判定为 ${x(notable.tags.join('、'))}，作者含经姓名与 OpenAlex 机构交叉核实的 ACL Fellow。${notable.level === 'lead' ? '其中至少一位为该论文第一、通讯或末位作者。' : '现有记录未将其标为第一、通讯或末位作者，只按论文层面的共同署名线索呈现。'}这不等于该学者个人给出显性评价。</p></div>`
      : ''
  }
  ${
    e.context
      ? `<h4>原文语境 ${link(e.pdf + '#page=' + e.page, '打开 PDF · p. ' + e.page)}</h4>
  <blockquote>${highlight(e.context, e.quote || e.marker)}</blockquote>
  <p>${x(e.version)} · PDF 第 ${e.page} 页 · ${x(e.section)}</p>
  <details><summary>书目匹配与其他语境</summary><p>${x(e.reference)}</p>${e.windows
    .filter((v) => !e.context.includes(v.context))
    .map(
      (v) =>
        `<blockquote>${highlight(v.context, v.marker)}</blockquote>${link(e.pdf + '#page=' + v.page, 'p. ' + v.page)}`,
    )
    .join('')}</details>`
      : ''
  }
  <h4>署名与学术身份 ${e.identityUrl ? link(e.identityUrl, '机构来源') : ''}</h4>
  <p>${x(e.institutions.join(' · ') || e.identityIssue || '缺少可核实的机构信息')}</p>
  ${e.people.map((p) => `<p><strong>${x(p.name)} · ${p.confidence === 'verified' ? '已交叉核实' : '同名待核'}</strong> ${link(p.source, '名录')}<br>${x(p.detail)}${p.year > e.year ? '（入选晚于论文索引年份）' : ''}<br>${x(p.basis)}</p>`).join('') || '<p>本次名录未命中，不能据此判断作者的学术声望。</p>'}
  ${(e.scholars ?? []).map((p) => `<p><strong>${x(p.name)} · 高被引学者线索</strong> ${link(p.source, 'OpenAlex 档案')}<br>h 指数 ${x(p.h)}，累计被引 ${x(p.cited)}。按作者 ID 查得，只作线索，不等同于名录荣誉。${x(p.caution)}</p>`).join('')}
  ${e.overlap.length ? `<p>与代表作有同名署名 · ${x(e.overlap.join('、'))}</p>` : ''}
  <p>共同署名不能推断个人对论文的评价。</p>
  <details><summary>核查过程与版本</summary>${e.attempts.map((a) => `<p>${link(a.pdf, x(a.version))} · ${x(a.reason)}<br><code>${x(a.sha256)}</code></p>`).join('')}${decisions.map((a) => `<p><b>${x(a.action)}</b> · ${x(a.detail)}</p>`).join('')}</details>`,
    'drawer',
  )
}
function form(i, readonly = false) {
  // Records made before these options existed ran with the fixed order and no review.
  const legacy = { extra: 0, reading: readonly ? 'cited' : 'adaptive', review: readonly ? 'off' : 'on' }
  const field = (label, k, min, max) =>
    `<label>${label}<input name="${k}" ${min !== undefined ? `type="number" required min="${min}" max="${max}"` : `maxlength="200" ${['focus', 'coauthor', 'authorId', 'profile'].includes(k) ? '' : 'required'}`} value="${x(i[k] ?? legacy[k])}"></label>`
  const choice = (label, k, vs) =>
    `<label>${label}<select name="${k}">${vs.map(([value, v]) => `<option value="${value}" ${value === (i[k] ?? legacy[k]) ? 'selected' : ''}>${v}</option>`).join('')}</select></label>`
  const year = new Date().getFullYear()
  show(
    readonly ? '调研范围' : '新建探索',
    `<form id="setup"><fieldset ${readonly ? 'disabled' : ''}>
    <h4>学者信息</h4><div class="grid">${field('姓名', 'name')}${field('论文英文署名', 'english')}${field('机构英文名', 'institution')}${field('共同作者（可选）', 'coauthor')}</div>
    ${field('OpenAlex 作者 ID（可选；填写后优先，支持较早年份）', 'authorId')}
    ${field('ACL Anthology 作者页（无 OpenAlex ID 时可留空推断）', 'profile')}
    <h4>筛选规则</h4><div class="grid three">${field('发表起始年', 'from', 1900, year)}${field('发表结束年', 'to', 1900, year)}${field('被引截止年', 'until', 1900, year)}</div>
    <div class="grid">${field('标题包含（可选）', 'focus')}${choice('全文来源', 'source', [
      ['both', 'ACL 与 arXiv'],
      ['acl', '仅 ACL'],
    ])}
    ${choice('代表作排序', 'order', [
      ['lead', '第一或通讯作者优先'],
      ['cited', '按被引量降序'],
      ['coverage', '先覆盖研究方向'],
    ])}${field('代表作上限', 'works', 2, 8)}</div>
    <h4>阅读策略</h4><div class="grid three">${choice('阅读顺序', 'reading', [
      ['adaptive', '证据收益自适应'],
      ['cited', '固定排序（对照）'],
    ])}${choice('正向结论复审', 'review', [
      ['on', '反方复审'],
      ['off', '不复审（对照）'],
    ])}${field('证据不足时补查上限', 'extra', 0, 24)}</div>
    <h4>调用预算</h4><div class="grid three">${field('每篇首批核查数', 'limit', 1, 40)}${field('检索请求次数', 'httpBudget', 1, 1200)}${field('模型调用次数', 'modelBudget', 0, 300)}</div>
    </fieldset>
    ${
      readonly
        ? `<p>${run.stats.http} 次检索 · ${run.stats.hits} 次缓存 · ${run.stats.calls} 次模型调用</p>${run.rules.map((s) => `<p>${x(s)}</p>`).join('')}${action('reuse', '沿用配置', 'copy', 'primary')}`
        : `<p>${index.ready ? `公开论文题名与引文片段将发送至 ${x(index.provider || 'DeepSeek')}（${x(index.model || 'deepseek-flash')}）判读，按实际调用计费。` : '未配置密钥，只定位引文，不自动判读。'} 历史记录保存在本机。</p><p id="error"></p>
    <button class="primary" type="submit" ${index.active ? 'disabled' : ''}>${icon('play', 16)}${index.active ? '已有任务运行中' : '开始探索'}</button>`
    }</form>`,
  )
}
document.addEventListener('submit', async (event) => {
  event.preventDefault()
  const form = event.target
  const data = Object.fromEntries(new FormData(form))
  for (const k of form.querySelectorAll('input[type=number]')) data[k.name] = Number(k.value)
  const button = form.querySelector('[type=submit]')
  button.disabled = true
  try {
    const response = await api('', data)
    dialog.close()
    reset()
    await boot(response.id)
    scrollTo(0, 0)
  } catch (e) {
    button.disabled = false
    $('error').textContent = e.message
  }
})
document.addEventListener('input', (e) => {
  if (e.target.id === 'search') {
    query = e.target.value
    $('rows').innerHTML = rows()
    draw()
  }
  if (e.target.id === 'work') {
    work = e.target.value
    render()
  }
  if (e.target.name === 'english') e.target.form.elements.profile.value = ''
})
document.addEventListener('click', async (event) => {
  if (event.target === dialog && event.clientX < dialog.getBoundingClientRect().left) dialog.close()
  const btn = event.target.closest('[data-act]')
  if (event.target === $('veil') || btn) document.body.classList.remove('opened')
  if (!btn) return
  const [op, arg] = btn.dataset.act.split(':')
  try {
    if (op === 'menu') document.body.classList.add('opened')
    if (op === 'open') {
      reset()
      await boot(arg)
      scrollTo(0, 0)
    }
    if (op === 'close') dialog.close()
    if (op === 'new') form(index.defaults)
    if (op === 'reuse') form(run.input)
    if (op === 'settings') form(run.input, true)
    if (op === 'guide')
      show(
        '使用说明',
        `<h4>从历史开始</h4><p>选中探索记录，点击后续论文查看原文。绿色代表有具体正向用途。灰色记录保留了过滤理由。黄色表示证据不足。切换到探索过程可核对筛选数量与补查动作。</p><h4>阅读决策</h4><p>新任务默认按证据收益自适应阅读：读全文前先用引文索引的引用语境把候选分层，首批四分之一为声望席位（名录线索与被引量），其余为收益席位。首批读完后，正向证据不足且预期收益够高时自动补查，否则停止并写明依据。每条正向结论再由反方复审一次。“阅读决策”页列出各通道与各层的实际收益和全部决策记录；选择固定排序与不复审可做对照。</p><h4>新建探索</h4><p>使用英文署名和英文机构全称。请同步核对合作者和方向词。系统会先一次性筛选并锁定多篇代表作（至少 2 篇，默认 3 篇），再按代表作逐篇检索后续引文、核查正文并保存证据；若确认不足 2 篇会停止且不开始逐篇分析。填写 OpenAlex 作者 ID 时优先从 OpenAlex 读取作品，可覆盖非 ACL 论文和 2020 年之前的记录；代表作仍逐篇核对作者 ID、署名与机构，作者 ID 可能误合并，不能单独作为归属依据。未填作者 ID 时使用 ACL Anthology 作者页（2020 年起）。只核查晚于代表作发表年的后续论文。</p><h4>模型与隐私</h4><p>DeepSeek 密钥只从本机环境变量 DEEPSEEK_API_KEY_NLP 读取。新任务向模型提交公开论文题名和片段，打开历史记录不发起外部请求。请在提交前核对原文。</p>`,
      )
    if (op === 'filter') {
      filter = arg
      view = 'evidence'
      if (btn.classList.contains('metric')) {
        query = ''
        work = ''
      }
      render()
    }
    if (op === 'pickwork') {
      work = run.works[Number(arg)]?.doi || ''
      filter = '全部'
      view = 'evidence'
      query = ''
      render()
      $('rows')?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    }
    if (op === 'clear') {
      reset()
      render()
    }
    if (op === 'tab') {
      view = arg
      render()
    }
    if (op === 'detail') detail(arg)
    if (op === 'cancel') {
      await api('/' + run.id + '/cancel', {})
      toast('已请求停止，正在保存记录')
    }
    if (op === 'export')
      show(
        '导出本次探索',
        Object.entries({
          'report.html': '中文调研报告',
          'input.json': '输入与配置',
          'evidence.json': '证据表',
          'coverage.json': '覆盖统计',
          'process.json': '过程记录',
          'outputs.json': '原始模型输出与提示词',
          'run.json': '完整探索记录',
        })
          .map(
            ([name, label]) =>
              `<a class="export" download="${run.id}-${name}" href="${file(name)}">${icon('download')} ${label}<span>${name}</span></a>`,
          )
          .join(''),
      )
  } catch (err) {
    toast(err.message)
  }
})
boot().catch((e) => {
  $('main').textContent = e.message
})
