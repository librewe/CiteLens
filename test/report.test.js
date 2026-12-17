import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load } from 'cheerio'
import { renderReport } from '../src/report.js'

const run = {
  status: 'partial',
  createdAt: '2026-01-01T00:00:00Z',
  input: { name: '老师', source: 'both' },
  works: [
    { doi: '10.1/A', title: 'Dataset' },
    { doi: '10.1/B', title: 'Model' },
  ],
  evidence: [
    {
      id: 'E01',
      target: '10.1/A',
      title: 'Paper',
      quote: 'We used Set A.',
      marker: 'Set A',
      context: 'We used Set A. More.',
      pdf: 'https://example.org/paper.pdf#old',
      page: 7,
      tags: ['数据复用'],
      status: '支持',
      reason: '仅使用数据集',
      people: [
        { name: 'Person A', confidence: 'verified' },
        { name: 'Person B', confidence: 'possible' },
      ],
    },
    {
      id: 'E02',
      target: '10.1/B',
      tags: ['背景提及'],
      status: '过滤',
      people: [{ name: 'Person C', confidence: 'verified' }],
    },
    { id: 'E03', target: '10.1/B', tags: ['用途未知'], status: '未知' },
  ],
  stats: { found: 12, eligible: 5, unique: 10, checked: 2, supported: 1, filtered: 1, unknown: 1 },
  events: [{ stage: '核查', action: '扩读', detail: '短引语义不明' }],
}

test('报告按代表作隔离结论，保留过滤和未知，名录同名不能升级', () => {
  const $ = load(renderReport(run))
  assert.match($('#w0').text(), /数据复用.*仅使用数据集/)
  assert.match($('#w0').text(), /Person A/)
  assert.equal($('#w0 .notable-note').length, 1)
  assert.match(
    $('#w0 .notable-note').text(),
    /知名学者正向引用（论文层面）.*ACL Fellow.*不能据此推断该学者个人意见/,
  )
  assert.equal($('#w1 .notable-note').length, 0)
  assert.doesNotMatch($('#summary').text(), /Person B|Person C|正面评价/)
  assert.match($('#w1').text(), /已过滤 1 篇/)
  assert.match($('#w1').text(), /尚无法判断用途 1 篇/)
  assert.match($('#w1 .finding').text(), /尚未取得可计入的支持性证据.*不等于相关影响不存在/)
  assert.match($('#w1 .finding').text(), /背景提及.*\[E02\]/)
  assert.match($('#w1 .finding').text(), /用途未知.*不计入正向统计/)
  assert.equal($('#evidence article').length, 3)
  assert.equal($('#e0 blockquote mark').text(), 'Set A')
  assert.equal($('#e0 blockquote').text(), 'We used Set A.')
  assert.equal($('#e0 a[href="https://example.org/paper.pdf#page=7"]').length, 1)
  assert.match($('#scope').text(), /短引语义不明/)
  for (const a of $('a[href^="#"]').toArray()) assert.equal($($(a).attr('href')).length, 1)
})

test('独立 HTML 不执行来自模型、论文、用户或 URL 的脚本', () => {
  const unsafe = '</title><script>alert("x")</script><img onerror=alert()>'
  const url = 'javascript:alert(1)'
  const $ = load(
    renderReport({
      ...run,
      input: { name: unsafe, profile: url },
      issues: [unsafe],
      evidence: [
        {
          id: unsafe,
          title: unsafe,
          tags: [unsafe],
          reason: unsafe,
          url,
          pdf: url,
          context: unsafe,
          marker: 'script',
          people: [{ name: unsafe, source: url }],
        },
      ],
    }),
  )
  assert.equal($('script,img,[onerror],a[href^="javascript:"]').length, 0)
  assert.ok($('body').text().includes(unsafe))
})

test('运行失败且字段缺失时不生成影响力判断', () => {
  const $ = load(renderReport({ status: 'failed' }))
  assert.match($('body').text(), /运行失败/)
  assert.match($('body').text(), /无法形成影响力判断/)
  assert.doesNotMatch($('body').text(), /undefined|NaN|null/)
})

test('综合判断逐标签回链证据，并保留共同署名与荣誉年份的边界', () => {
  const detail = {
    ...run,
    stats: { found: 20, eligible: 8, unique: 16, checked: 3, supported: 2, filtered: 1, unknown: 1 },
    evidence: [
      {
        id: 'E01',
        target: '10.1/A',
        title: '\\textrm{Model}_{x}: A Very Useful Method',
        year: 2022,
        status: '支持',
        tags: ['方法采用', '正面评价'],
        reason: '后续论文明确采用并肯定该方法。',
        quote: 'We adopt Model x and find it effective.',
        marker: 'Model x',
        context: 'We adopt Model x and find it effective.',
        people: [
          {
            name: 'Fellow One',
            confidence: 'verified',
            year: 2025,
            source: 'https://example.org/fellows',
            detail: 'ACL Fellow · 2025',
          },
        ],
      },
      {
        id: 'E02',
        target: '10.1/A',
        year: 2023,
        status: '支持',
        tags: ['数据复用'],
        reason: '只使用配套数据。',
        people: [],
      },
      {
        id: 'E03',
        target: '10.1/A',
        year: 2024,
        status: '过滤',
        tags: ['基线比较', '局限讨论'],
        reason: '仅作对比。',
        people: [],
      },
      { id: 'E04', target: '10.1/A', year: 2024, status: '未知', tags: ['用途未知'], people: [] },
    ],
  }
  const $ = load(renderReport(detail))
  const finding = $('#w0 .finding')
  assert.match(finding.text(), /实际核查 4 篇/)
  assert.match(finding.text(), /方法采用.*明确采用原方法.*\[E01\]/)
  assert.match(finding.text(), /数据复用.*不等同于方法采用.*\[E02\]/)
  assert.match(finding.text(), /正面评价.*明确正面评价.*\[E01\]/)
  assert.match(finding.text(), /过滤 1 篇.*基线比较.*局限讨论.*\[E03\]/)
  assert.match(finding.text(), /用途未知.*不计入正向统计/)
  assert.match(
    finding.text(),
    /支持性证据中有 1 篇.*ACL Fellow.*晚于引用论文索引年份.*不等于该学者个人给出肯定评价/,
  )
  assert.match($('dl').text(), /知名学者正向\s*1/)
  assert.match(
    $('#e0 .notable-note').text(),
    /知名学者正向引用（论文层面）.*ACL Fellow.*这不等于该学者个人给出显性评价/,
  )
  assert.deepEqual(
    [
      ...new Set(
        finding
          .find('a.ref')
          .map((_, el) => $(el).attr('href'))
          .get(),
      ),
    ].sort(),
    ['#e0', '#e1', '#e2'],
  )
  assert.equal($('#e0 h3').text(), 'Model x: A Very Useful Method')
  assert.doesNotMatch($('body').text(), /textrm|_\{x\}/)
})
