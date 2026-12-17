import test from 'node:test'
import assert from 'node:assert/strict'
import { locate, readPdf } from '../src/reader.js'
import { verifyDecision } from '../src/agent.js'

const target = {
  title: 'DText: A Multilingual Dataset for Text Generation',
  year: 2021,
  authors: ['Lu Chen', 'Alex Li', 'Harvey Wu'],
  doi: '10.0000/fake.01234',
}
const ref =
  'Lu Chen, Alex Li, and Harvey Wu. 2021. DText: A Multi-\nlingual Dataset for Text Generation. In ACL.'

test('matches body mentions, removes line wraps and excludes the bibliography', () => {
  const out = locate(
    [
      '1 Introduction\nOther methods include Chen et al. (2021).',
      '3.2 Evaluation\nWe use DText (Chen et al., 2021) to train our model and evaluate its accuracy.',
      'References\n' + ref + '\nSomeone cites Chen et al. (2021).',
    ],
    target,
  )
  assert.equal(out.reason, '')
  assert.equal(out.anchor, 'Chen 2021')
  assert.match(out.reference, /Multilingual Dataset/)
  assert.equal(out.windows.length, 2)
  assert.equal(out.windows[0].page, 2)
  assert.equal(out.windows[0].section, '3.2 Evaluation')
  for (const w of out.windows) {
    assert.ok(w.context.includes(w.marker))
    assert.ok(w.expanded.includes(w.context))
    assert.doesNotMatch(w.context, /References/)
  }
})

test('an exact quote may use another verified citation marker in the same window', () => {
  const quote = 'Chen et al. (2021) describe a two-stage pipeline and its limits.'
  const other = 'Chen et al. (2021a) describe a different pipeline.'
  const out = locate(
    ['Earlier work (Chen et al., 2021) is introduced here. ' + quote + ' ' + other, 'References\n' + ref],
    target,
  )
  assert.equal(out.windows.length, 1)
  assert.equal(out.windows[0].marker, 'Chen et al., 2021)')
  const decision = { action: 'decide', index: 0, tags: ['背景提及'], reason: '引用介绍两阶段流程。' }
  const accepted = verifyDecision({ ...decision, quote }, out.windows)
  assert.equal(accepted.status, '过滤')
  assert.equal(accepted.marker, 'Chen et al. (2021)')
  for (const invalid of [other, quote.replace('describe', 'develop')]) {
    assert.equal(typeof verifyDecision({ ...decision, quote: invalid }, out.windows), 'string')
  }
})

test('bracketed range matches only the correct numbered entry', () => {
  const refs =
    'Bibliography\n[1] Jane Kim, 2019. Other.\n[7] L. Chen, A. Li and H. Wu. ' +
    target.title +
    '. Proceedings of ACL, 2021.\n[8] J. Smith, 2022. Yet another.'
  const out = locate(['No [17].', 'We adopted the models [2, 6–9].', refs], target)
  assert.equal(out.anchor, '7')
  assert.deepEqual(
    out.windows.map((w) => w.marker),
    ['[2, 6–9]'],
  )
  assert.ok(out.reference.endsWith('2021'))
})

test('same surname and year require distinguishing suffixes', () => {
  const other = 'Wei Chen and Xin Zhang. 2021. An unrelated paper.'
  const ambiguous = locate(['Chen et al. (2021).\nReferences\n' + ref + '\n' + other], target)
  assert.match(ambiguous.reason, /同姓同年/)
  assert.equal(ambiguous.windows.length, 0)
  const refs = 'References\n' + ref.replace('2021', '2021b') + '\n' + other.replace('2021', '2021a')
  const out = locate(['Chen et al. (2021a)', 'Chen et al. (2021b)', refs], target)
  assert.deepEqual(
    out.windows.map((w) => w.page),
    [2],
  )
})

test('ICLR author-year suffix after a venue year disambiguates appendix evidence', () => {
  const pages = [
    'Chen et al. (2021a) introduced an unrelated method.',
    'REFERENCES\nEva Chen, Lisa Fox. Another method. 2021a.\nLu Chen, Alex Li, Harvey Wu.\n' +
      target.title +
      '. In Proceedings of the 2021\nConference on Text, pp. 123–130, 2021b.',
    'Published as a conference paper at ICLR 2024\nA ADDITIONAL EXPERIMENTS\n' +
      'We test the model on DText (Chen et al., 2021b).',
  ]
  const out = locate(pages, target)
  assert.equal(out.anchor, 'Chen 2021b')
  assert.deepEqual(
    out.windows.map((w) => w.page),
    [3],
  )
  assert.match(out.windows[0].section, /ADDITIONAL EXPERIMENTS/)
  assert.doesNotMatch(out.windows[0].expanded, /Proceedings/)
})

test('letter-number bibliography identifiers and post-reference tables', () => {
  const pages = [
    'A Fine, Fine School\nDText [CLW+21] is a resource.',
    'References\n[CLW+21] Lu Chen, Alex Li, and Harvey Wu. ' +
      target.title +
      '. Proceedings of the 2021 conference.',
    'A.1 Dataset Collection\nDText [CLW+21] was excluded.',
  ]
  const out = locate(pages, target)
  assert.equal(out.anchor, 'CLW+21')
  assert.deepEqual(
    out.windows.map((w) => w.marker),
    ['[CLW+21]', '[CLW+21]'],
  )
  assert.equal(out.windows.find((w) => w.page === 1).section, '正文')
  assert.equal(out.windows.find((w) => w.page === 3).section, 'A.1 Dataset Collection')
})

