import type {
  Category, ContextBuilder, ContextInput, ContextResult, Exchange, FreshRequest,
  Pair, Scene, SwitchPreview, Transfer, Writer, WriterBinding,
} from '../contracts/index.ts'

function complete(pair: Exchange) {
  return Boolean(pair.user?.trim() && pair.assistant?.trim())
}

function pair({ user, assistant }: Exchange): Pair {
  return { user, assistant }
}

function nextSequence(scene: Scene) {
  return scene.exchanges.reduce((next, item) => Math.max(next, item.sequence + 1), 1)
}

function matches(binding: WriterBinding, writer: Writer) {
  const { destination } = writer.route
  return writer.route.capability === 'writer' && (writer.mode === 'fresh' || writer.mode === 'bound')
    && writer.id === binding.id && writer.mode === binding.mode
    && binding.destination.kind === destination.kind && binding.destination.id === destination.id
}

function validTransfer({ mode, firstSequence, transfer }: WriterBinding) {
  if (transfer.kind === 'none') return true
  if (mode === 'bound') return false // A bound recap is a separate message sent by the person.
  if (transfer.kind === 'recap') return typeof transfer.text === 'string' && Boolean(transfer.text.trim())
  return transfer.kind === 'range' && Number.isSafeInteger(transfer.from) && Number.isSafeInteger(transfer.to)
    && transfer.from >= 1 && transfer.from <= transfer.to && transfer.to < firstSequence
}

function permitted(exchange: Exchange, binding: WriterBinding) {
  const { transfer, firstSequence, id } = binding
  if (exchange.sequence >= firstSequence) return exchange.writerId === id
  return transfer.kind === 'range' && exchange.sequence >= transfer.from && exchange.sequence <= transfer.to
}

function categories(scene: Scene, binding: WriterBinding, history: readonly Pair[]) {
  const result: Category[] = ['text']
  if (binding.mode === 'fresh') {
    result.push('character')
    if (scene.pins.some(pin => pin.approved === true)) result.push('pins')
    if (history.length) result.push('history')
    if (binding.transfer.kind === 'recap') result.push('recap')
  }
  return result
}

export function buildContext({ scene, writer, signal, text, turnId }: ContextInput): ContextResult {
  const { writer: binding, revision } = scene
  if (!binding || !matches(binding, writer) || !Number.isSafeInteger(binding.firstSequence)
    || binding.firstSequence < 1 || binding.firstSequence > nextSequence(scene)) {
    return { ok: false, reason: 'invalid-binding' }
  }
  if (!validTransfer(binding)) return { ok: false, reason: 'invalid-transfer' }
  if (writer.mode === 'bound') {
    return { ok: true, mode: 'bound', binding, revision, categories: ['text'], request: { text, signal } }
  }

  const { name, role, opening, description, personality } = scene.character
  const character: FreshRequest['character'] = {
    name, role, opening,
    ...(description !== undefined ? { description } : {}),
    ...(personality !== undefined ? { personality } : {}),
    pins: scene.pins.filter(pin => pin.approved === true).map(pin => pin.text),
    ...(binding.transfer.kind === 'recap' ? { recap: binding.transfer.text } : {}),
  }
  const { budget } = writer
  const capacity = budget.limit - budget.reserve
  const history: Pair[] = []
  let units = budget.count({ character, history, text })
  if (!Number.isFinite(capacity) || budget.reserve < 0 || !Number.isFinite(units) || units < 0 || units > capacity) {
    return { ok: false, reason: 'over-budget' }
  }

  // Recount the entire request. Framing and token boundaries are model-specific.
  const eligible = scene.exchanges.filter(item =>
    item.turnId !== turnId && complete(item) && permitted(item, binding))
  eligible.sort((a, b) => b.sequence - a.sequence)
  for (const item of eligible) {
    const earlier = pair(item)
    const count = budget.count({ character, history: [earlier, ...history], text })
    if (!Number.isFinite(count) || count < 0 || count > capacity) break
    history.unshift(earlier)
    units = count
  }
  return {
    ok: true, mode: 'fresh', revision, binding, units, categories: categories(scene, binding, history),
    request: { character, history, text, signal },
  }
}

/** Shows what may be sent. Actual history may be shorter once the new line is budgeted. */
export function previewSwitch(scene: Scene, writer: Writer, transfer: Transfer = { kind: 'none' }): SwitchPreview {
  const binding: WriterBinding = {
    id: writer.id, mode: writer.mode, destination: { ...writer.route.destination },
    firstSequence: nextSequence(scene), transfer: { ...transfer },
  }
  if (!matches(binding, writer)) throw new RangeError('invalid-binding')
  if (!validTransfer(binding)) throw new RangeError('invalid-transfer')
  const turns = scene.exchanges.filter(complete).sort((a, b) => a.sequence - b.sequence)
  const history = turns.filter(item => permitted(item, binding)).map(pair)
  const last = turns.findLastIndex(item => item.writerId === writer.id)
  return {
    sceneId: scene.id, revision: scene.revision, binding, history,
    missed: writer.mode === 'bound' ? turns.length - last - 1 : 0,
    categories: categories(scene, binding, history),
  }
}

/** The host retains the preview and rechecks it immediately before switchWriter. */
export function isPreviewCurrent(preview: SwitchPreview, scene: Scene, writer: Writer) {
  return preview.sceneId === scene.id && preview.revision === scene.revision
    && matches(preview.binding, writer) && preview.binding.firstSequence === nextSequence(scene)
    && validTransfer(preview.binding)
}

export const contextBuilder: ContextBuilder = { build: buildContext, previewSwitch }
