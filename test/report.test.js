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
  assert.doesNotMatch($('#summary').text(), /Person B|Person C|正面评价/)
  assert.match($('#w1').text(), /已过滤 1 篇/)
  assert.match($('#w1').text(), /尚无法判断用途 1 篇/)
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
