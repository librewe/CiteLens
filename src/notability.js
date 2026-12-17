export const notableCriterion = 'notable-positive-citation-v1'
export const positiveImpactTags = ['方法采用', '工作扩展', '数据复用', '正面评价']

/**
 * A paper-level judgement: the citing paper is positive evidence for the
 * target work AND a verified honour-directory scholar is on its author list.
 * It never claims that the scholar personally gave an endorsement.
 */
export function assessNotableCitation(item) {
  const verified = (item.people ?? []).filter((person) => person.confidence === 'verified')
  const tags = (item.tags ?? []).filter((tag) => positiveImpactTags.includes(tag))
  if (item.status !== '支持' || !verified.length || !tags.length) return null
  const scholars = verified.map((person) => {
    const authorPosition =
      person.authorPosition && person.authorPosition !== 'unknown' ? person.authorPosition : 'unknown'
    return {
      name: person.name,
      honor: person.honor || 'ACL Fellow',
      year: person.year ?? null,
      detail: person.detail || '',
      source: person.source || '',
      authorPosition,
      corresponding: Boolean(person.corresponding),
    }
  })
  const lead = scholars.some(
    (person) =>
      person.corresponding || person.authorPosition === 'first' || person.authorPosition === 'last',
  )
  const positioned = scholars.some(
    (person) => person.corresponding || person.authorPosition !== 'unknown',
  )
  return {
    criterion: notableCriterion,
    scope: 'paper',
    paperLevel: true,
    individualEndorsement: false,
    level: lead ? 'lead' : positioned ? 'coauthor' : 'unpositioned',
    positiveTags: tags,
    scholars,
  }
}

export function notableSummary(items) {
  const matched = items.filter((item) => assessNotableCitation(item))
  const tags = {},
    scholars = new Set()
  for (const item of matched) {
    const result = assessNotableCitation(item)
    for (const tag of result.positiveTags) tags[tag] = (tags[tag] || 0) + 1
    for (const person of result.scholars) scholars.add(person.name)
  }
  return {
    count: matched.length,
    leadCount: matched.filter((item) => assessNotableCitation(item).level === 'lead').length,
    evidenceIds: matched.map((item) => item.id),
    scholars: [...scholars],
    tags,
  }
}
