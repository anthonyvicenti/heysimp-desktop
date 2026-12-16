import type { WorkingCopy, Field, Condition } from '../../studio/index.ts'
import { addDropExample, defaultValue, nextName, removeField, removeRule, renameField } from '../../studio/index.ts'
import type { Form } from './form.ts'

export function overview(work: WorkingCopy, f: Form) {
  const { el, text, grid, toggle } = f
  const root = el('section')
  root.append(el('h2', 'Describe your activity'),
    text('Title', 'title', work.title, v => work.title = v),
    text('What does this module do?', 'summary', work.summary, v => work.summary = v, 300),
    text('What should your companion notice?', 'recipe.context', work.recipe.context, v => work.recipe.context = v, 2048),
    text('When should they speak or stay quiet?', 'recipe.feedback', work.recipe.feedback, v => work.recipe.feedback = v, 1024),
    toggle('Allow others to remix with credit', 'remix', work.remix === 'with-credit',
      v => work.remix = v ? 'with-credit' : 'closed'))
  if (work.derivedFrom) root.append(el('p', 'Based on ' + work.derivedFrom.qualifiedId + ' · ' + work.derivedFrom.edition +
    ' by ' + work.derivedFrom.credit))
  root.append(el('h3', 'Sharing details'), el('p', 'Keep both IDs to update the same activity. Increase the edition for each release.'),
    grid(text('Publisher ID', 'publisherId', work.publisherId, v => work.publisherId = v, 128),
      text('Module ID', 'moduleId', work.moduleId, v => work.moduleId = v, 128),
      text('Edition', 'edition', work.edition, v => work.edition = v, 64)))
  return root
}

const specs: Record<Field['type'], string> = {
  integer: 'Whole number', number: 'Number', choice: 'One of a list', boolean: 'Yes or no', text: 'Words',
}
function defaultSpec(type: Field['type']): Field {
  if (type === 'integer' || type === 'number') return { type, min: 0, max: 100 }
  if (type === 'choice') return { type, values: ['first', 'second'] }
  return { type }
}

