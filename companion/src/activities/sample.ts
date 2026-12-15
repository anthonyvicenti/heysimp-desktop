import type { AdviserJob, AdviserReply, ModulePlan } from '../contracts/modules.ts'

/** A deterministic explanation of the supplied example. No name inference or strategic recommendations. */
export function sampleAnswer(plan: ModulePlan, job: AdviserJob, ruleId?: string): AdviserReply {
  const { runId, snapshotId, revision, jobId } = job
  const ref = { runId, snapshotId, revision, jobId, protocol: 1 as const,
    ...(job.kind === 'question' ? { questionId: job.questionId } : {}) }
  const rule = plan.document.recipe.rules.find(item => item.id === ruleId)
  const answer = (text: string): AdviserReply => ({ ...ref, kind: 'answer', text: text.slice(0, 700) })
  const insufficient = (text: string): AdviserReply => ({ ...ref, kind: 'insufficient', text })
  if (job.kind === 'reaction') return rule ? answer(rule.sampleLine) : insufficient('No matching moment.')
  const q = job.question.toLowerCase()
  if (/\b(goal|aim|wanted)\b/.test(q)) return job.goal ? answer('Your goal was “' + job.goal + '”')
    : insufficient('I don’t have a goal for this run yet.')
  const rows = Object.entries(job.rows ?? {})
  const slot = /\bslot\s*(\d+|one|two|three)\b/.exec(q)?.[1]
  const matching = rows.filter(([id]) => q.includes(id.toLowerCase()))
  if (matching.length || slot || /\b(cards?|rows?|board|slots?)\b/.test(q)) {
    if (!rows.length) return insufficient('I couldn’t see any rows in that reading.')
    const index = Number(slot) || ['zero', 'one', 'two', 'three'].indexOf(slot ?? '')
    const descriptions = (matching.length ? matching : rows).map(([name, slots]) => {
      if (slot) return name + ' slot ' + slot + ' was ' + (slots[index - 1] ?? 'unreadable')
      return name + ' showed ' + (slots.map((s, i) => (i + 1) + ' ' + (s ?? 'unknown')).join(', ') || 'no items')
    })
    return answer(descriptions.join('. ') + '.')
  }
  const why = /\b(why|changed|happened|close|done|explain|notice)\b/.test(q)
  const relevant = Object.keys(job.facts).filter(field => q.includes(field.toLowerCase()))
  if (!why && !relevant.length && !/\b(what|how many|where|which)\b/.test(q)) {
    return insufficient('This scripted replay can explain a moment, a visible field, a slot or your goal.')
  }
  const rulePredicates = rule ? [...(rule.all ?? []), ...(rule.any ?? [])] : []
  const fields = why && rule ? rulePredicates.map(p => p.field) : relevant.length ? relevant : Object.keys(job.facts)
  const details = [...new Set(fields)].map(key => {
    const label = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' ').toLowerCase()
    const value = job.facts[key]
    if (value == null) return 'I couldn’t read ' + label
    if (why && rulePredicates.some(p => p.field === key && (p.op === 'crossDownTo' || p.op === 'crossBelow'))) {
      return 'we were down to ' + value + ' ' + label
    }
    return label + ' stood at ' + value
  })
  return answer((why && rule ? 'I cheered because ' : 'From what I could see, ') + details.join(' and ') + '.'
    + (why && job.goal ? ' You said “' + job.goal + '”' : ''))
}
