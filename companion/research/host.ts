import type { Character, Choice, HostAction, HostView, Intent, Scene } from '../src/contracts/index.ts'

function provider(id: string, label: string, kind: Choice['kind']): Choice {
  const local = kind === 'device' || kind === 'sample'
  return {
    id, kind, label,
    availability: {
      status: kind === 'hosted' ? 'absent' : 'ready',
      destination: { id, kind: local ? 'device' : 'remote' },
      reason: kind === 'hosted' ? 'Paid voice missing' : 'Synthetic connection',
    },
  }
}

function seed(id: string): HostView {
  const iris: Character = { id: 'iris', name: 'Iris', role: 'Keeper', opening: 'Paint the door?' }
  const june: Character = { id: 'june', name: 'June', role: 'Gardener', opening: 'Pick an apple?' }
  const offline = id === 'offline-preview'
  const first = offline || id === 'local-writer'
  const reading = id === 'voice-interruption'
  const story = id === 'switch-stories' || id === 'reconnect'
  const scene: Scene = {
    id: 'harbor', character: iris, title: 'Harbor', revision: 1, generation: 0, draft: '', writer: null,
    pins: [{ id: 'note', text: 'Private fixture', approved: false }],
    exchanges: first ? [] : [{
      turnId: 'prior', sequence: 1, writerId: 'device', user: 'Door color?', assistant: 'Turquoise.', speaker: 'Iris',
    }],
  }
  return {
    revision: 1, screen: first ? 'setup' : 'chat', history: first ? 'empty' : 'ready', scene,
    character: iris, characters: [iris, june], scenes: [
      { id: 'harbor', title: 'Harbor', characterId: 'iris' },
      { id: 'orchard', title: 'Orchard', characterId: 'june' },
    ],
    writers: [
      provider('sample', 'Scripted preview', 'sample'), provider('device', 'Lantern', 'device'),
      provider('east', 'Harbor · East', 'story'), provider('west', 'Harbor · West', 'story'),
    ].map(choice => offline && choice.kind !== 'sample'
      ? { ...choice, availability: { ...choice.availability, status: 'absent' as const } } : choice),
    writerId: first ? null : id === 'reconnect' ? 'east' : story ? 'west' : 'device',
    voices: offline ? [] : [provider('voice', 'Keeper', 'device'), {
      ...provider('paid', 'Luna', 'hosted'),
      offer: { moduleId: 'luna', seller: 'Fixture', billing: 'subscription', price: '3 fictional units',
        capabilities: ['voice'], edition: '1' },
    }],
    voice: reading ? { mode: 'on', voiceId: 'voice' }
      : id === 'missing-voice' ? { mode: 'on', voiceId: 'paid' } : { mode: 'off' },
    localOnly: !story, installs: offline ? [] : ['lantern'],
    activities: [{ status: 'idle' }],
  }
}

/** Isolated observer harness. Commands never reach a provider, filesystem, speaker or watcher. */
export function createResearchHost(id: string) {
  let current = seed(id)
  const initial = current
  let draft = ''
  let session: string | undefined
  const events: string[] = []
  const record = (...observations: string[]) => events.push(...observations)

  function dispatch(action: HostAction) {
    if (action.revision !== current.revision) throw new Error('Refresh the synthetic view')
    const update = (patch: Partial<HostView>) => {
      current = { ...current, ...patch, revision: current.revision + 1 }
    }
    switch (action.type) {
      case 'sample':
        update({ screen: 'chat', sample: [], writerId: 'sample' })
        record('sample')
        break
      case 'closeSample':
        update({ sample: undefined, screen: 'setup', writerId: null })
        record('closeSample')
        break
      case 'draft':
        draft = action.text
        update({ scene: current.scene && { ...current.scene, draft } })
        record('draft')
        break
      case 'selectScene': {
        const home = action.sceneId === 'harbor'
        const selected = current.scenes.find(scene => scene.id === action.sceneId)
        const character = current.characters?.find(c => c.id === selected?.characterId)
        if (!character || !selected || !initial.scene) throw new Error('Unknown scene')
        update({ character, scene: {
          ...initial.scene, id: selected.id, title: selected.title, character, draft: home ? draft : '',
          pins: home ? initial.scene.pins : [], exchanges: home ? initial.scene.exchanges : [],
        } })
        record(home ? 'returnScene' : 'selectScene')
        if (home && draft) record('draftRetained')
        break
      }
      case 'checkDevices':
        record('checkDevices')
        break
      case 'selectWriter':
        update({ writerId: action.choiceId })
        record('selectWriter')
        break
      case 'selectVoice':
        update({ voice: action.voice })
        record(action.voice.mode === 'off' ? 'textOnly' : 'selectVoice')
        break
      case 'previewSwitch':
        session = action.writerId
        record('previewSwitch')
        if (action.transfer.kind !== 'none') record('history')
        break
      case 'confirmSwitch':
        if (session !== action.writerId) throw new Error('Review the session first')
        update({ writerId: session })
        record('confirmSwitch')
        break
      case 'send':
        if (current.sample) {
          update({ sample: [{ user: action.text, assistant: 'Turquoise.' }] })
          record('reply')
        } else {
          record(current.writerId === 'device' ? 'deviceSend' : current.writerId === 'east'
            ? 'storyEastSend' : current.writerId === 'west' ? 'storyWestSend' : 'remoteSend')
        }
        break
      case 'replay':
        record('replay')
        if (current.voice.mode !== 'off') record('sound')
        break
      case 'stop':
        record('stop')
        break
      case 'retrySave':
      case 'checkSession':
        record(action.type)
        break
      default:
        throw new Error('Unsupported synthetic action')
    }
  }

  function act(intent: Intent) {
    dispatch({ ...intent, id: 'action-' + events.length, revision: current.revision })
  }
  return { view: () => current, dispatch, act, record, events }
}