export function observations(work: WorkingCopy, f: Form) {
  const { el, modify, grid, select, toggle, text, number } = f
  const root = el('section')
  const { recipe } = work
  const { reader } = recipe
  const { fields, rows = [] } = reader
  root.append(el('h2', 'What can it see?'), el('p', 'Every activity can use a scripted replay. The player approves any real source separately.'))
  const choices = reader.kind === 'visual' ? ['image', 'window'] as const : ['connector'] as const
  const inputs = grid()
  for (const input of choices) inputs.append(toggle(
    { image: 'Supplied image', window: 'Selected window', connector: 'External connector' }[input],
    'recipe.reader.inputs.' + input, reader.inputs.includes(input),
    v => reader.inputs = v ? [...reader.inputs, input] : reader.inputs.filter(i => i !== input)))
  root.append(inputs, el('h3', 'Observations'))
  for (const [name, spec] of Object.entries(fields)) {
    const path = 'recipe.reader.fields.' + name
    const group = el('fieldset')
    group.append(el('legend', name), grid(
      text('Field name', path, name, value => renameField(work, name, value), 64, true),
      select('Type', path + '.type', spec.type, specs, type => fields[name] = defaultSpec(type as Field['type']))))
    if ('min' in spec) group.append(grid(number('Minimum', path + '.min', spec.min, value => spec.min = value),
      number('Maximum', path + '.max', spec.max, value => spec.max = value)))
    if (spec.type === 'choice') group.append(text('Options, one per line', path + '.values', spec.values.join('\n'),
      value => spec.values = value.split('\n').map(v => v.trim()), 5200))
    if (Object.keys(fields).length > 1) group.append(modify('Remove field', () => removeField(work, name), path + '.remove'))
    root.append(group)
  }
  if (Object.keys(fields).length < 32) root.append(modify('Add field', () => {
    fields[nextName('field', Object.keys(fields))] = defaultSpec('integer')
  }, 'add-field'))
  root.append(el('h3', 'Ordered rows'), el('p', 'Add a location hint for each row. A choice field called phase can restrict when a row is visible.'))
  rows.forEach((row, index) => {
    const path = 'recipe.reader.rows[' + index + ']'
    const group = el('fieldset')
    group.append(el('legend', 'Row ' + (index + 1)), text('Name', path + '.id', row.id, name => {
      if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(name) || Object.hasOwn(Object.prototype, name)
        || rows.some(other => other !== row && other.id === name)) throw Error('Use a unique row name starting with a letter.')
      for (const { steps } of work.examples) for (const step of steps) {
        if (step.rows && Object.hasOwn(step.rows, row.id) && name !== row.id) {
          step.rows[name] = step.rows[row.id]
          delete step.rows[row.id]
        }
      }
      row.id = name
    }, 64, true), text('Where should the reader look?', path + '.hint', row.hint, value => row.hint = value, 256))
    const phases = fields.phase?.type === 'choice' ? fields.phase.values : []
    group.append(select('Visible during', path + '.when', row.when ?? '',
      { '': 'Any phase', ...Object.fromEntries(phases.map(p => [p, p])) },
      value => { if (value) row.when = value; else delete row.when }),
    modify('Remove row', () => {
      rows.splice(index, 1)
      for (const { steps } of work.examples) for (const step of steps) if (step.rows) delete step.rows[row.id]
    }, path + '.remove'))
    root.append(group)
  })
  if (rows.length < 8) root.append(modify('Add row', () => {
    reader.rows = [...rows, { id: nextName('row', rows.map(r => r.id)), hint: 'Read from left to right.' }]
  }, 'add-row'))
  root.append(
    el('h3', 'Optional references'),
    el('p', 'Namespaced reference keys (for example studio.guide), one per line. A source must be available before supporting a claim.'),
    text('Reference keys', 'recipe.references', (recipe.references ?? []).join('\n'), value => {
      const next = value.split('\n').map(v => v.trim()).filter(Boolean)
      if (next.length) recipe.references = next
      else delete recipe.references
    }, 600),
  )
  return root
}

const numericOps = new Set(['gt', 'gte', 'lt', 'lte', 'crossDownTo', 'crossBelow', 'crossAbove'])
function condition(field: string, spec: Field, op: string): Condition {
  const value = defaultValue(spec)
  if (op === 'eq' || op === 'neq') return { field, op, value }
  if (numericOps.has(op) && typeof value === 'number') {
    return { field, op: op as 'gt' | 'gte' | 'lt' | 'lte' | 'crossDownTo' | 'crossBelow' | 'crossAbove', value }
  }
  return { field, op: 'changed' }
}

