import { randomUUID } from 'node:crypto'
import { matchesFirstOffer, type FirstOffer, type HostAction, type LocalSetup, type SceneStore } from '../contracts/index.ts'
import { previewSwitch } from '../context/index.ts'
import { textReadiness, type DeviceInventory } from '../devices/index.ts'
import { decideRoute } from '../policy/index.ts'
import type { localServices } from './local.ts'

type Local = ReturnType<typeof localServices>
type FirstSend = Extract<HostAction, { type: 'firstSend' }>
const identity = (item: DeviceInventory['writers'][number]) =>
  JSON.stringify([item.model, item.digest, item.availability.storageBytes])

/** An offer only describes one pristine scene. A check alone never selects or grants a writer. */
export function firstChat(db: SceneStore, local: Local, now: () => number) {
  let offered: (FirstOffer & { identity: string }) | undefined
  let offline = false
  let state: LocalSetup = { state: 'idle' }

  function reset() {
    offline = false
    offered = undefined
    state = { state: 'idle' }
  }
  function failed(reason: string, remedy = 'Check again to review the current model. Your draft is still here.') {
    offered = undefined
    state = { state: 'failed', reason, remedy }
  }
  async function check(id: string, signal: AbortSignal) {
    reset()
    state = { state: 'checking' }
    const listing = await local.checkText(signal)
    signal.throwIfAborted()
    const scene = db.readScene(id)
    const ready = textReadiness(listing, scene.writer?.id)
    offline = ready.state === 'offline' && !scene.writer && !scene.exchanges.length && db.reconcile(id).state === 'none'
    if (ready.state === 'selected') {
      reset()
      return true
    }
    if (ready.state !== 'one' && ready.state !== 'several') {
      state = { state: 'missing', reason: ready.reason, remedy: ready.next }
      return false
    }
    if (ready.state === 'several' || scene.writer || scene.exchanges.length || db.reconcile(id).state !== 'none') {
      state = { state: 'choose', choiceIds: listing.writers.map(item => item.availability.destination.id) }
      return false
    }
    const item = listing.writers[0]
    const choiceId = item.availability.destination.id
    const offerId = randomUUID()
    offered = { choiceId, identity: identity(item), offerId, sceneId: id, sceneRevision: scene.revision,
      generation: scene.generation, expiresAt: now() + 30_000 }
    state = { state: 'ready', choiceId, offerId,
      sharing: 'When you send, Ollama receives your line, character and approved facts. This PC saves the chat.' }
    return true
  }

  async function confirm(action: FirstSend, id: string, revision: () => number, signal: AbortSignal) {
    const offer = offered
    const current = () => matchesFirstOffer(action, offer, revision(), db.readScene(id), db.reconcile(id), now())
    if (!offer || !current()) return false
    offered = undefined
    const listing = await local.checkText(signal)
    signal.throwIfAborted()
    const item = listing.writers.find(row => row.availability.destination.id === offer.choiceId)
    const writer = local.writers().find(row => row.id === offer.choiceId)
    if (!current() || !item || identity(item) !== offer.identity || !writer || writer.route.destination.kind !== 'device'
      || !writer.choice.availability.offline || writer.choice.availability.status !== 'ready') return false
    const route = writer.route
    const decision = decideRoute({ ...route, declared: route, localOnly: true, available: true,
      now: now(), grants: db.readGrants() })
    if (!decision.allowed && decision.reason !== 'grant-required') return false
    const scene = db.readScene(id)
    const proposal = previewSwitch(scene, writer)
    db.switchWriter(id, scene.revision, proposal.binding)
    if (!decision.allowed) db.updateGrant({ ...route, id: 'writer:' + route.destination.id, revoked: false })
    db.savePreferences({ ...db.readPreferences(), sceneId: id })
    reset()
    return true
  }
  return { offline: () => offline, check, confirm, failed, reset, view: () => state }
}