test('no claim on unbound model names, missing text or unresolved references', () => {
  for (const pages of [
    [],
    [''],
    ['DText (Chen et al., 2021)'],
    ['See Chen et al. (2021).\nReferences\nUnrelated works.'],
    ['DText\nReferences\n' + ref],
    ['Chen et al. (2021)\nReferences\n' + ref.replace('Chen', 'Chan')],
    ['Chen et al. (2021)\nReferences\n' + ref.replace('2021', '2010')],
  ]) {
    const out = locate(pages, target)
    assert.equal(out.windows.length, 0)
    assert.ok(out.reason)
  }
})

test('linked name allows a later use and nearby mentions are collapsed', () => {
  const out = locate(
    [
      'DText (Chen et al., 2021) by Chen et al. (2021).',
      'We use DText in every experiment.',
      'References\n' + ref,
    ],
    target,
  )
  assert.deepEqual(
    out.windows.map((w) => w.page),
    [1, 2],
  )
  assert.equal(out.windows[1].marker, 'DText')
})

test('cannot borrow authorship from the previous entry or link a different acronym', () => {
  const refs = 'References\nLu Chen. 2021. Another paper.\nJane Doe. 2021. ' + target.title
  assert.equal(locate(['Chen et al. (2021)', refs], target).windows.length, 0)
  const out = locate(
    ['DText and XYZ (Chen et al., 2021).', 'We adopt DText.', 'References\n' + ref],
    target,
  )
  assert.deepEqual(
    out.windows.map((w) => w.page),
    [1],
  )
})

test('preserves one direct marker among numerous later dataset mentions', () => {
  const later = Array.from(
    { length: 12 },
    (_, i) => 'Our model ' + i + ' is trained on the dataset DText. We evaluate and use our baseline.',
  )
  const out = locate(['DText (Chen et al., 2021).', ...later, 'References\n' + ref], target)
  assert.equal(out.windows.length, 8)
  assert.ok(out.windows.some((w) => w.marker.includes('Chen')))
})

test('caps windows and preserves exact markers near page boundaries', () => {
  const pages = Array.from(
    { length: 15 },
    (_, i) =>
      'Page ' + i + ' Example '.repeat(20 * i) + 'Chen et al. (2021) example ' + i + ' text '.repeat(300),
  )
  const out = locate([...pages, 'References\n' + ref], target)
  assert.equal(out.windows.length, 8)
  for (const w of out.windows) {
    assert.ok(w.context.length <= 460 && w.expanded.length <= 1400)
    assert.ok(w.context.includes(w.marker) && w.expanded.includes(w.context))
  }
})

test('parses in-memory PDF bytes, leaves the caller buffer intact', async () => {
  const lines = [
    'We adopt DText (Chen et al., 2021).',
    'References',
    'Lu Chen, Alex Li, and Harvey Wu. 2021.',
    target.title + '.',
  ]
  const stream =
    'BT /F1 11 Tf 30 730 Td 18 TL ' +
    lines.map((s) => '(' + s.replace(/[()]/g, '\\$&') + ') Tj T*').join(' ') +
    ' ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
  ]
  let pdf = '%PDF-1.4\n'
  let xref = 'xref\n0 6\n0000000000 65535 f \n'
  objects.forEach((obj, index) => {
    xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n'
    pdf += index + 1 + ' 0 obj\n' + obj + '\nendobj\n'
  })
  const bytes = Buffer.from(
    pdf + xref + 'trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n' + pdf.length + '\n%%EOF',
  )
  const out = await readPdf(bytes, target)
  assert.equal(bytes.slice(0, 4).toString(), '%PDF')
  assert.match(out.head, /^We adopt DText/)
  assert.ok(out.head.length <= 1200)
  assert.equal(out.windows.length, 1, out.reason)
  assert.match(out.windows[0].context, /We adopt DText/)
})

test('a numeric range in the same window may bind its included numbered entry', () => {
  const refs =
    'Bibliography\n[1] Jane Kim, 2019. Other.\n[7] L. Chen, A. Li and H. Wu. ' +
    target.title +
    '. Proceedings of ACL, 2021.\n[8] J. Smith, 2022. Yet another.'
  const page = 'Earlier work [7] is reviewed. We surveyed models [2]–[9] for text-to-SQL.'
  const quote = 'We surveyed models [2]–[9] for text-to-SQL.'
  const out = locate([page, refs], target)
  assert.equal(out.windows.length, 1)
  assert.equal(out.windows[0].marker, '[7]')
  assert.deepEqual(out.windows[0].alternateMarkers, ['[2]–[9]'])
  const decision = { action: 'decide', index: 0, tags: ['背景提及'], reason: '引用介绍了相关模型的背景。' }
  const accepted = verifyDecision({ ...decision, quote }, out.windows)
  assert.equal(accepted.status, '过滤')
  assert.equal(accepted.marker, '[2]–[9]')
  assert.equal(typeof verifyDecision({ ...decision, quote: quote.replace('[2]–[9]', '[10]–[19]') }, out.windows), 'string')
})
