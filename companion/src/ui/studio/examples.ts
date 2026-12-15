import type { WorkingCopy } from '../../studio/index.ts'
import type { Form } from './form.ts'

export function examples(work: WorkingCopy, f: Form, selected: number, choose: (index: number) => void) {
  const { el, text, number, toggle, modify, scalar, select, grid } = f
  const root = el('section')
  const { reader } = work.recipe
  const item = work.examples[selected]
  const path = 'examples[' + selected + ']'
  const count = work.examples.reduce((n, e) => n + e.steps.length, 0)
  root.append(el('h2', 'Build a replay'),
    el('p', 'Use invented examples. Anyone with your file can read these steps. Set the expected reactions before replaying.'))
  if (work.examples.length > 1) root.append(select('Example', 'example', String(selected),
    Object.fromEntries(work.examples.map((entry, i) => [i, (i + 1) + ' · ' + entry.name])),
    key => choose(Number(key))))
  root.append(text('Example name', path + '.name', item.name, value => item.name = value))
  item.steps.forEach((step, i) => {
    const key = path + '.steps[' + i + ']'
    const group = el('fieldset')
    group.append(el('legend', 'Step ' + (i + 1)), number('Time (seconds)', key + '.atMs', step.atMs / 1000,
      value => step.atMs = Math.round(value * 1000)))
    const fields = grid()
    for (const [name, spec] of Object.entries(reader.fields)) {
      fields.append(scalar(name, key + '.facts.' + name, step.facts[name], spec,
        value => step.facts[name] = value))
    }
    group.append(fields)
    for (const row of reader.rows ?? []) {
      const slots = step.rows?.[row.id]
      const rowKey = key + '.rows.' + row.id
      group.append(toggle('Visible row · ' + row.id, rowKey, !!slots, visible => {
        step.rows ??= {}
        if (visible) step.rows[row.id] = []
        else delete step.rows[row.id]
      }))
      if (!slots) continue
      group.append(el('small', 'Left to right. Keep unreadable slots empty to mark them unknown.'))
      const cards = grid()
      slots.forEach((slot, n) => cards.append(text('Slot ' + (n + 1), rowKey + '[' + n + ']', slot ?? '',
        value => slots[n] = value.trim() || null, 120)))
      group.append(cards)
      if (slots.length < 16) group.append(modify('Add slot', () => slots.push(null), rowKey + '.add'))
      if (slots.length) group.append(modify('Remove last slot', () => slots.pop(), rowKey + '.remove'))
    }
    group.append(el('h3', 'Expected reactions'))
    for (const rule of work.recipe.rules) group.append(toggle(rule.id, key + '.expect.' + rule.id, step.expect.includes(rule.id),
      checked => step.expect = checked ? [...step.expect, rule.id] : step.expect.filter(id => id !== rule.id)))
    if (item.steps.length > 1) group.append(modify('Remove step', () => item.steps.splice(i, 1), key + '.remove'))
    root.append(group)
  })
  if (count < 256) root.append(modify('Repeat last step', () => {
    const last = item.steps.at(-1)!
    item.steps.push({ ...JSON.parse(JSON.stringify(last)), atMs: last.atMs + 1000, expect: [] })
  }, 'copy-step'), modify('Add step', () => item.steps.push({ atMs: item.steps.at(-1)!.atMs + 1000, facts: {}, expect: [] }), 'add-step'),
  modify('Add example', () => {
    work.examples.push({ name: 'New example', steps: [{ atMs: 0, facts: {}, expect: [] }] })
    choose(work.examples.length - 1)
  }, 'add-example'))
  if (work.examples.length > 1) root.append(modify('Remove example', () => {
    work.examples.splice(selected, 1)
    choose(0)
  }, 'remove-example'))
  return root
}
