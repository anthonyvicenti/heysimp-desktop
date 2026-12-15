import type { RunView, SpeechAvailability } from '../contracts/index.ts'
import { createDictation, type CaptureDriver } from './dictation.ts'

export interface AskAction {
  phase: 'enable' | 'press' | 'release' | 'cancel' | 'revoke'
  runId: string
  operationId: string
}
export interface AskSpeech {
  runId: string
  state: NonNullable<SpeechAvailability['dictation']>
  guidance?: string
  transcript?: string
  operationId?: string
}

export function isAskAction(value: unknown): value is AskAction {
  if (!value || typeof value !== 'object' || Reflect.ownKeys(value).length !== 3) return false
  const v = value as Record<string, unknown>
  return typeof v.phase === 'string' && ['enable', 'press', 'release', 'cancel', 'revoke'].includes(v.phase)
    && typeof v.runId === 'string' && typeof v.operationId === 'string'
    && [v.runId, v.operationId].every(id => /^[a-zA-Z0-9_.:-]{1,256}$/.test(id))
}

interface Options {
  run(): RunView | undefined
  request: typeof fetch
  focused(): boolean
  capture?: CaptureDriver
  change(message?: string): void
}

/** Reuse the approved offline recognizer and bounded hold. The only write is to
 * a temporary transcript associated with the open question, never the scene. */
export function askDictation({ run, focused, request, capture, change }: Options) {
  let operationId: string | undefined
  let transcript: string | undefined
  let target: string | undefined
  function panel() {
    const value = run()
    return value?.panel === 'ask' && value.pinned && !value.busy &&
      (value.status === 'running' || value.status === 'review') ? value : undefined
  }
  function key() {
    const current = panel()
    return current && JSON.stringify([current.runId, current.pinned!.snapshotId, current.pinned!.revision])
  }
  const mic = createDictation({
    request, capture, focused, change,
    scene: () => key() ?? null,
    store: {
      readScene() { return { generation: 1, draft: '' } },
      saveDraft(id, text) {
        if (id === target && target === key()) transcript = text.slice(0, 1000)
      },
    },
  })
  function stop() {
    mic.stop(true)
    target = transcript = operationId = undefined
  }
  function view(): AskSpeech | undefined {
    if (target && target !== key()) stop()
    const current = panel()
    if (!current) return
    const { dictation, guidance } = mic.view()
    return { runId: current.runId, state: dictation ?? 'off', guidance, transcript, operationId }
  }
  async function act(action: AskAction) {
    if (!isAskAction(action)) return
    if (target && target !== key()) stop()
    const current = panel()
    if (!current || current.runId !== action.runId) return
    if (action.phase === 'revoke') { stop(); change(); return }
    if (action.phase === 'enable' && !mic.busy()) target = key()
    if (!target || target !== key()) return
    if (action.phase === 'press' && !mic.busy()) {
      operationId = action.operationId
      transcript = undefined
    }
    if (action.phase === 'release' || action.phase === 'cancel') {
      if (operationId !== action.operationId) return
    }
    await mic.act({ type: 'dictate', phase: action.phase, operationId: action.operationId })
  }
  return { view, act, stop, busy: mic.busy }
}
