import { deriveEntry } from '../contracts/index.ts'
import { createDictation, linuxCapture, type CaptureDriver } from '../audio/dictation.ts'
import { createReplyVoice } from '../voices/once.ts'
import { firstChat } from './first.ts'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type {
  Character, HostAction, HostView, Route, SceneStore, TurnEvent, SwitchPreview, Choice, VoiceSelection,
} from '../contracts/index.ts'
import type { DesktopContext, OpenDesktop } from '../desktop/index.ts'
import { openSceneStore } from '../storage/index.ts'
import { contextBuilder, isPreviewCurrent, previewSwitch } from '../context/index.ts'
import { decideRoute } from '../policy/index.ts'
import { createTurnController } from '../turns/index.ts'
import { sampleWriter } from '../writers/device/index.ts'
import type { SessionOffer } from '../writers/session/index.ts'
import { localServices, type LocalOptions } from './local.ts'
import { privateFiles, type Files } from './files.ts'
import { askDictation } from '../audio/ask.ts'
import { avatarLibrary } from '../avatar/index.ts'
import type { DesktopPersona, DirectAskResult } from '../activities/module.ts'
import { connectorStore } from '../connectors/store.ts'
import type { AccountChatFn } from './byok.ts'
import { byokStore, type SecretSealer } from './byokStore.ts'
import type { Equipment } from './live.ts'
import type { PlaybackEvent } from '../contracts/index.ts'
import { author } from './author.ts'
import { activityManager, starterUpdate, type Starter } from './activity.ts'
import { isCurrentModuleAction } from '../desktop/actions.ts'
import { hasModuleStorage, openModuleLibrary } from '../library/index.ts'
import { registryController } from './registry.ts'
import type { Registry } from '../distribution/index.ts'
import { readModuleFile, modules } from './modules.ts'
import type { LibraryOptions } from '../library/index.ts'
import { storyWriters } from './stories.ts'

const iris: Character = {
  id: 'iris', portrait: 'harbor', name: 'Iris', role: 'A witty lighthouse keeper who repairs clocks.',
  opening: 'I left the lantern on. Did you bring the paint?',
}

function firstScene(store: SceneStore) {
  const selected = store.readPreferences().sceneId
  const scenes = store.listScenes()
  if (selected && scenes.some(scene => scene.id === selected)) return store.readScene(selected).id
  if (scenes.length) return scenes[0].id
  const people = store.listCharacters()
  let character = people.find(c => !c.archived)
  if (!character) {
    character = people.length ? { ...iris, id: randomUUID() } : iris
    store.saveCharacter(character)
  }
  return store.createScene({
    id: randomUUID(), title: people.length ? 'New scene' : 'The lantern room', characterId: character.id,
  }).id
}

function approve(store: SceneStore, route: Route) {
  store.updateGrant({ ...route, id: route.capability + ':' + route.destination.id, revoked: false })
}

export interface HostOptions extends LocalOptions {
  registry?: Registry
  publish?: () => Promise<void>
  equipment?: Equipment
  capture?: CaptureDriver
  openStore?: (file: string) => SceneStore
  files?: Files
  starters?: readonly Starter[]
  library?: LibraryOptions
  extensions?: { disable(): void }
  stories?: readonly SessionOffer[]
  hasDesktopVoice?: () => boolean
  desktopCharacter?: () => DesktopPersona | null
  lastMatchSummary?: (scope?: { installationId: string; offline: boolean; destination: string }) => string | undefined
  accountChat?: () => { label: string; chat: AccountChatFn } | null
  sealer?: SecretSealer
  onActivity?: (ctrl: { askDirect(question: string, opts?: { silent?: boolean; timeoutMs?: number }): Promise<DirectAskResult> }) => void
}

export function createHost(options: HostOptions = {}): OpenDesktop {
  return context => {
    const store = (options.openStore ?? openSceneStore)(join(context.profileDir, 'scenes.sqlite'))
    try {
      return conversation(context, store, options)
    } catch (error) {
      store.close()
      throw error
    }
  }
}

