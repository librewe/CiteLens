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
// This is deliberately a paper-level signal. A verified fellow among the
// citing authors does not by itself establish that the person personally
// praised the cited work.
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
  `<button type="button" data-act="${x(id)}" class="${cls}"${/^(stage|view|filter|format):/.test(id) ? ` aria-pressed="${/active|selected/.test(cls)}"` : ''}>${ico ? icon(ico) : ''}${label}</button>`
let index,
  run,
  stage = 'impact',
  view = 'result',
  filter = '支持',
  work = '',
  selectedEvidence = '',
  processEvidence = '',
  showNetwork = false,
  resultFormat = 'graph',
  sortKey = '',
  sortDir = 1,
  timer,
  epoch = 0
const collapsedGroups = new Set()
const expandedDetails = new Set()
// Legacy archives with incomplete identity fields need explicit navigation grouping.
const chenArchives = new Set([
  '20261214020543-5a6fff08',
  '20261214020845-f34fe8e9',
  '20261214145706-0251f7dd',
  '20261215104931-3edcb877',
  '20261215115944-bef7047a',
  '20261215132642-8960c28e',
  '20261217124017-c2c21981',
  '20261217131809-f9c88778',
  '20261217162617-76320529',
  '20261217182114-4eb4ea0a',
  '20261218011228-47e083a9',
])
const chenKey = JSON.stringify([
  'lu chen',
  'shanghai jiao tong university',
  'https://aclanthology.org/people/lu-chen',
])
const expanded = (id) => (expandedDetails.has(id) ? 'open' : '')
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
const reviewNames = { uphold: '复审维持', narrow: '复审收窄', reject: '复审改判', doubt: '复审存疑' }
const workName = (w) => cleanTitle(w.title).split(':')[0]
const selectedWork = () => run.works.find((w) => w.doi === work)
const workEvidence = () => run.evidence.filter((e) => !work || e.target === work)
// Group matching input clues only. This does not resolve identities or merge runs.
function scholarKey(item) {
  const i = item.input || item
  const norm = (v) =>
    String(v || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ')
  const name = norm(i.english || i.name)
  const org = norm(i.institution)
  const identity = norm(i.authorId || i.profile).replace(/\/$/, '')
  if (
    chenArchives.has(item.id) ||
    (name === 'lu chen' &&
      org === 'shanghai jiao tong university' &&
      identity === 'https://aclanthology.org/people/lu-chen')
  )
    return chenKey
  if (!name || !org) return 'run-' + item.id
  return JSON.stringify([name, org, identity])
}
function historyGroups(items) {
  const groups = new Map()
  for (const item of items) {
    const key = scholarKey(item)
    if (!groups.has(key))
      groups.set(key, {
        key,
        name: key === chenKey ? '陈露' : item.name,
        institution: key === chenKey ? '上海交通大学' : item.institution || item.input?.institution,
        items: [],
      })
    groups.get(key).items.push(item)
  }
  return [...groups.values()]
}
// Older archives have no object IDs on events. Only associate records when a
// stored evidence ID, exact work name or source URL identifies their subject.
function eventScopes(record) {
  const evidence = new Map(record.evidence.map((e) => [e.id, e]))
  let boundary = record.events.findIndex((e) => e.action === '开始逐篇分析')
  if (boundary < 0)
    boundary = record.events.findIndex((e) =>
      ['身份', '画像', '引文', '阅读', '核查', '判读'].includes(e.stage),
    )
  if (boundary < 0) boundary = record.events.length
  return record.events.map((e, n) => {
    const phase = n < boundary ? 'selection' : 'impact'
    const id =
      e.evidenceId ||
      e.decision?.subject?.match(/^E\d+$/)?.[0] ||
      String(e.detail || '').match(/^(E\d+)(?:\s|·|$)/)?.[1]
    const item = evidence.get(id)
    const decode = (url) => {
      try {
        return decodeURIComponent(url || '')
      } catch {
        return ''
      }
    }
    const url = decode(e.url)
    const match =
      phase === 'impact' &&
      record.works.filter((w) => {
        const names = [workName(w), cleanTitle(w.title), ...(w.profile?.names || [])]
        return (
          e.workId === w.doi ||
          e.decision?.subject === w.doi ||
          names.some(
            (name) =>
              name && (e.decision?.subject === name || String(e.detail || '').startsWith(name + ' · ')),
          ) ||
          (url && (url === decode(w.source) || url === decode(w.url)))
        )
      })
    return {
      event: e,
      phase,
      work: item?.target || (match?.length === 1 ? match[0].doi : ''),
      evidence: item?.id || '',
    }
  })
}
// Reads and outcomes of a group of evidence records.
const tallyOf = (list) => ({
  read: list.length,
  hit: list.filter((e) => e.status === '支持').length,
  miss: list.filter((e) => e.status === '过滤').length,
  none: list.filter((e) => e.status !== '支持' && e.status !== '过滤').length,
})
const meter = (t, most) =>
  `<span class="meter" style="width:${most ? Math.max(4, Math.round((100 * t.read) / most)) : 0}%">${[
    ['hit', t.hit],
    ['miss', t.miss],
    ['none', t.none],
  ]
    .map(([k, n]) => (n ? `<i class="${k}" style="flex:${n}"></i>` : ''))
    .join('')}</span>`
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
  stage = run && !run.works.length ? 'selection' : 'impact'
  view = 'result'
  filter = '支持'
  work = run?.works.length === 1 ? run.works[0].doi : ''
  selectedEvidence = ''
  processEvidence = ''
  resultFormat = 'graph'
  showNetwork = false
  sortKey = ''
  expandedDetails.clear()
}
async function boot(id) {
  clearTimeout(timer)
  const seq = ++epoch
  const info = await api()
  id = info.list.find((i) => i.id === (id || location.hash.slice(1)))?.id || info.list[0]?.id
  const item = id ? await api('/' + id) : null
  if (seq !== epoch) return
  const changed = run?.id !== item?.id
  index = info
  run = item
  if (changed) reset()
  if (id) history.replaceState(null, '', '#' + id)
  render()
  if (info.active) timer = setTimeout(() => boot(id).catch((e) => toast(e.message)), 2500)
}
function historyItem(i) {
  const current = i.id === run?.id
  const count = i.total ?? i.evidence?.length
  const status = statuses[i.status] || i.status
  const time = date(i.createdAt, true)
  const reading = i.reading || i.input?.reading
  const title = [
    time,
    status,
    i.replayOf ? '离线回放' : '',
    reading === 'adaptive' ? '自适应阅读' : reading === 'cited' ? '固定排序' : '',
    cleanTitle(i.title),
  ]
    .filter(Boolean)
    .join(' · ')
  return `<button type="button" data-act="open:${x(i.id)}" class="history-run ${current ? 'current' : ''}" ${current ? 'aria-current="true"' : ''} title="${x(title)}">
  <time>${time.slice(5, 10)} <span>${time.slice(11)}</span></time>
  <small>${['running', 'interrupted', 'failed', 'cancelled'].includes(i.status) || count == null ? x(status) : `${count} 条核查`}</small></button>`
}
function side() {
  const groups = historyGroups(index.list)
  const newAction =
    index.active && index.active !== run?.id
      ? action('open:' + index.active, '查看运行中的探索', 'loader-circle', 'primary new')
      : !index.active && run
        ? action('new', '新建探索', 'plus', 'primary new')
        : ''
  return `<div class="brand"><img src="/mark.svg" width="34" height="34" alt="">引迹 <span>CiteLens</span><button data-act="dismiss" aria-label="关闭历史" class="icon mobile">${icon('x')}</button></div>
    ${newAction}
    ${groups.length ? `<div class="recents">${icon('history', 16)}探索历史</div>` : ''}
    <div class="history">${groups
      .map((g, n) => {
        const closed = collapsedGroups.has(g.key)
        return `<section class="history-group">
      <button class="group-head" aria-expanded="${!closed}" data-act="group:${n}">
      ${icon(closed ? 'folder' : 'folder-open', 18)}<span><strong>${x(g.name)}</strong>${g.institution ? `<small class="group-org">${x(g.institution)}</small>` : ''}</span>${icon(closed ? 'chevron-right' : 'chevron-down', 15)}</button>
      ${closed ? '' : `<div class="runs">${g.items.map(historyItem).join('')}</div>`}</section>`
      })
      .join('')}</div>
    <div class="bottom">${action('guide', '使用说明', 'circle-help', 'quiet')}<div class="model"><i class="dot ${index.ready ? '' : 'off'}"></i>${x(index.model || 'deepseek-flash')}<small>${index.ready ? '已配置' : '未配置'}</small></div></div>`
}
function scholarArt() {
  // Lightweight citation network for the scholar header.
  const lines = Array.from(
    { length: 23 },
    (_, i) =>
      `<path d="M0 ${62 + i * 1.5} C130 ${160 - i * 5} 200 ${-40 + i * 7} 335 ${37 + i * 2} S505 ${142 - i * 8} 645 ${18 + i * 4}"/>`,
  ).join('')
  const nodes = [
    [86, 60, 2],
    [155, 82, 3],
    [198, 44, 4],
    [228, 63, 2],
    [249, 25, 2],
    [288, 52, 5],
    [320, 90, 3],
    [345, 39, 3],
    [374, 70, 6],
    [415, 96, 3],
    [438, 45, 3],
    [478, 23, 5],
    [497, 65, 4],
    [538, 83, 2],
    [555, 37, 3],
    [592, 16, 3],
    [608, 68, 5],
  ]
  return `<svg class="scholar-art" viewBox="0 0 645 128" preserveAspectRatio="none" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width=".8"><g opacity=".21">${lines}</g><path opacity=".45" d="M86 60L155 82 198 44 228 63 249 25 288 52 320 90 374 70 415 96 438 45 478 23 497 65 538 83 555 37 592 16 608 68 M198 44L249 25 M228 63L288 52 345 39 374 70 438 45 497 65 555 37 608 68 M288 52L374 70 478 23 555 37 M415 96L497 65 608 68"/></g>
  ${nodes.map(([cx, cy, r]) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="currentColor" stroke="#fff" stroke-width="1.4"/>`).join('')}</svg>`
}
function render() {
  const historyScroll = $('side').querySelector?.('.history')?.scrollTop || 0
  $('side').innerHTML = side()
  const historyList = $('side').querySelector?.('.history')
  if (historyList) historyList.scrollTop = historyScroll
  const focus = document.activeElement
  const menu = `<button data-act="menu" aria-label="切换探索历史" class="menu" title="切换探索历史">${icon('panel-left', 19)}</button>`
  if (!run) {
    $('main').innerHTML =
      `<header>${menu}学者工作台</header><div class="empty"><img alt="" src="/mark.svg" width="58"><h1>探索学者的引用影响</h1><p>输入学者署名与机构，筛选代表作，追踪后续论文中的原文证据。</p>${action('new', '新建探索', 'plus', 'primary')}</div>`
    draw()
    return
  }
  const active = run.status === 'running'
  const i = run.input,
    issues = run.issues || []
  if (work && !selectedWork()) work = ''
  $('main').innerHTML =
    `<header><div>${menu}<span class="crumb">学者工作台 ${icon('chevron-right', 15)}</span><time>${date(run.createdAt, true)}</time></div>
 <div class="actions">
 ${action('settings', '探索配置', 'sliders-horizontal', 'quiet')}
 ${active ? action('cancel', '停止探索', 'square', 'outline danger') : run.status === 'interrupted' ? '' : action('export', '导出', 'download', 'outline')}
 ${!active && !['failed', 'interrupted'].includes(run.status) ? link(file('report.html'), icon('file-text', 16) + '调研报告', 'report') : ''}</div></header>
 <div class="wrap">
 <section class="intro">${scholarArt()}<div class="title"><h1>${x(i.name)}</h1>${i.english && i.name !== i.english ? `<span class="english-name">${x(i.english)}</span>` : ''}
 <span class="status ${x(run.status)}"><i class="dot"></i>${x(statuses[run.status] || run.status)}</span>${run.replayOf ? `<span class="status" title="归档 ${x(run.replayOf)}">离线回放</span>` : ''}</div>
 <div class="metadata">${i.institution ? `<span>${icon('landmark', 15)}${x(i.institution)}</span>` : ''}<span>${icon('calendar-days', 15)}${i.from === i.to ? x(i.from) : x(i.from) + '–' + x(i.to)} 年发表 · 引文截至 ${x(i.until)} 年</span></div></section>
 ${active ? `<div class="notice">${icon('loader-circle')}<span>${x(run.events.at(-1)?.detail || '正在准备探索')}</span>模型调用 ${run.stats.calls}/${i.modelBudget}</div>` : ''}
 <div class="workspace-nav"><nav class="stage-nav" aria-label="探索阶段">${[
   ['selection', 'library-big', '代表作筛选'],
   ['impact', 'chart-no-axes-combined', '引用影响分析'],
 ]
   .map(([key, ico, label]) => action('stage:' + key, label, ico, stage === key ? 'active' : ''))
   .join('')}</nav>
 <nav class="view-tabs" aria-label="视图">${action('view:result', '结果', null, view === 'result' ? 'active' : '')}${action('view:process', '过程', null, view === 'process' ? 'active' : '')}</nav></div>
 ${stage === 'selection' ? (view === 'result' ? selection() : processView()) : (work || view === 'process' ? impactScope() : '') + (view === 'result' ? (work ? impactResult() : overview()) : processView())}
 <details id="run-notes" class="run-notes" ${expanded('run-notes') || (!run.evidence.length && issues.length ? 'open' : '')}><summary>${icon(issues.length ? 'triangle-alert' : 'info', 15)}${issues.length ? `覆盖限制（${issues.length}）` : '探索信息'}</summary>
 ${issues.map((v) => `<p>${x(v)}</p>`).join('')}
 <div class="run-context">运行编号 <code>${x(run.id)}</code> · E 编号仅在本次探索内有效。</div></details>
 </div>`
  draw()
  if (focus?.dataset?.act) {
    document
      .querySelector(`[data-act="${CSS.escape(focus.dataset.act)}"]`)
      ?.focus({ preventScroll: true })
  }
}
function impactScope() {
  if (!run.works.length || (view === 'process' && !work) || (run.works.length === 1 && view === 'result'))
    return ''
  return `<div class="scope">${work && run.works.length > 1 ? action(view === 'process' ? 'allprocess' : 'allworks', view === 'process' ? '全部过程' : '返回总览', 'arrow-left', 'quiet') : ''}
 <select aria-label="切换代表作" id="work">${!work || run.works.length === 1 ? `<option value="">${view === 'process' ? '全部分析过程' : '全部代表作'}</option>` : ''}${run.works.map((w) => `<option value="${x(w.doi)}" ${w.doi === work ? 'selected' : ''}>${x(workName(w))}</option>`).join('')}</select></div>`
}
function overview() {
  const total = tallyOf(run.evidence)
  const notableCount = run.evidence.filter((e) => notableCitation(e)).length
  const entries = run.works.map((w, j) => ({ w, j, year: w.year, ...tallyOf(workEvidenceFor(w)) }))
  const most = Math.max(1, ...entries.map((t) => t.read))
  if (sortKey) entries.sort((a, b) => (b[sortKey] - a[sortKey]) * sortDir || a.j - b.j)
  const column = (key, label) => {
    const next = sortKey !== key ? '降序' : sortDir === 1 ? '升序' : '恢复原顺序'
    return `<button type="button" data-act="sort:${key}" class="col-${key} ${sortKey === key ? 'sorted' : ''}" title="${next === '恢复原顺序' ? next : '按' + label + next + '排列'}">${label}${icon(sortKey !== key ? 'chevrons-up-down' : sortDir === 1 ? 'arrow-down' : 'arrow-up', 13)}</button>`
  }
  return `<section class="section overview">
 <div class="metrics">${[
   ['read', '已核查', 'files'],
   ['hit', '正向支持', 'circle-check'],
   ['miss', '已过滤', 'list-filter'],
   ['none', '未知', 'circle-help'],
   ['notable', '知名学者正向', 'award', notableCount],
 ]
   .map(
     ([key, label, ico, count]) =>
       `<div class="metric ${key}"><span>${icon(ico, 21)}</span><div><small>${label}</small><b>${count ?? total[key]}</b></div></div>`,
   )
   .join('')}</div>
 <div class="work-overview">
 <div class="overview-heading"><span>代表作 <b>${entries.length} 篇</b></span>${column('year', '年份')}<span class="distribution">核查分布</span>${column('hit', '支持')}${column('miss', '过滤')}${column('none', '未知')}${column('read', '合计')}</div>
 ${
   entries
     .map(
       (
         t,
       ) => `<button data-act="pickwork:${t.j}" class="overview-work" title="${x(cleanTitle(t.w.title))} · ${x(t.w.role)}">
 <span class="overview-name"><span class="work-ordinal">${String(t.j + 1).padStart(2, '0')}</span><strong>${x(workName(t.w))}</strong></span>
 <span class="col-year">${x(t.year)}</span><span class="work-meter" title="支持 ${t.hit} · 过滤 ${t.miss} · 未知 ${t.none}">${meter(t, most)}</span>
 <span class="col-hit">${t.hit}</span><span class="col-miss">${t.miss}</span><span class="col-none">${t.none}</span><span class="col-read">${t.read}</span>${icon('chevron-right', 16)}</button>`,
     )
     .join('') || '<p class="blank">尚未锁定代表作，请查看筛选过程。</p>'
 }
 </div>
 <div class="overview-foot"><details id="coverage-note" ${expanded('coverage-note')}><summary>${icon('info', 14)}统计说明</summary>
 <p>条形长度表示核查总量。绿色为正向支持，灰蓝色为过滤，橙色为未知。各篇的候选量、阅读预算与停止条件不同，不能直接作为影响力排名。</p></details></div></section>`
}
const workEvidenceFor = (w) => run.evidence.filter((e) => e.target === w.doi)
function filteredEvidence() {
  return workEvidence().filter(
    (e) =>
      filter === '全部' ||
      (filter === '知名学者正向' ? Boolean(notableCitation(e)) : e.status === filter),
  )
}
function impactResult() {
  const w = selectedWork()
  return `<section class="section impact-result"><div class="work-summary"><h2>${link(w.url, x(cleanTitle(w.title)))}</h2><details id="contribution-note" class="contribution" ${expanded('contribution-note')}><summary>贡献概述与分析边界</summary>${w.profile ? `<small>${w.profile.source === 'model' ? '模型根据题名与摘要整理' : '归档画像'}</small>${profileChips(w)}<p class="subtle">现有归档按论文绑定引用证据，尚未记录每一项贡献与证据的独立对应关系。</p>` : '<p class="subtle">此归档未保存贡献画像，可从原论文与下方原文证据核对。</p>'}</details></div>${evidence()}</section>`
}
function graph() {
  const w = selectedWork(),
    list = filteredEvidence()
  if (!list.length) return emptyEvidence(true)
  return `<div class="citation-tree"><div class="tree-root"><small>被引代表作</small><strong>${x(workName(w))}</strong><span>${x(w.year)}</span></div><div class="tree-leaves">${list
    .map((e) => {
      const chosen = selectedEvidence === e.id
      const status = e.status === '支持' ? 'supported' : e.status === '过滤' ? 'filtered' : 'unknown'
      const identities = citationIdentityHints(e)
      return `<div class="tree-branch ${status} ${chosen ? 'inline-proof' : ''}"><button class="citation-node ${chosen ? 'chosen' : ''}" data-act="${chosen ? 'unproof' : 'proof:' + x(e.id)}" aria-expanded="${chosen}">
   <span class="edge">${icon('arrow-left', 14)}${x(e.id)}</span><span class="node-text"><small>${x(e.year)} · ${filter === '全部' ? x(e.status) + ' · ' : ''}${x(e.tags.join('、') || (filter === '全部' ? '用途未确定' : e.status))}</small><strong>${x(cleanTitle(e.title))}</strong><span class="node-byline"><span class="node-authors">${x(e.authors[0]?.name || '作者未记录')}${e.authors.length > 1 ? ' et al.' : ''}</span>${identities ? `<span class="node-identities">${identities}</span>` : ''}</span>${notableCitation(e) ? `<span class="tag notable">${icon('award', 13)}知名学者正向</span>` : ''}</span>${icon(chosen ? 'chevron-up' : 'chevron-down', 15)}</button>${chosen ? proof(e) : ''}</div>`
    })
    .join('')}</div></div>`
}
function emptyEvidence(isGraph) {
  const empty = !workEvidence().length
  const msg = empty
    ? '本篇尚无核查记录'
    : !isGraph
      ? '没有符合当前条件的记录'
      : filter === '支持'
        ? '本篇暂无正向支持证据'
        : '没有符合条件的记录'
  return `<div class="blank">${icon('files', 26)}${msg}${empty ? '' : action('clear', '查看全部核查记录', null, 'outline')}</div>`
}
function proof(e) {
  return `<section id="proof-pane" class="proof-content" tabindex="-1" aria-label="引用证据 ${x(e.id)}"><div class="section-head"><h3>${x(e.id)} · ${x(e.status)}依据</h3></div><p>${x(e.reason)}</p>${e.quote ? `<blockquote>${x(e.quote)}</blockquote>` : '<p class="subtle">未取得可展示的原文短引，当前结论的限制详见核查过程。</p>'}<div class="proof-source"><span>${x(e.version || '版本未记录')}${e.page ? ' · PDF 第 ' + x(e.page) + ' 页' : ''} · ${x(run.id)} / ${x(e.id)}</span>${e.pdf ? link(e.pdf + (e.page ? '#page=' + e.page : ''), '原文 PDF') : ''}</div><div class="proof-actions">${action('detail:' + e.id, '完整语境与身份', 'file-text', 'outline')}${action('process:' + e.id, '核查过程', 'route', 'outline')}</div></section>`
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
function citationIdentityHints(e) {
  const person = e.people?.[0]
  const fellow = person
    ? `<b>${icon('badge-check', 14)}${x(person.name)} · ${person.confidence === 'verified' ? 'ACL Fellow ' + x(person.year) : '同名待核'}</b>`
    : ''
  const scholar = e.scholars?.[0]
    ? `<b>${icon('trending-up', 14)}${x(e.scholars[0].name)} · h 指数 ${x(e.scholars[0].h)}</b>`
    : ''
  return [fellow, scholar].filter(Boolean).join(' ')
}
function evidence() {
  const t = tallyOf(workEvidence())
  const notableCount = workEvidence().filter((e) => notableCitation(e)).length
  const counts = { 支持: t.hit, 过滤: t.miss, 未知: t.none, 全部: t.read, 知名学者正向: notableCount }
  return `<div class="tools"><div class="filters">${['支持', '过滤', '未知', '全部', '知名学者正向'].map((k) => action('filter:' + k, `${k === '支持' ? '正向支持' : k}<span>${counts[k]}</span>`, null, filter === k ? 'selected' : '')).join('')}</div>
    <div class="format-toggle" aria-label="展示形式">${action('format:graph', '图谱', 'git-fork', resultFormat === 'graph' ? 'selected' : '')}${action('format:table', '列表', 'list', resultFormat === 'table' ? 'selected' : '')}</div></div>
    ${resultFormat === 'graph' ? graph() : rows()}`
}
function rows() {
  const list = filteredEvidence()
  return list.length
    ? `<div class="table"><div class="row heading"><span>编号</span><span>后续论文</span><span>引用性质</span><span>原文定位</span></div>
  ${list
    .map(
      (
        e,
      ) => `<button class="row paper" data-act="detail:${e.id}"><span class="eid">${e.id}</span><span class="paperinfo"><strong>${x(cleanTitle(e.title))}</strong>
    <span class="by">${x(e.authors[0]?.name)}${e.authors.length > 1 ? ' et al.' : ''} · ${x(e.year)} ${citationIdentityHints(e)}${e.channel ? ` <span class="why">${x(channelNames[e.channel])} · ${x(layerNames[e.stratum] ?? '')}${e.round > 1 ? ' · 补查' : ''}</span>` : ''}</span></span>
    <span class="tags">${filter === '全部' ? `<b>${x(e.status)}</b>` : ''}${chips(e)}${notableCitation(e) ? `<span class="tag notable">${icon('award', 13)}知名学者正向</span>` : ''}</span><span class="loc">${e.page ? icon('file-text', 15) + ' p. ' + e.page : '—'}</span>${icon('chevron-right', 16)}</button>`,
    )
    .join('')}</div>`
    : emptyEvidence(false)
}
function selection() {
  const selected = run.works
  const others = run.pool.filter((p) => !p.selected && !selected.some((w) => w.doi && w.doi === p.doi))
  return `<section class="section selection-result"><div class="section-head"><h3>已锁定的代表作 · ${selected.length}</h3></div>
    ${
      selected
        .map((w, j) => {
          const p = run.pool.find((v) => v.doi && v.doi === w.doi)
          return `<div class="record"><span class="work-ordinal">${String(j + 1).padStart(2, '0')}</span><div><h4>${link(w.url, x(cleanTitle(w.title)))}</h4><span class="record-meta">${x(w.year)} · ${x(w.role)} · 索引被引 ${x(w.count ?? '未记录')}</span><details id="selection-reason-${j}" class="selection-reason" ${expanded('selection-reason-' + j)}><summary>入选依据</summary><p>${x(p?.reason || w.reason || '入选理由未单独保存，可查阅筛选过程。')}</p>${p?.identity ? `<p class="identity">${x(p.identity)} ${link(p.identityUrl, '归属来源')}</p>` : ''}</details></div>${action('pickwork:' + j, '引用分析', 'arrow-right', 'quiet')}</div>`
        })
        .join('') || '<p class="blank">尚未确认代表作。请查看过程与覆盖限制。</p>'
    }
    </section><details id="other-candidates" class="section other-candidates" ${expanded('other-candidates')}><summary>未入选与待核候选 · ${others.length}</summary><p>“未入选”表示未进入本次锁定名单，具体原因以归档说明为准。身份未确认的候选单独标示。</p>${others.map((w) => `<div class="record"><span class="tag ${w.identity ? '' : 'orange'}">${w.identity ? '已核实 · 未入选' : '归属待核'}</span><div>${link(w.url, x(cleanTitle(w.title)))}<p>${x(w.year)} · ${x(w.reason || '未保存详细原因')} ${link(w.identityUrl, '核对署名')}</p></div></div>`).join('') || '<p class="subtle">没有其他已保存候选。</p>'}</details>`
}
function profileChips(w) {
  const p = w?.profile
  if (!p) return ''
  return `<p class="profile">${(p.types ?? []).map((t) => `<span class="tag gold">${x(typeNames[t] ?? t)}</span>`).join('')}${(p.names ?? []).map((n) => `<span class="tag">${x(n)}</span>`).join('')}${w.direction ? `<span class="tag">${x(w.direction)}</span>` : ''} ${x(p.contribution)}${p.expect?.length ? ' <small>预期实质引用包括 ' + x(p.expect.join('、')) + '</small>' : ''}</p>`
}
function processView() {
  const scopes = eventScopes(run),
    phase = scopes.filter((s) => s.phase === stage)
  const selected = phase.filter(
    (s) =>
      (!work || stage === 'selection' || s.work === work) &&
      (!processEvidence || s.evidence === processEvidence),
  )
  const visible = selected.filter((s) => showNetwork || s.event.stage !== '检索')
  const w = selectedWork()
  const item = processEvidence && run.evidence.find((e) => e.id === processEvidence)
  const logs = `<div class="log-toolbar"><h4>过程记录 · ${visible.length} 条</h4>${selected.some((s) => s.event.stage === '检索') ? `<label><input type="checkbox" id="network" ${showNetwork ? 'checked' : ''}> 显示网络与缓存记录</label>` : ''}</div>
    <div class="timeline">${visible.map(({ event: v, evidence: id }) => `<div class="step ${v.decision ? 'decided' : ''}"><time>${date(v.time, true).slice(-5)}</time><div><div class="log-title"><span class="tag">${x(v.stage)}</span><b>${x(v.action)}</b>${link(v.url, v.url ? '来源' : '')}${id && !processEvidence ? action('backproof:' + id, id, null, 'eidlink') : ''}</div>${v.decision ? `<p><span class="lbl">依据</span>${x(v.decision.trigger)}</p><p><span class="lbl">决定</span>${x(v.decision.choice)}</p>${v.detail ? `<details><summary>原始记录</summary><p>${x(v.detail)}</p></details>` : ''}` : `<p>${x(processEvidence ? String(v.detail || '').replace(/^E\d+\s*·\s*/, '') : v.detail)}</p>`}</div></div>`).join('') || '<p class="blank">当前范围没有可明确关联的过程记录。</p>'}</div>`
  if (stage === 'selection')
    return `<section class="section process-view"><h3>代表作筛选过程</h3>${selectionPlan()}${logs}</section>`
  if (item)
    return `<section class="section process-view evidence-process">${evidenceProcess(item)}${logs}</section>`
  const id = w ? 'work-log-' + run.works.indexOf(w) : 'all-log'
  const unscoped = w ? phase.filter((s) => !s.work).length : 0
  return `<section class="section process-view">${w ? workPlan(w, selected) : processOverview()}
  <details id="${id}" class="raw-log" ${expanded(id) || (!run.works.length ? 'open' : '')}><summary>${icon('scroll-text', 16)}${w ? '本篇事件日志' : '全部事件日志'}</summary>
  ${unscoped ? `<p class="subtle">${unscoped} 条记录未明确关联代表作，保留在全部事件日志中。</p>` : ''}
  ${logs}</details></section>`
}
function selectionPlan() {
  return `<div class="process-steps">${[
    ['发现发表记录', run.pool.length + ' 篇已存候选'],
    ['逐篇核实归属', '署名、机构与来源'],
    [
      '依规则排序',
      { lead: '第一或通讯作者优先', cited: '被引量优先', coverage: '研究方向覆盖' }[run.input.order] ||
        '按本次配置',
    ],
    ['锁定代表作', run.works.length + ' 篇入选'],
  ]
    .map(([a, b], j) => `<div><small>0${j + 1}</small><strong>${x(a)}</strong><span>${x(b)}</span></div>`)
    .join('')}</div><details id="rules" ${expanded('rules')}><summary>筛选规则</summary>${run.rules
    .slice(0, 2)
    .map((v) => `<p>${x(v)}</p>`)
    .join('')}</details>`
}
function processPath(stats, list) {
  const counts = tallyOf(list)
  const values = [
    ['检索到引文', stats.found],
    ['去重后', stats.unique],
    ['符合范围', stats.eligible],
    ['实际核查', counts.read],
    ['正向支持', counts.hit],
  ]
  return `<div class="process-path">${values.map(([name, n]) => `<div><span>${name}</span><strong>${x(n ?? '—')}</strong></div>`).join(icon('chevron-right', 16))}</div>`
}
function readingBatches(list) {
  const batches = new Map()
  for (const e of list) {
    const key = Number.isInteger(e.round) && e.round > 0 ? e.round : 0
    if (!batches.has(key)) batches.set(key, [])
    batches.get(key).push(e)
  }
  return [...batches].sort(([a], [b]) => (a || Infinity) - (b || Infinity))
}
function stopReason(w, hasRecords) {
  if (w.reading?.stop) return w.reading.stop
  if (run.status === 'running') return hasRecords ? '核查中' : '等待核查'
  if (run.status === 'cancelled' || run.status === 'interrupted') return statuses[run.status]
  if (w.eligible === 0) return '没有符合范围的候选'
  return w.reading ? '未保存停止原因' : '此归档没有保存阅读轮次与停止原因'
}
function stopSummary(w, list) {
  const reason = stopReason(w, list.length)
  const goal = reason.match(/达到每篇 (\d+) 条的目标/)
  if (goal) return '达到目标（' + goal[1] + ' 条正向证据）'
  return reason.replace(/^剩余各层的预期收益均低于 (\d+(?:\.\d+)?)（.*）$/, '剩余候选的预期收益低于 $1')
}
function processOverview() {
  const rows = run.works
    .map((w, j) => {
      const list = workEvidenceFor(w)
      const batches = readingBatches(list)
      const rounds = batches
        .map(([n, items]) => {
          const t = tallyOf(items)
          return `<span title="${n ? `第 ${n} 轮` : '未记录轮次'} · 支持 ${t.hit} 条，核查 ${t.read} 篇"><b>${t.hit}</b> / ${t.read}</span>`
        })
        .join(icon('arrow-right', 13))
      return `<button data-act="processwork:${j}" title="${x(cleanTitle(w.title))}">
     <strong>${x(workName(w))}</strong>
     <span class="round-sequence">${rounds || '—'}</span>
     <span title="${x(stopReason(w, list.length))}">${x(stopSummary(w, list))}</span>${icon('chevron-right', 16)}</button>`
    })
    .join('')
  const adaptive = run.works.some((w) => w.reading) || run.evidence.some((e) => e.round)
  return `<h3>逐篇分析过程</h3>${processPath(run.stats, run.evidence)}
 <div class="process-work-list"><div class="process-columns"><span>代表作</span><span>${adaptive ? '各轮' : '本篇'}支持 / 核查</span><span>停止原因</span></div>${rows || '<p class="blank">尚无可分析的代表作。</p>'}</div>`
}
function batchDecisions(scopes) {
  // An explicit round in an attributed reading decision is required. Never infer from time or array position.
  const plans = new Map(),
    next = new Map()
  for (const { event } of scopes) {
    if (event.stage !== '阅读' || !event.decision) continue
    const { choice, trigger } = event.decision
    if (event.action === '制定阅读计划') plans.set(1, choice)
    if (event.action === '追加补查') {
      const n = choice?.match(/^第\s*(\d+)\s*轮/)?.[1]
      if (n) plans.set(Number(n), choice)
    }
    if (event.action === '决定继续补查' || event.action === '停止补查') {
      const n = trigger?.match(/^第\s*(\d+)\s*轮/)?.[1]
      if (n) next.set(Number(n), { choice, stop: event.action === '停止补查' })
    }
  }
  return { plans, next }
}
function batchPaper(e) {
  const tone = e.status === '支持' ? 'green' : e.status === '过滤' ? '' : 'orange'
  return `<button data-act="process:${x(e.id)}" class="batch-paper">
  <span class="eid">${x(e.id)}</span><span><strong>${x(cleanTitle(e.title))}</strong>
  ${e.triage?.why ? `<small>${x(e.triage.why)}</small>` : ''}</span>
  <span class="tag ${tone}">${x(e.status)}</span>
  <span class="paper-outcome">${x(e.tags.join('、') || e.reason || '未记录用途')}${reviewNames[e.review?.verdict] ? `<small class="${e.review.verdict === 'doubt' ? 'caution' : ''}">${x(reviewNames[e.review.verdict])}</small>` : ''}</span>
  ${icon('chevron-right', 15)}</button>`
}
function workPlan(w, scopes) {
  const list = workEvidenceFor(w)
  const batches = readingBatches(list)
  const lastBatch = Math.max(0, ...batches.map(([n]) => n))
  const { plans, next } = batchDecisions(scopes)
  const layers = Object.entries(w.layers || {})
  const index = run.works.indexOf(w)
  const steps = batches
    .map(([n, items]) => {
      const t = tallyOf(items)
      const id = `batch-${index}-${n}`,
        decision = next.get(n)
      const label = n ? `第 ${n} 轮 · ${n === 1 ? '首批核查' : '补查'}` : '核查明细'
      const results = items.filter((e) => e.status === '支持')
      return `<details id="${id}" class="batch" ${expanded(id)}>
     <summary><span class="batch-head">
       <span class="batch-label"><strong>${label}</strong><span>${t.read} 篇</span></span>
       <span class="batch-counts"><span>支持 <b>${t.hit}</b></span><span>过滤 ${t.miss}</span><span>未知 ${t.none}</span></span>
       <span class="batch-expand"><span>查看明细</span><span>收起明细</span></span></span>
       ${decision ? `<span class="decision"><b>${decision.stop ? '停止' : '继续'}</b>${x(decision.choice)}</span>` : ''}
       ${results.length ? `<span class="positive-findings">${results.map((e) => `<span>${x(e.id)} ${x(e.tags.join('、') || '正向支持')}${e.review?.verdict === 'doubt' ? '<em>复审存疑</em>' : ''}</span>`).join('')}</span>` : ''}
     </summary>
     <div class="batch-body">
     ${plans.get(n) ? `<p class="plan-note">${icon('list-checks', 16)}${x(plans.get(n))}</p>` : ''}
     <div class="batch-table-head"><span>编号</span><span>后续论文与选读依据</span><span>判定</span><span>引用用途</span></div>
     ${items.map(batchPaper).join('')}</div>
   </details>`
    })
    .join('')
  const stop = stopReason(w, list.length)
  const stopped = [...next].some(
    ([n, v]) => v.stop && v.choice === stop && batches.some(([b]) => b === n),
  )
  const another = w.reading?.rounds > lastBatch && lastBatch > 0 && batches.every(([n]) => n > 0)
  return `<div class="work-plan">
 <div class="section-head"><h3>${x(cleanTitle(w.title))}</h3>${w.index ? `<small class="index-link">${x(w.index)}</small>` : ''}</div>
 ${processPath(w, list)}
 ${layers.length ? `<details class="candidate-layers" id="layers-${index}" ${expanded('layers-' + index)}><summary>候选分层</summary><p>${layers.map(([k, n]) => `${x(layerNames[k] || k)} ${x(n)}`).join('　·　')}</p></details>` : ''}
 <div class="reading-sequence">${steps}
 ${stopped ? '' : `<div class="reading-end">${icon('circle-stop', 17)}<span>${another ? `第 ${x(w.reading.rounds)} 轮没有新增核查记录。` : ''}${x(stop)}</span></div>`}</div></div>`
}
function evidenceProcess(item) {
  const source = item.round ? `第 ${x(item.round)} 轮` : '本篇'
  return `<div class="section-head"><div class="process-links">${action('workprocess', `返回${source}过程`, 'arrow-left', 'quiet')}<h3>${x(item.id)} 的核查过程</h3></div>${action('backproof:' + item.id, '查看原文证据', 'book-open', 'outline')}</div>
 <div class="process-paper"><strong>${x(cleanTitle(item.title))}</strong><div class="tags"><b>${x(item.status)}</b>${chips(item)}</div></div>`
}
function show(title, html, kind = '') {
  dialog.className = kind
  dialog.innerHTML = `<div class="bar"><h3 id="dialog-title">${title}</h3>${action('close', '关闭', 'x', 'icon')}</div><div class="inner">${html}</div>`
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
  const e = run.evidence.find((v) => v.id === id)
  if (!e) return
  const w = run.works.find((w) => w.doi === e.target)
  const notable = notableCitation(e)
  const decisions = eventScopes(run)
    .filter((s) => s.evidence === id && (s.event.stage === '判读' || s.event.decision))
    .map((s) => s.event)
  show(
    '证据详情　' + id,
    `<div class="section-head"><small class="provenance">${x(run.id)} / ${x(e.id)}</small>${action('process:' + e.id, '核查过程', 'route', 'quiet')}</div><div class="tags"><b>${x(e.status)}</b>${chips(e)}</div>
  <h2>${link(e.url, x(cleanTitle(e.title)))}</h2><p>${e.year} · ${x(e.authors.map((a) => a.name).join(', '))}</p>
  <div class="target">${icon('corner-down-right', 16)} 引用了 ${w ? link(w.url, x(cleanTitle(w.title))) : x(e.target)}</div>
  <h4>判断依据</h4><p class="reason">${x(e.reason)}</p>
  ${
    e.context
      ? `<h4>原文语境 ${link(e.pdf + '#page=' + e.page, '打开 PDF · p. ' + e.page)}</h4>
  <blockquote>${highlight(e.context, e.quote || e.marker)}</blockquote>
  <p>${x(e.version)} · PDF 第 ${e.page} 页 · ${x(e.section)}</p>
  <details><summary>书目匹配与其他语境</summary><p>${x(e.reference)}</p>${(e.windows || [])
    .filter((v) => !e.context.includes(v.context))
    .map(
      (v) =>
        `<blockquote>${highlight(v.context, v.marker)}</blockquote>${link(e.pdf + '#page=' + v.page, 'p. ' + v.page)}`,
    )
    .join('')}</details>`
      : ''
  }
  ${reviewNames[e.review?.verdict] ? `<div class="reviewbox ${x(e.review.verdict)}"><b>${icon('scale', 15)} 反方${x(reviewNames[e.review.verdict])}</b><p>${x(e.review.reason)}</p>${e.review.before ? `<p>初判标签：${x(e.review.before.join('、'))} → 现为：${x(e.tags.join('、'))}</p>` : ''}</div>` : ''}
  ${e.channel ? `<details><summary>选读依据</summary><p>${x(channelNames[e.channel])} · ${x(layerNames[e.stratum] ?? '')}${e.round > 1 ? ' · 补查第 ' + x(e.round) + ' 轮' : ''}</p><p>${x(e.triage?.why)}</p>${e.triage?.signals?.length ? `<p class="signals">${e.triage.signals.map((v) => `<span class="tag">${x(v)}</span>`).join('')}</p>` : ''}</details>` : ''}
  ${
    notable
      ? `<div class="notable-box"><h4>知名学者正向引用（论文层面）</h4><p>${notable.scholars.map((p) => `<strong>${x(p.name)}</strong>（${x(p.honor || 'ACL Fellow')}${p.year ? ' · ' + x(p.year) : ''}${authorshipLabel(p) ? ' · ' + x(authorshipLabel(p)) : ''}）`).join('、')}。该论文被判定为 ${x(notable.tags.join('、'))}，作者含经姓名与 OpenAlex 机构交叉核实的 ACL Fellow。${notable.level === 'lead' ? '其中至少一位为该论文第一、通讯或末位作者。' : '现有记录未将其标为第一、通讯或末位作者，只按论文层面的共同署名线索呈现。'}这不等于该学者个人给出显性评价。</p></div>`
      : ''
  }
  <h4>署名与学术身份 ${e.identityUrl ? link(e.identityUrl, '机构来源') : ''}</h4>
  <p>${x(e.institutions.join(' · ') || e.identityIssue || '缺少可核实的机构信息')}</p>
  ${e.people.map((p) => `<p><strong>${x(p.name)} · ${p.confidence === 'verified' ? '已交叉核实' : '同名待核'}</strong> ${link(p.source, '名录')}<br>${x(p.detail)}${p.year > e.year ? '（入选晚于论文索引年份）' : ''}<br>${x(p.basis)}</p>`).join('') || '<p>本次名录未命中，不能据此判断作者的学术声望。</p>'}
  ${(e.scholars ?? []).map((p) => `<p><strong>${x(p.name)} · 高被引学者线索</strong> ${link(p.source, 'OpenAlex 档案')}<br>h 指数 ${x(p.h)}，累计被引 ${x(p.cited)}。按作者 ID 查得，只作线索，不等同于名录荣誉。${x(p.caution)}</p>`).join('')}
  ${e.overlap.length ? `<p>与代表作有同名署名 · ${x(e.overlap.join('、'))}</p>` : ''}
  <p>共同署名不能推断个人对论文的评价。</p>
  <details><summary>核查过程与版本</summary>${(e.attempts || []).map((a) => `<p>${link(a.pdf, x(a.version))} · ${x(a.reason)}<br><code>${x(a.sha256)}</code></p>`).join('')}${decisions.map((a) => `<p><b>${x(a.action)}</b> · ${x(a.detail)}</p>`).join('')}</details>`,
    'drawer',
  )
}
function form(i, readonly = false, note = '') {
  // Records made before these options existed ran with the fixed order and no review.
  const legacy = { extra: 0, reading: readonly ? 'cited' : 'adaptive', review: readonly ? 'off' : 'on' }
  const field = (label, k, min, max) =>
    `<label>${label}<input name="${k}" ${min !== undefined ? `type="number" required min="${min}" max="${max}"` : `maxlength="200" ${['focus', 'coauthor', 'authorId', 'profile'].includes(k) ? '' : 'required'}`} value="${x(i[k] ?? legacy[k])}"></label>`
  const choice = (label, k, vs) =>
    `<label>${label}<select name="${k}">${vs.map(([value, v]) => `<option value="${value}" ${value === (i[k] ?? legacy[k]) ? 'selected' : ''}>${v}</option>`).join('')}</select></label>`
  const year = new Date().getFullYear()
  show(
    readonly ? '探索配置' : '新建探索',
    `<form id="setup"><fieldset ${readonly ? 'disabled' : ''}>
    <h4>学者信息</h4>
    <div class="grid three">${field('姓名', 'name')}${field('论文英文署名', 'english')}${field('共同作者（可选）', 'coauthor')}</div>
    <div class="grid three">${field('机构英文名', 'institution')}${field('OpenAlex 作者 ID', 'authorId')}${field('ACL Anthology 作者页', 'profile')}</div>
    <p class="subtle">优先使用 OpenAlex 作者 ID。两项均留空时，按英文署名查找 ACL 作者页，仅支持 2020 年起的论文。</p>
    <h4>调研范围</h4>
    <div class="grid four">${field('发表起始年', 'from', 1900, year)}${field('发表结束年', 'to', 1900, year)}${field('引文截止年', 'until', 1900, year)}${field('代表作上限（2–8）', 'works', 2, 8)}</div>
    <details class="advanced" ${readonly || i.focus ? 'open' : ''}><summary>筛选、阅读与调用预算</summary>
    <div class="grid three">${field('标题包含（可选）', 'focus')}${choice('全文来源', 'source', [
      ['both', 'ACL 与 arXiv'],
      ['acl', '仅 ACL'],
    ])}
    ${choice('代表作排序', 'order', [
      ['lead', '第一或通讯作者优先'],
      ['cited', '按被引量降序'],
      ['coverage', '先覆盖研究方向'],
    ])}</div>
    <div class="grid three">${choice('阅读顺序', 'reading', [
      ['adaptive', '证据收益自适应'],
      ['cited', '固定排序（对照）'],
    ])}${choice('正向结论复审', 'review', [
      ['on', '反方复审'],
      ['off', '不复审（对照）'],
    ])}${field('证据不足时补查上限', 'extra', 0, 24)}</div>
    <div class="grid three">${field('每篇首批核查数', 'limit', 1, 40)}${field('检索请求次数', 'httpBudget', 1, 1200)}${field('模型调用次数', 'modelBudget', 0, 300)}</div>
    </details></fieldset>
    ${readonly ? `<details><summary>本次调研规则</summary>${run.rules.map((s) => `<p>${x(s)}</p>`).join('')}</details>` : ''}
    <div class="form-end">
    ${
      readonly
        ? `<p>${run.stats.http} 次检索 · ${run.stats.hits} 次缓存 · ${run.stats.calls} 次模型调用</p>${index.active ? '' : action('reuse', '沿用配置', 'copy', 'primary')}`
        : `<div><p id="cost">${costMessage(i.modelBudget)}</p><p id="error" role="alert">${x(note)}</p></div>
      <button class="primary" type="submit" ${index.active ? 'disabled' : ''}>${icon('play', 16)}${index.active ? '已有任务运行中' : '开始探索'}</button>`
    }
    </div></form>`,
    'setup-dialog',
  )
}
function costMessage(budget) {
  if (!index.ready) return '未配置密钥，仅定位引文，不自动判读。探索记录保存在本机。'
  if (!Number(budget)) return '模型预算为零，仅定位引文，不自动判读。探索记录保存在本机。'
  return `公开论文题名与引文片段将发送至 ${x(index.provider || 'DeepSeek')}（${x(index.model || 'deepseek-flash')}）。模型调用上限 ${x(budget)} 次，按实际调用计费。`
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
    await boot(response.id)
    scrollTo(0, 0)
  } catch (e) {
    button.disabled = false
    $('error').textContent = e.message
  }
})
document.addEventListener(
  'toggle',
  (e) => {
    const id = e.target.id
    if (!id || e.target.tagName !== 'DETAILS') return
    if (e.target.open) expandedDetails.add(id)
    else expandedDetails.delete(id)
  },
  true,
)

document.addEventListener('input', (e) => {
  if (e.target.id === 'work') {
    work = e.target.value
    filter = '支持'
    selectedEvidence = ''
    processEvidence = ''
    render()
  }
  if (e.target.id === 'network') {
    showNetwork = e.target.checked
    render()
  }
  if (e.target.name === 'modelBudget') $('cost').innerHTML = costMessage(e.target.value)
  if (e.target.name === 'english') e.target.form.elements.profile.value = ''
})
document.addEventListener('click', async (event) => {
  if (event.target === dialog) {
    const rect = dialog.getBoundingClientRect()
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    )
      dialog.close()
  }
  const btn = event.target.closest('[data-act]')
  if (event.target === $('veil') || (btn && !btn.dataset.act.startsWith('group:')))
    document.body.classList.remove('opened')
  if (!btn) return
  const [op, arg] = btn.dataset.act.split(':')
  try {
    if (op === 'menu') {
      if (window.matchMedia('(max-width: 900px)').matches) {
        document.body.classList.add('opened')
        $('side').querySelector('.mobile').focus()
      } else document.body.classList.toggle('compact')
    }
    if (op === 'sort') {
      if (sortKey === arg && sortDir === -1) sortKey = ''
      else {
        sortDir = sortKey === arg ? -1 : 1
        sortKey = arg
      }
      render()
    }
    if (['pickwork', 'processwork', 'allworks', 'allprocess', 'process', 'workprocess'].includes(op))
      scrollTo(0, 0)
    if (op === 'open') {
      if (run?.id === arg) reset()
      await boot(arg)
      scrollTo(0, 0)
    }
    if (op === 'close') dialog.close()
    if (op === 'new') form(index.defaults)
    if (op === 'reuse') {
      const original = run.input
      form(
        { reading: 'cited', review: 'off', ...original, works: Math.max(2, original.works) },
        false,
        original.works < 2 ? '原探索仅选 1 篇。新探索至少需要 2 篇，请核对代表作上限和标题筛选。' : '',
      )
    }
    if (op === 'settings') form(run.input, true)
    if (op === 'guide')
      show(
        '使用说明',
        `<h4>查看引用证据</h4><p>在「引用影响分析」中点击代表作，选择图谱中的后续论文即可展开短引。箭头指向被引代表作。切换到列表可以直接查看作者、身份线索和页码。</p>
        <h4>理解核查结果</h4><p>正向支持包括明确评价、方法采用、数据复用或扩展。过滤表示未纳入正向结论，未知表示现有材料无法判断。统计只包含已核查样本。引用论文的署名不能代表作者个人的评价。</p>
        <h4>追溯判读过程</h4><p>在「过程」中选择代表作，按轮次查看选读、补查与停止原因。展开明细，点击后续论文可追溯判读和复审。旧档案中无法关联到具体论文的记录保留在全部分析过程中。E 编号只在当前探索内有效。</p>
        <h4>新建探索</h4><p>填写英文署名和机构，核对合作者、作者页和关键词。系统会先锁定至少两篇代表作，再逐篇检索后续论文。要查找较早年份或 ACL 以外的论文，请填写 OpenAlex 作者 ID。</p>
        <h4>配置与隐私</h4><p>点击「探索配置」可沿用当前参数创建独立记录。浏览归档不调用模型。新建时可展开「筛选、阅读与调用预算」调整策略和费用上限，模型调用次数设为 0 时只定位引文。</p>`,
      )
    if (op === 'group') {
      const key = historyGroups(index.list)[Number(arg)]?.key
      if (collapsedGroups.has(key)) collapsedGroups.delete(key)
      else collapsedGroups.add(key)
      render()
    }
    if (op === 'stage' && stage !== arg) {
      stage = arg
      view = 'result'
      processEvidence = ''
      render()
    }
    if (op === 'view' && view !== arg) {
      view = arg
      processEvidence = ''
      render()
    }
    if (op === 'filter') {
      filter = arg
      selectedEvidence = ''
      render()
    }
    if (op === 'pickwork') {
      work = run.works[Number(arg)]?.doi || ''
      stage = 'impact'
      view = 'result'
      filter = '支持'
      selectedEvidence = ''
      processEvidence = ''
      render()
    }
    if (op === 'processwork') {
      work = run.works[Number(arg)]?.doi || ''
      filter = '支持'
      selectedEvidence = ''
      stage = 'impact'
      view = 'process'
      processEvidence = ''
      render()
    }
    if (op === 'allworks') {
      work = ''
      selectedEvidence = ''
      processEvidence = ''
      render()
    }
    if (op === 'allprocess') {
      work = ''
      processEvidence = ''
      view = 'process'
      render()
    }
    if (op === 'clear') {
      filter = '全部'
      selectedEvidence = ''
      render()
    }
    if (op === 'format' && resultFormat !== arg) {
      resultFormat = arg
      render()
    }
    if (op === 'proof') {
      selectedEvidence = arg
      render()
      $('proof-pane')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      $('proof-pane')?.focus({ preventScroll: true })
    }
    if (op === 'unproof') {
      const previous = selectedEvidence
      selectedEvidence = ''
      render()
      $('main')
        .querySelector?.(`[data-act="proof:${CSS.escape(previous)}"]`)
        ?.focus()
    }
    if (op === 'detail') detail(arg)
    if (op === 'workprocess') {
      const entry = run.evidence.find((e) => e.id === processEvidence)
      const batch = entry && 'batch-' + run.works.indexOf(selectedWork()) + '-' + (entry.round || 0)
      if (batch) expandedDetails.add(batch)
      stage = 'impact'
      view = 'process'
      processEvidence = ''
      render()
      if (batch) $(batch)?.scrollIntoView({ block: 'start' })
    }
    if (op === 'process' || op === 'backproof') {
      const item = run.evidence.find((e) => e.id === arg)
      if (item) {
        work = item.target
        stage = 'impact'
        view = op === 'process' ? 'process' : 'result'
        processEvidence = op === 'process' ? item.id : ''
        selectedEvidence = item.id
        if (op === 'backproof') {
          filter = '全部'
          resultFormat = 'graph'
        }
        if (dialog.open) dialog.close()
        render()
        if (op === 'backproof') $('proof-pane')?.scrollIntoView({ block: 'center' })
      }
    }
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
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !dialog.open && document.body.classList.contains('opened')) {
    document.body.classList.remove('opened')
    $('main').querySelector('.menu').focus()
  }
})
boot().catch((e) => {
  $('main').textContent = e.message
})
