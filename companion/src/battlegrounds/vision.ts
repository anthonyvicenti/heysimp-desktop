import type { NativeImage } from 'electron'
import type { Candidate, Fact, ReaderSpec, SourceFrame } from '../contracts/modules.ts'
import { cropImage, type Reading, type ollamaVision } from '../vision/index.ts'
import { formatSlot, readBoard } from './reader.ts'
import type { lobbyReader } from './lobby.ts'
import type { BoardWorkerClient } from './workerClient.ts'

export const boardPrompt = 'Hearthstone Battlegrounds. Read the visible phase. Omit unseen fields and their ' +
  'confidence scores. Never guess strength. Gold is the numerator, levelCost is the price above the star, ' +
  'tier is the small star count by Bob, refreshCost is above the arrow. Large selectable cards mean choice, ' +
  'not shop. Do not report lobby tiers unless explicitly shown as Tavern levels, never the 1-8 rankings. ' +
  'Use normalized vertical centers for lobby entries. Include only printed names or clearly recognized cards.'

const unnamed = /^(?:Golden )?\?(?: |$)/

export function combineReading(frame: SourceFrame, result: Reading, local?: Candidate): Candidate | undefined {
  if (local && local.facts.phase !== result.facts.phase) return local
  const facts: Record<string, Fact | null> = { ...result.facts, strength: null }
  // Only the local clock reader or a correction can shorten the move.
  delete facts.secondsLeft
  if (!facts.phase) return
  for (const [key, value] of Object.entries(local?.facts ?? {})) if (value != null) facts[key] = value
  const rows = { ...local?.rows }
  for (const [id, slots] of Object.entries(result.positions)) {
    if ((id === 'hand' || id === 'lobby') && facts.phase !== 'recruit' && facts.phase !== 'choice') continue
    const existing = rows[id]
    if (existing && slots.length !== existing.length) continue
    if (id === 'lobby' && (slots.length > 7 || typeof facts.players === 'number' && slots.length >= facts.players)) continue
    // A model's empty list can also mean it couldn't see through an
    // animation. Only an explicit correction may confirm a wipeout.
    if ((id === 'warband' || id === 'opponent') && (slots.length > 7 || facts.phase === 'combat' && !slots.length)) continue
    rows[id] = slots.map((slot, index) => {
      const before = existing?.[index]
      const name = slot.confidence >= .9 && slot.name && !/[\[\]\/]/.test(slot.name) ? slot.name.trim() : null
      if (id === 'lobby') return before ?? (name && /^[1-7]$/.test(name) ? name : null)
      if (before) {
        if (!name || !unnamed.test(before)) return before
        // A mismatched visible digit is evidence that the slots are misaligned.
        const stats = / (\d+|\?)\/(\d+|\?)/.exec(before)
        if (stats && [slot.attack, slot.health].some((v, i) =>
          v != null && stats[i + 1] !== '?' && Number(stats[i + 1]) !== v)) return before
        const merged = before.replace('?', () => name)
        return merged.length <= 120 ? merged : before
      }
      // Keep visible numbers even if the model couldn't name the portrait.
      if (slot.confidence < .8) return null
      const label = formatSlot(name, slot.attack, slot.health, slot.golden ? ['golden'] : [])
      return label && label.length <= 120 ? label : name
    })
  }
  return { ...frame, facts, rows }
}

/** Model-free by default. A selected local model gets at most one bounded
 * pass on unrecognized layouts or for extra Recruit fields like hand and
 * opponent tiers. It cannot replace a stronger local reading. */
export async function inspectBoard(frame: SourceFrame, picture: NativeImage, spec: ReaderSpec,
  signal: AbortSignal, reader?: ReturnType<typeof ollamaVision>, previewStill?: (local: Candidate) => void,
  notices?: ReturnType<typeof lobbyReader>, offload?: BoardWorkerClient) {
  signal.throwIfAborted()
  const { width, height } = picture.getSize()
  const scaled = height > 1440 || width > 3840
    ? picture.resize(width / 3840 > height / 1440 ? { width: 3840 } : { height: 1440 }) : picture
  const scaledSize = scaled.getSize()
  const data = scaled.toBitmap()
  let local: Candidate | undefined
  if (offload) {
    local = await offload.read(frame, scaledSize.width, scaledSize.height, data, spec, Boolean(notices), signal)
    signal.throwIfAborted()
  } else {
    try {
      local = readBoard(frame, { ...scaledSize, data }, spec, notices)
    } finally { data.fill(0) }
  }
  // A moving board can change faster than an optional model can finish.
  // Never hold a usable live caption behind an enrichment request.
  if (!reader || local && !previewStill) return local
  // A verified profile hides the Tavern. Do not try to fill in that board
  // from the unrelated price and damage numbers printed on the profile.
  if (local?.facts.phase === 'recruit' && !Object.hasOwn(local.facts, 'gold')) return local
  const incomplete = (id: string) => !local?.rows?.[id]?.every(s => s && !unnamed.test(s))
  if (local?.facts.phase === 'combat' && !incomplete('warband') && !incomplete('opponent')) return local
  const choiceHand = spec.rows?.some(r => r.id === 'hand' && (!r.when || r.when === 'choice'))
  if (local?.facts.phase === 'choice' && !incomplete('choices') && (!choiceHand || !incomplete('hand'))) return local
  if (local) {
    previewStill?.(local)
    signal.throwIfAborted()
  }
  const request: ReaderSpec = {
    ...spec,
    fields: Object.fromEntries(Object.entries(spec.fields)
      .filter(([id]) => id !== 'strength' && id !== 'secondsLeft' && (id === 'phase' || local?.facts[id] == null))),
    rows: spec.rows?.filter(row => !((row.id === 'hand' || row.id === 'lobby') && local?.facts.phase === 'combat') &&
      (!local || !row.when || row.when === local.facts.phase) &&
      incomplete(row.id)),
  }
  try {
    const result = await reader.read(frame, cropImage(scaled), request, signal)
    signal.throwIfAborted()
    return combineReading(frame, result, local)
  } catch (error) {
    if (!local || signal.aborted) throw error
    return local
  }
}