function conversation(context: DesktopContext, profile: SceneStore, options: HostOptions) {
  const local = localServices(context, options)
  const first = firstChat(profile, local, context.now)
  let installs = local.resources()
  const files = privateFiles(profile, context.profileDir, options.files)
  let preview: SwitchPreview | undefined
  let savedCharacterId: string | undefined
  let auxiliary: AbortController | undefined
  let checking: TurnEvent | undefined
  let activeSince = 0
  let refreshingTurn: string | undefined
  let store = profile
  let selected = firstScene(profile)
  let sceneId = selected
  let revision = context.startingRevision - 1
  let sceneStart = revision + 1
  const returning = () => deriveEntry(profile.readScene(selected), profile.reconcile(selected)) === 'returning'
  let screen: HostView['screen'] = returning() ? 'chat' : 'setup'
  let advanced = false
  let turn: TurnEvent | undefined
  let closed = false
  const seen = new Set<string>()
  const isSample = () => store !== profile
  const stories = storyWriters(options.stories ?? [], {
    localOnly: () => profile.readPreferences().localOnly, allow: allowed,
  })
  const writers = () => isSample() ? [sampleWriter] : [...local.writers(), ...stories.choices]
  const selectedVoice = (id: string) => local.selectedVoice(id)
  const findWriter = (id: string) => writers().find(w => w.id === id)

  function controller(db: SceneStore) {
    return createTurnController({
      store: db, policy: { decide: decideRoute }, context: contextBuilder, now: context.now,
      writer: binding => findWriter(binding.id),
      // Fresh discovery and remaining units gate dispatch. Inventory expiry during inference
      // must not discard the answer. C3 still rechecks the destination, grants and local-only.
      available: route => route.capability !== 'writer' || writers().some(w =>
        w.route.destination.id === route.destination.id && w.route.destination.kind === route.destination.kind
        && (w.choice.kind === 'hosted' || w.choice.availability.status === 'ready'
          || (w.choice.kind === 'device' && local.lastCheckIncluded(w.id)))),
      ...(db === profile ? { voice: selectedVoice, sink: local.sink } : {}),
      emit(event) {
        if (closed || db !== store || event.ref.sceneId !== sceneId) return
        if (event.ref.turnId === refreshingTurn) refreshingTurn = undefined
        else if (event.ref.operationId !== turn?.ref.operationId) activeSince = revision + 1
        turn = event
        render()
      },
    })
  }

  const avatars = options.equipment && avatarLibrary(context.profileDir, options.equipment.electron.nativeImage)
  let activityPlayback: PlaybackEvent | undefined
  const connectors = connectorStore(context.profileDir, options.equipment?.distDir)
  const savedByok = byokStore(context.profileDir, options.sealer)
  const moduleLibrary = hasModuleStorage(profile) ? openModuleLibrary(profile) : undefined
  if (moduleLibrary) {
    try {
      const installed = moduleLibrary.state().installed
      connectors.reconcile(installed)
      // Backfill SQLite connector pins for legacy installations created before module_connectors existed.
      for (const item of installed) {
        if (item.connectorSha256 !== undefined) continue
        const verified = connectors.verifyForLaunch(item.installationId, item.qualifiedId, item.digest)
        const prev = moduleLibrary.previousSummary(item.installationId)
        const prevNeeds = Boolean(prev?.access.inputs.includes('connector'))
        const prevVerified = prev
          ? connectors.peekPrevious(item.installationId, prev.digest, prevNeeds)
          : undefined
        moduleLibrary.setConnectorSha(
          item.installationId,
          item.digest,
          verified?.sha256 ?? null,
          prev ? { digest: prev.digest, connectorSha256: prevVerified?.sha256 ?? null } : undefined,
        )
      }
    } catch { /* damaged library surfaces via normal view error boundary */ }
  }
  const activity = moduleLibrary ? activityManager(moduleLibrary, render, options.files, {
    equipment: options.equipment, window: context.window, files: options.files, local,
    localOnly: () => profile.readPreferences().localOnly,
    hasDesktopVoice: options.hasDesktopVoice,
    desktopCharacter: options.desktopCharacter,
    lastMatchSummary: options.lastMatchSummary,
    accountChat: options.accountChat,
    byokStore: savedByok,
    connectorFor: (installationId, qualifiedId, expectedDigest, expectedConnectorSha256) =>
      connectors.resolve(installationId, qualifiedId, expectedDigest, expectedConnectorSha256),
    verifyConnectorForLaunch: (installationId, qualifiedId, expectedDigest, expectedConnectorSha256) =>
      connectors.verifyForLaunch(installationId, qualifiedId, expectedDigest, expectedConnectorSha256),
    stageConnector: (installationId, staged) => connectors.stageSave(installationId, staged),
    stageClearConnector: (installationId, opts) => connectors.stageClear(installationId, opts),
    commitConnector: (installationId, preservePrevious) => { connectors.commitStaged(installationId, preservePrevious) },
    abortConnector: (installationId) => connectors.abortStaged(installationId),
    saveConnector: (installationId, staged, preservePrevious) => { connectors.save(installationId, staged, preservePrevious) },
    clearConnector: (installationId, preservePrevious, manifestDigest) => connectors.clearCurrent(installationId, preservePrevious, manifestDigest),
    peekPreviousConnector: (installationId, expectedPreviousDigest, previousNeedsConnector, expectedPreviousConnectorSha256) =>
      connectors.peekPrevious(installationId, expectedPreviousDigest, previousNeedsConnector, expectedPreviousConnectorSha256),
    rollbackConnector: (installationId, expectedPreviousDigest, previousNeedsConnector, expectedPreviousConnectorSha256) =>
      connectors.rollback(installationId, expectedPreviousDigest, previousNeedsConnector, expectedPreviousConnectorSha256),
    removeConnector: (installationId) => connectors.remove(installationId),
    setOriginRepo: (installationId, repoSlug) => connectors.setOriginRepo(installationId, repoSlug),
    getOriginRepo: (installationId) => connectors.getOriginRepo(installationId),
    removeOriginRepo: (installationId) => connectors.removeOriginRepo(installationId),
    replacesFor: (qualifiedId) => options.starters?.find(s => s.id === qualifiedId)?.replaces,
    character: () => profile.readScene(sceneId).character,
    voice() {
      const pref = profile.readPreferences().voice
      if (pref.mode !== 'on') return
      const voice = selectedVoice(pref.voiceId)
      if (voice && allowed(voice.route) && allowed(local.sink.route)) return voice
    },
    playback(event) { activityPlayback = event; render() },
  }) : undefined
  if (activity && options.onActivity) options.onActivity({ askDirect: activity.askDirect })
  const catalog = activity && registryController(activity, options.registry, render)
  const creator = activity && author(activity.library, options.files, options.publish)
  let library: ReturnType<typeof modules> | undefined
  try {
    library = modules(profile, {
      inventory: () => ({ providers: [
        ...local.writers().filter(w => w.choice.availability.status === 'ready')
          .map(w => ({ id: w.id, kind: 'writer' as const })),
        ...(local.currentVoice().choice.availability.status === 'ready'
          ? [{ id: 'pocket', kind: 'voice' as const, language: 'en' }] : []),
      ] }),
      ...options.library,
    }, options.files, undefined, activity?.reviewFile)
  } catch {
    // A damaged optional index must not prevent reading or exporting personal writing.
  }

  const personal = controller(profile)
  let turns = personal
  const request = options.request ?? (context.muted ? async () => { throw Error('No test adapter') } : fetch)
  const chat = () => !closed && !isSample() && screen === 'chat' ? sceneId : null
  const once = createReplyVoice({
    store: profile, now: context.now, request, sink: local.sink, scene: chat, change: render,
    emit(event) {
      if (event.ref.sceneId !== chat()) return
      if (turn?.ref.operationId !== event.ref.operationId) activeSince = revision + 1
      turn = event
      render()
    },
  })
  const mic = createDictation({
    store: profile, request, scene: chat, change: render,
    focused: () => context.window?.isFocused() ?? !!options.capture,
    capture: options.capture ?? (context.window && !context.muted ? linuxCapture : undefined),
  })
  const ask = askDictation({
    request, run() {
      const run=activity?.view().run
      return run?.status==='running' ? run : undefined
    }, change: render,
    focused: () => context.window?.isFocused() ?? !!options.capture,
    capture: options.capture ?? (context.window && !context.muted ? linuxCapture : undefined),
  })
  const blur = () => {
    if (ask.view() && ask.view()?.state !== 'off') { ask.stop(); render() }
    if (mic.view().dictation !== 'off' || mic.busy()) {
      mic.stop(true)
      render()
    }
  }
  context.window?.on('blur', blur)

  function render(notice?: string) {
    if (closed) return
    const base = { revision: ++revision, screen, notice }
    if (screen === 'library') {
      try {
        if (!library) throw Error('Unavailable')
        const current = library.state()
        Object.assign(base, { library: current })
      } catch {
        base.notice = 'Cannot read the library. Personal writing is still available.'
      }
    }
    let view: HostView
    try {
      const scene = store.readScene(sceneId)
      const prefs = store.readPreferences()
      const sample = isSample()
      if (!sample && activity) {
        try {
          const modules = activity.view()
          Object.assign(base, {
            activityPlayback, askSpeech: ask.view(), live: activity.setup(),
            avatarImage: avatars?.resolve(scene.character.portrait),
            avatarChoices: screen === 'character' ? avatars?.choices() : undefined,
            catalog: screen === 'library' && !activity.setup() ? catalog?.view() : undefined,
            modules, studio: screen === 'library' ? creator?.view() : undefined,
            starters: options.starters?.map(starter => ({
              id: starter.id, title: starter.title,
              update: !!starterUpdate(starter, modules.installed),
              ...(starter.replaces?.length ? { replaces: starter.replaces } : {}),
            })) })
        } catch { base.notice = 'Cannot read installed modules. Your conversations are still available.' }
      }
      const choices = writers()
      const grants = store.readGrants()
      const sameId = choices.find(w => w.id === scene.writer?.id)
      // On restart the cached name is a display hint. Keep the selection visible while
      // the unverified destination remains blocked until a successful check.
      const awaitingCheck = sameId?.choice.kind === 'device' && scene.writer?.destination.kind === 'device'
        && sameId.route.destination.kind === 'unknown' && sameId.choice.availability.status === 'unknown'
      const changed = sameId && scene.writer && (sameId.route.destination.id !== scene.writer.destination.id
        || (!awaitingCheck && sameId.route.destination.kind !== scene.writer.destination.kind))
      const choice = (provider: { choice: Choice; route: Route }): Choice => {
        const item = provider.choice
        // During a new approval preview, show eligibility without reactivating a prior grant.
        const reviewing = item.kind === 'story' && (changed || item.id !== scene.writer?.id || item.id === preview?.binding.id)
        return { ...item, decision: decideRoute({
          ...provider.route, declared: provider.route, now: context.now(), localOnly: prefs.localOnly,
          grants: reviewing ? [] : grants, available: item.availability.status === 'ready',
        }) }
      }
      const current = checking ?? turns.getUnsaved(sceneId) ?? turn
      const writerChoices = choices.map(choice)
      const missing = !sameId && local.missingWriter(scene.writer)
      if (missing) writerChoices.unshift(missing)
      view = {
        ...base, entry: screen === 'setup' ? (advanced ? 'advanced' : 'welcome') : deriveEntry(scene, turns.recover(sceneId)),
        local: first.view(),
        speech: sample ? undefined : { ...once.view(), dictation: mic.view().dictation, micGuidance: mic.view().guidance },
        scene, character: scene.character, history: scene.exchanges.length ? 'ready' : 'empty',
        scenes: store.listScenes(), voice: prefs.voice, localOnly: prefs.localOnly,
        writerId: changed ? null : scene.writer?.id ?? null,
        voices: sample ? [] : [
          ...(!local.checkedVoice() && prefs.voice.mode === 'off' ? [] : [choice(local.currentVoice())]),
        ],
        writers: writerChoices, characters: store.listCharacters(), savedCharacterId,
        installs: sample ? [] : installs, preview, backup: files.view(),
        grants: scene.writer?.mode === 'bound' ? grants.filter(grant => grant.capability === 'writer'
          && grant.destination.id === scene.writer?.destination.id) : undefined,
        turn: current, playback: current?.playback, recovery: turns.recover(sceneId),
        ...(sample ? { sample: scene.exchanges } : {}),
      }
    } catch {
      view = {
        ...base, screen: 'chat', scene: null, history: 'unavailable', character: iris,
        scenes: [], voices: [], writers: [], writerId: null, voice: { mode: 'off' }, localOnly: true,
        notice: 'Cannot read local history. Check that the profile is available and try again.',
      }
    }
    context.publish(view)
  }

  function enter(id: string, next: HostView['screen']) {
    mic.stop(true)
    once.stop()
    if (sceneId !== id) {
      activity?.stop('Activity ended when the conversation changed.')
    }
    sceneId = id
    preview = undefined
    savedCharacterId = undefined
    files.cancel()
    first.reset()
    screen = next
    turn = undefined
    sceneStart = revision + 1
    if (!isSample()) {
      selected = id
      profile.savePreferences({ ...profile.readPreferences(), sceneId: id })
    }
    render()
  }

  function startSample() {
    stop()
    const memory = openSceneStore(':memory:')
    try {
      const id = firstScene(memory)
      const empty = memory.readScene(id)
      approve(memory, sampleWriter.route)
      memory.switchWriter(id, empty.revision, previewSwitch(empty, sampleWriter).binding)
      store = memory
      turns = controller(memory)
      enter(id, 'chat')
    } catch (error) {
      memory.close()
      store = profile
      turns = personal
      throw error
    }
  }

  function leaveSample() {
    if (!isSample()) return
    turns.stop()
    store.close()
    store = profile
    turns = personal
    sceneId = selected
    sceneStart = revision + 1
    turn = undefined
  }

  function stop() {
    once.stop()
    mic.stop(true)
    const task = auxiliary
    auxiliary = undefined
    checking = undefined
    if (task && (first.view().state === 'checking' || first.view().state === 'ready')) first.reset()
    task?.abort()
    turns.stop()
  }

  async function task(run: (signal: AbortSignal) => Promise<string | undefined | void>, warning: string) {
    if (auxiliary) return render('Another operation is still running. Wait for it to finish and try again.')
    const owner = new AbortController()
    auxiliary = owner
    try {
      const message = await run(owner.signal)
      if (!owner.signal.aborted) render(message || undefined)
    } catch {
      if (!owner.signal.aborted) render(warning)
    } finally {
      if (owner === auxiliary) auxiliary = undefined
    }
  }

  function allowed(route: Route) {
    return decideRoute({
      ...route, declared: route, now: context.now(), grants: profile.readGrants(),
      localOnly: profile.readPreferences().localOnly, available: true,
    }).allowed
  }

  async function send(text: string, turnId?: string) {
    if (mic.view().dictation === 'checking') mic.stop(true)
    if (!text.trim() || screen !== 'chat') return
    if (auxiliary || checking || mic.busy() || once.busy()) return render('Please wait for the current operation to finish.')
    if (turns.getUnsaved(sceneId)) return render('Retry saving your reply before sending a new message.')
    if (turn && ['writing', 'playing', 'draft', 'synthesizing'].includes(turn.stage)) return
    const scene = store.readScene(sceneId)
    const binding = scene.writer
    if (binding?.id === stories.manualId && binding.mode === 'bound') {
      // Until the person supplies both halves there is no dispatch and no uncertain delivery.
      const ref = { sceneId, generation: scene.generation, turnId: turnId ?? randomUUID(), operationId: randomUUID() }
      if (!turnId) store.beginTurn(ref, text)
      turn = undefined
      checking = { stage: 'draft', reason: 'manual', text, ref }
      activeSince = revision + 1
      return render()
    }
    if (!isSample() && binding && local.needsRefresh(binding.id) && allowed({
      capability: 'writer', destination: binding.destination, categories: ['text'],
    })) {
      const ref = { sceneId, generation: scene.generation, turnId: turnId ?? randomUUID(), operationId: randomUUID() }
      // A probe can stall or be canceled. Save A separately before letting the user type B.
      if (!turnId) store.beginTurn(ref, text)
      turnId = ref.turnId
      turn = undefined
      const owner = new AbortController()
      auxiliary = owner
      activeSince = revision + 1
      checking = { stage: 'draft', text, ref }
      render('Checking the selected local writer…')
      try {
        await local.refreshWriter(owner.signal)
      } catch (error) {
        if (owner.signal.aborted) return
        throw error
      } finally {
        if (auxiliary === owner) {
          auxiliary = undefined
          checking = undefined
        }
      }
      if (owner.signal.aborted) return
      refreshingTurn = ref.turnId
    }
    await turns.send({ sceneId, text, turnId })
  }

  function selectVoice(voice: VoiceSelection) {
    stop()
    if (voice.mode === 'on') {
      const device = local.currentVoice()
      const eligibility = decideRoute({ ...device.route, declared: device.route,
        localOnly: profile.readPreferences().localOnly, grants: [], available: true, now: context.now() })
      if (!eligibility.allowed && eligibility.reason !== 'grant-required') {
        return render('This voice is blocked by your current connection settings.')
      }
      if (device.id !== voice.voiceId || device.choice.availability.status !== 'ready') {
        return render('Check Pocket TTS in Setup before choosing a voice. Text stays available.')
      }
      approve(profile, device.route)
      approve(profile, local.sink.route)
    }
    profile.savePreferences({ ...profile.readPreferences(), voice })
    render(voice.mode === 'off' ? 'Text only.' : 'Future replies will play on the system output.')
  }

  async function testVoice(id: string, signal: AbortSignal) {
    const selectedVoice = profile.readPreferences().voice
    const device = local.selectedVoice(id)
    const { sink } = local
    if (!device || selectedVoice.mode !== 'on' || selectedVoice.voiceId !== id
      || !allowed(device.route) || !allowed(sink.route)) return 'Check the voice and output permissions.'
    const scene = profile.readScene(sceneId)
    const ref = { sceneId, generation: scene.generation, turnId: randomUUID(), operationId: randomUUID() }
    checking = { stage: 'synthesizing', ref, text: '' }
    activeSince = revision + 1
    render('Preparing the sample…')
    try {
      const result = await device.render({ voiceId: id, text: 'I left the lantern on.', signal })
      if (!result.ok || signal.aborted || !allowed(device.route) || !allowed(sink.route)) return 'Voice unavailable.'
      let outcome = 'Could not play the sample. Check the system output.'
      await sink.play({ ...ref, playbackId: randomUUID() }, result.value, signal, event => {
        if (event.status === 'finished') outcome = 'Voice sample finished.'
      })
      return outcome
    } finally {
      if (checking?.ref === ref) checking = undefined
    }
  }

  function selectCharacter(id: string) {
    const person = profile.listCharacters().find(c => c.id === id)
    if (!person) return render('That character is unavailable.')
    const target = profile.listScenes().find(s => s.characterId === id) ??
      profile.createScene({ id: randomUUID(), title: person.name + ' · First scene', characterId: id })
    savedCharacterId = undefined
    enter(target.id, 'character')
  }

  async function checkText() {
    if (auxiliary || checking || turns.busy()) return render('Please finish the current action first.')
    leaveSample()
    advanced = false
    screen = 'setup'
    const owner = new AbortController()
    auxiliary = owner
    activeSince = revision + 1
    try {
      const result = first.check(sceneId, owner.signal)
      render()
      const ready = await result
      if (owner.signal.aborted) return
      if (ready) screen = 'chat'
    } catch {
      if (!owner.signal.aborted) first.failed('Could not check Ollama on this PC.')
    } finally {
      if (auxiliary === owner) {
        auxiliary = undefined
        render()
      }
    }
  }

  async function firstSend(action: Extract<HostAction, { type: 'firstSend' }>) {
    if (mic.view().dictation === 'checking') mic.stop(true)
    if (isSample() || auxiliary || checking || turns.busy() || mic.busy() || screen !== 'chat'
      || first.view().state !== 'ready') return
    const owner = new AbortController()
    auxiliary = owner
    activeSince = revision
    let confirmed = false
    try {
      if (!store.readScene(sceneId).draft) store.saveDraft(sceneId, action.text)
      confirmed = await first.confirm(action, sceneId, () => revision, owner.signal)
    } catch (error) {
      if (!owner.signal.aborted) throw error
    } finally {
      if (auxiliary === owner) {
        auxiliary = undefined
        if (!confirmed) {
          first.failed('The model or approval changed. Nothing was sent.')
          screen = 'setup'
          render()
        }
      }
    }
    if (confirmed && !owner.signal.aborted) return send(action.text)
  }

  async function act(action: HostAction) {
    if (activity && !isSample()) {
      if (action.type === 'importPortrait' && screen === 'character' && avatars) {
        const owner = sceneId
        const path = await options.files?.choose('image')
        if (!path || sceneId !== owner || screen !== 'character' || closed) return render()
        try {
          const id = avatars.add(path)
          return render('Portrait added. Select Local portrait · ' + id.slice(9, 15) + ' and save the character.')
        } catch { return render('Choose a PNG or JPEG under 8 MB and 4096 pixels on each side.') }
      }
      if (action.type === 'askMic') return ask.act(action.action)
      if (action.type === 'live' && screen === 'library') return activity.configure(action.action)
      if (action.type === 'studio' && creator && screen === 'library' && !activity.busy() && !activity.view().review) {
        await creator.act(action.action)
        return render()
      }
      if (action.type === 'catalog' && screen === 'library' && catalog && !creator?.view() && !activity.setup()) {
        if (activity.view().review || library?.state().preview) return
        return catalog.perform(action.action)
      }
      if (action.type === 'module') {
        const command = action.action
        if (!('runId' in command) && screen !== 'library') return
        if (!isCurrentModuleAction(action, { revision, modules: activity.view() })) return
        if ((command.type === 'replay' || command.type === 'start') && auxiliary) return render('Finish the current task first.')
        const current = activity.view().review
        if (current?.origin === 'catalog' && (current.operation === 'install' || current.operation === 'update')) {
          if (command.type === 'install' && catalog) return catalog.perform({type:'confirm',reviewId:command.reviewId})
          if (command.type === 'cancel') catalog?.cancel()
        }
        return activity.act(command)
      }
      if (action.type === 'starter' && screen === 'library') {
        const starter = options.starters?.find(item => item.id === action.starterId)
        if (starter) {
          if (starter.read) {
            const target = starterUpdate(starter, activity.library.state().installed)
            activity.preview(
              starter.read(),
              target,
              starter.readConnector?.(),
              starter.repo,
              { allowIdentityMigration: Boolean(target && starter.replaces?.length) },
            )
          } else if (starter.repo) {
            return activity.act({ type: 'installGithub', repo: starter.repo })
          }
        }
        return render()
      }
      if (activity.busy()) {
        if (['sample', 'selectCharacter', 'saveCharacter', 'archiveCharacter', 'selectScene', 'newScene',
          'deleteScene', 'selectVoice', 'localOnly', 'disconnectServices'].includes(action.type)) {
          activity.stop('Activity ended after a profile change.')
        }
        if (['previewExport', 'previewRestore', 'confirmBackup'].includes(action.type)) return render('Finish the activity first.')
      }
    }
    switch (action.type) {
      case 'dictate':
        if (action.phase === 'release' || action.phase === 'cancel' || action.phase === 'revoke') return mic.act(action)
        if (!chat() || once.busy() || turns.busy() || checking || auxiliary) {
          return render('Finish the current operation before dictating.')
        }
        return mic.act(action)
      case 'hearReply':
      case 'playOnce':
        if (!chat() || turns.busy() || mic.busy() || once.busy() || checking || auxiliary
          || turns.getUnsaved(sceneId)) return render('Finish the current operation before listening.')
        if (action.type === 'playOnce') return once.playOnce(action.turnId, action.voiceId)
        if (profile.readPreferences().voice.mode === 'on') return turns.replay(sceneId, action.turnId)
        activeSince = revision + 1
        return once.hear(action.turnId)
      case 'autoplay':
        if (!isSample()) return selectVoice(action.enabled ? { mode: 'on', voiceId: 'pocket' } : { mode: 'off' })
        return
      case 'checkText': return checkText()
      case 'firstSend': return firstSend(action)
      case 'retryOpen': return render()
      case 'closeSample':
        leaveSample()
        advanced = false
        screen = returning() ? 'chat' : 'setup'
        return render()
      case 'navigate':
        mic.stop(true)
        if (auxiliary || checking || once.busy() || action.screen === 'setup') stop()
        once.stop()
        leaveSample()
        preview = undefined
        files.cancel()
        if (screen === 'library' && action.screen !== screen) {
          library?.cancel()
          catalog?.cancel()
          creator?.leave()
          activity?.cancel()
        }
        advanced = action.screen === 'setup'
        if (advanced || first.view().state === 'checking') first.reset()
        screen = action.screen
        sceneStart = revision + 1
        return render()
      case 'draft':
        if (screen === 'chat') store.saveDraft(sceneId, action.text)
        return
      case 'send': return send(action.text)
      case 'stop':
        stop()
        return render(turn?.reason === 'output-stop-unconfirmed' ? 'The output did not confirm Stop.' : 'Stopped.')
      case 'checkSession':
      case 'retrySend':
      case 'retrySave': {
        const state = turns.recover(sceneId)
        if (state.state === 'none' || state.ref.turnId !== action.turnId) return render('This turn has changed.')
        if (action.type === 'retrySave') {
          await turns.retrySave(state.ref)
          return
        }
        if (action.type === 'retrySend' && state.state === 'draft') {
          if (state.ref.generation !== store.readScene(sceneId).generation) {
            return render('The writer changed. Review the recipient and copy the unsent line into a new message to send it.')
          }
          return send(state.text, state.ref.turnId)
        }
        return render('No confirmed reply on this PC. The writer may have received your line. Nothing was resent.')
      }
    }
    if (isSample()) return render('Close the scripted preview to change your setup.')
    if (auxiliary && ['previewExport', 'previewRestore', 'confirmBackup'].includes(action.type)) {
      files.cancel()
      return render('Finish the current operation before starting a personal backup.')
    }
    switch (action.type) {
      case 'sample': return startSample()
      case 'checkDevices':
      case 'retryInstall':
        return task(local.check, 'Could not check the local services. Your scenes are still available.')
      case 'importAssets':
        return task(async signal => {
          const result = await files.assets(signal)
          if (!signal.aborted) installs = local.resources()
          return result
        }, 'Check the asset manifest, files, checksums and free disk space. Previous assets are unchanged.')
      case 'disconnectServices':
      case 'showCatalog':
      case 'restorePurchase':
      case 'reviewListing':
        return
      case 'previewSetup':
      case 'library': {
        const current = library
        if (!current) return render('Library unavailable. Your writing is still available.')
        if (action.type === 'library' && screen !== 'library') return
        const intent = action.type === 'library' ? action.action : { type: 'import' as const }
        if (auxiliary || checking || (turn && ['draft', 'writing', 'synthesizing', 'playing'].includes(turn.stage))) {
          return render('Finish or stop the current operation before changing the library.')
        }
        if (intent.type === 'backup') {
          files.export([sceneId])
          return render()
        }
        screen = 'library'
        return task(signal => current.apply(intent, sceneId, signal, id => enter(id, 'character')),
          'Could not complete the library change. Review the file or choose a new filename. Your writing is safe.')
      }
      case 'localOnly':
        stop()
        preview = undefined
        profile.savePreferences({ ...profile.readPreferences(), localOnly: action.enabled })
        return render(action.enabled ? 'Chat and voice stay on this PC.' : 'Remote providers still need your approval.')
      case 'manualReply': {
        const scene = store.readScene(sceneId)
        const pending = checking
        if (pending?.reason !== 'manual' || action.turnId !== pending.ref.turnId || screen !== 'chat'
          || pending.ref.sceneId !== sceneId || scene.generation !== pending.ref.generation
          || scene.writer?.id !== stories.manualId || !action.text.trim()) {
          return render('That manual exchange is no longer waiting for a reply.')
        }
        checking = undefined
        return stories.submit(pending.text, action.text, () => turns.send({
          sceneId, text: pending.text, turnId: action.turnId,
        }))
      }
      case 'revokeStory': {
        const binding = store.readScene(sceneId).writer
        if (binding?.mode !== 'bound' || binding.id !== action.writerId || binding.id === stories.manualId) {
          return render('Review the selected story before revoking its access.')
        }
        preview = undefined
        stop()
        for (const grant of profile.readGrants()) {
          if (grant.capability === 'writer' && grant.destination.id === binding.destination.id
            && grant.destination.kind === binding.destination.kind && !grant.revoked) {
            profile.updateGrant({ ...grant, revoked: true })
          }
        }
        return render('Story access revoked on this PC. A request already sent may still finish in the story app.')
      }
      case 'selectVoice': return selectVoice(action.voice)
      case 'testVoice': return task(signal => testVoice(action.voiceId, signal), 'Voice sample unavailable.')
      case 'replay':
        if (checking || mic.busy() || once.busy()) return render('Finish or stop the current operation before reading aloud.')
        if (turns.getUnsaved(sceneId)) return render('Save the unsaved reply before reading aloud.')
        return turns.replay(sceneId, action.turnId)
      case 'cancelSwitch':
        preview = undefined
        return render()
      case 'previewSwitch':
      case 'confirmSwitch':
      case 'selectWriter': {
        const writer = findWriter('choiceId' in action ? action.choiceId : action.writerId)
        if (!writer || writer.choice.availability.status !== 'ready') {
          preview = undefined
          return render('Writer unavailable. Review the choices in Setup or use Manual exchange.')
        }
        const eligibility = decideRoute({
          ...writer.route, declared: writer.route, grants: [], now: context.now(),
          localOnly: store.readPreferences().localOnly, available: true,
        })
        if (!eligibility.allowed && eligibility.reason !== 'grant-required') {
          preview = undefined
          return render('This writer is blocked by your current connection settings.')
        }
        if (turns.getUnsaved(sceneId)) return render('Save the reply before changing writers.')
        const scene = store.readScene(sceneId)
        if (turns.recover(sceneId).state === 'staged') return render('Finish saving the staged reply before switching.')
        if (action.type === 'previewSwitch') {
          preview = previewSwitch(scene, writer, action.transfer)
          screen = 'character'
          return render()
        }
        if (action.type === 'selectWriter' && (writer.mode === 'bound' || writer.choice.kind === 'hosted' || (scene.writer && scene.writer.id !== writer.id))) {
          preview = previewSwitch(scene, writer)
          screen = 'character'
          return render(writer.id === stories.manualId
            ? 'Manual exchange saves the text you copy and paste. This app sends nothing to your story.'
            : 'Review what the new writer will receive before confirming.')
        }
        const proposal = action.type === 'confirmSwitch' ? preview : previewSwitch(scene, writer)
        if (!proposal || !isPreviewCurrent(proposal, scene, writer)) {
          preview = undefined
          return render('Review the changed scene again.')
        }
        stop()
        if (scene.writer?.id !== writer.id || scene.writer.destination.id !== writer.route.destination.id
          || scene.writer.destination.kind !== writer.route.destination.kind) {
          store.switchWriter(sceneId, scene.revision, proposal.binding)
        }
        approve(store, writer.route)
        return enter(sceneId, 'chat')
      }
      case 'selectCharacter':
        stop()
        return selectCharacter(action.characterId)
      case 'saveCharacter': {
        if (!action.character.name.trim()) return render('Give your character a name.')
        stop()
        const id = action.character.id
        store.saveCharacter(action.character)
        preview = undefined
        savedCharacterId = id
        if (store.readScene(sceneId).character.id !== id) return selectCharacter(id)
        render('Character saved.')
        savedCharacterId = undefined
        return
      }
      case 'archiveCharacter':
        stop()
        store.archiveCharacter(action.characterId)
        return render('Character archived. Existing scenes are still available.')
      case 'savePins':
        stop()
        store.savePins(sceneId, action.pins)
        preview = undefined
        return render('Facts and private notes saved.')
      case 'deleteScene':
        if (action.sceneId !== sceneId) return render('Review the current scene before deleting it.')
        stop()
        store.deleteScene(sceneId)
        turns.forgetDeletedScene(sceneId)
        return enter(firstScene(store), 'character')
      case 'previewExport':
        files.export(action.sceneIds)
        return render()
      case 'previewRestore':
        return task(files.restore, 'Cannot open this private backup. Check the format, version and file size.')
      case 'cancelBackup':
        files.cancel()
        return render()
      case 'confirmBackup':
        return task(signal => files.confirm(action.previewId, signal),
          'Backup failed. Choose a new filename on a writable drive or review the restore again.')
      case 'selectScene':
        store.readScene(action.sceneId)
        stop()
        return enter(action.sceneId, 'chat')
      case 'newScene': {
        stop()
        const created = store.createScene({
          id: randomUUID(), characterId: action.characterId, title: action.title.trim() || 'New scene',
        })
        return enter(created.id, 'chat')
      }

    }
  }

  render(library?.recovered.length
    ? 'Recovered the previous library after an interrupted install of ' + library.recovered.join(', ') + '.'
    : undefined)
  return {
    incoming(request: import("../desktop/launch.ts").OpenRequest) {
      if (closed || !activity || isSample()) return
      if (activity.busy() || activity.view().review || catalog?.busy() || catalog?.view().pending
        || creator?.view() || library?.state().preview || screen === 'character' || auxiliary || checking
        || turns.busy() || mic.busy()) {
        return render('Finish the current activity or review, then open the file or link again.')
      }
      if ('file' in request) {
        try { activity.preview(readModuleFile(request.file)) }
        catch { return render('The module could not be opened. Choose a local .heymod file in Library.') }
      } else if (!catalog?.shared(request.link)) return
      screen = 'library'
      render()
    },
    async dispatch(action: HostAction) {
      if (closed || seen.has(action.id)) return
      // Drafts may already be queued when a writer publishes a new stage in this scene.
      const moduleLive = action.type === 'module'
        && ['stop', 'revoke', 'mode', 'mute', 'next', 'ask', 'correct', 'panel'].includes(action.action.type)
        && action.revision >= context.startingRevision && action.revision < revision
      const release = ((action.type === 'askMic' && ['cancel', 'release', 'revoke'].includes(action.action.phase))
        || (action.type === 'dictate' && ['cancel', 'release', 'revoke'].includes(action.phase)))
        && action.revision >= sceneStart && action.revision < revision
      if (action.revision !== revision && !moduleLive && !release && !(action.type === 'revokeStory'
        && action.revision >= sceneStart && action.revision < revision) && !(action.type === 'stop'
        && action.revision >= activeSince && action.revision < revision) && !(action.type === 'draft' && action.revision >= sceneStart
        && action.revision < revision)) return
      seen.add(action.id)
      if (seen.size > 256) seen.delete(seen.values().next().value!)
      try {
        await act(action)
      } catch {
        render('Could not complete that action. Check local storage and try again.')
      }
    },
    visibility(visible: boolean) {
      if (!visible) {
        if (checking?.reason === 'manual') return
        const media = mic.busy() || once.busy() || mic.view().dictation !== 'off'
        const pending = Boolean(auxiliary)
        stop()
        if (media) render()
        if (pending) render('Operation canceled when the window was hidden.')
      }
    },
    async close() {
      closed = true
      ask.stop()
      catalog?.cancel()
      creator?.leave()
      activity?.close()
      context.window?.off('blur', blur)
      try {
        stop()
        options.extensions?.disable()
      } finally {
        if (isSample()) store.close()
        local.dispose()
        profile.close()
      }
    },
  }
}