export function rules(work: WorkingCopy, f: Form, example: (n: number) => void) {
  const { el, modify, grid, select, text, number, scalar } = f
  const root = el('section')
  const { reader, rules } = work.recipe
  const { fields } = reader
  root.append(
    el('h2', 'Choose a moment'),
    el('p', 'Match all listed conditions, any alternative condition, or both. An unknown reading waits for confirmation.'),
  )
  rules.forEach((rule, i) => {
    const path = 'recipe.rules[' + i + ']'
    const box = el('fieldset')
    box.append(el('legend', 'Rule ' + (i + 1)), text('Rule name', path + '.id', rule.id, id => {
      if (rules.some(other => rule !== other && other.id === id)) throw Error('Use a unique rule name.')
      for (const item of work.examples) for (const step of item.steps) {
        step.expect = step.expect.map(key => key === rule.id ? id : key)
      }
      rule.id = id
    }, 64, true))
    const allList = rule.all ?? []
    const anyList = rule.any ?? []
    const totalConditions = allList.length + anyList.length
    const drawBranch = (branch: 'all' | 'any', items: readonly Condition[]) => {
      items.forEach((p, j) => {
        const spec = fields[p.field]
        const key = `${path}.${branch}[${j}]`
        const ops: Record<string, string> = { changed: 'Changes', eq: 'Equals', neq: 'Does not equal' }
        if (spec && 'min' in spec) {
          Object.assign(ops, {
            gt: 'Greater than',
            gte: 'At least',
            lt: 'Less than',
            lte: 'At most',
            crossBelow: 'Crosses below',
            crossAbove: 'Crosses above',
            crossDownTo: 'Drops to exactly',
          })
        }
        const label = branch === 'all'
          ? (j ? 'And' : 'When')
          : (j ? 'Or' : (allList.length ? 'And any of' : 'When any of'))
        const row = grid(
          select(label, key + '.field', p.field, Object.fromEntries(Object.keys(fields).map(k => [k, k])),
            field => {
              const target = rule[branch]
              if (target) target[j] = condition(field, fields[field], p.op)
            }),
          select('Change', key + '.op', p.op, ops, op => {
            const target = rule[branch]
            if (target) target[j] = condition(p.field, spec, op)
          }))
        if (p.op !== 'changed') row.append(scalar('Value', key + '.value', p.value, spec,
          value => { p.value = value ?? '' }, false))
        box.append(row)
        if (totalConditions > 1) {
          box.append(modify('Remove condition', () => {
            const target = rule[branch]
            if (!target) return
            target.splice(j, 1)
            if (target.length === 0) delete rule[branch]
          }, key + '.remove'))
        }
        if (p.op === 'crossDownTo' || p.op === 'crossBelow') {
          box.append(modify('Add a test drop', () => {
            addDropExample(work, i, j, branch)
            example(work.examples.length - 1)
          }, key + '.drop'), el('small', 'Generates a replay testing a drop across this threshold.'))
        }
      })
    }
    drawBranch('all', allList)
    drawBranch('any', anyList)
    if (allList.length < 8) box.append(modify('Add condition', () => {
      if (!rule.all) rule.all = []
      rule.all.push({ field: Object.keys(fields)[0], op: 'changed' })
    }, path + '.add'))
    if (anyList.length < 8) box.append(modify('Add alternative', () => {
      if (!rule.any) rule.any = []
      rule.any.push({ field: Object.keys(fields)[0], op: 'changed' })
    }, path + '.addAny'))
    box.append(text('Sample caption', path + '.sampleLine', rule.sampleLine, value => rule.sampleLine = value, 240),
      grid(select('Frequency', path + '.frequency', rule.frequency, {
        oncePerRun: 'Once per run',
        ...(work.recipe.roundEnd ? { oncePerMatch: 'Once per match' } : {}),
        perOccurrence: 'Each occurrence',
      },
        value => {
          rule.frequency = value === 'perOccurrence' ? value : value === 'oncePerMatch' ? 'oncePerMatch' : 'oncePerRun'
          if (rule.frequency !== 'perOccurrence') delete rule.cooldownMs
        }),
      number('Expires after (seconds)', path + '.ttlMs', rule.ttlMs / 1000, value => rule.ttlMs = Math.round(value * 1000))))
    if (rule.frequency === 'perOccurrence') box.append(number('Cooldown (seconds)', path + '.cooldownMs',
      (rule.cooldownMs ?? 0) / 1000, value => rule.cooldownMs = Math.round(value * 1000)))
    if (rules.length > 1) box.append(modify('Remove rule', () => removeRule(work, i), path + '.remove'))
    root.append(box)
  })
  if (rules.length < 32) root.append(modify('Add rule', () => {
    rules.push({ id: nextName('rule', rules.map(rule => rule.id)), sampleLine: 'Something changed!',
      frequency: 'oncePerRun', ttlMs: 5000, all: [{ field: Object.keys(fields)[0], op: 'changed' }] })
  }, 'add-rule'))
  return root
}
