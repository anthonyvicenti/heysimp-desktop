import { spawn } from 'node:child_process'
import type { Readable } from 'node:stream'
import { accessSync, constants } from 'node:fs'
import { createLocalRecognizer, holdMs } from './recognizer.ts'
import type { Intent, SceneStore, SpeechAvailability } from '../contracts/index.ts'

export interface CaptureDriver {
  supported(): boolean
  open(lost: () => void): { release(): Float32Array; cancel(): void }
}

const rate = 16_000
const path = '/usr/bin/arecord'
const help = 'Check your default microphone and ALSA recorder. Start a trusted offline recognizer on this PC at port 8178.'

// The Electron renderer never receives a device handle, PCM, executable path or command.
export const linuxCapture: CaptureDriver = {
  supported() {
    if (process.env.COMPANION_MUTED || process.env.COMPANION_HEADLESS || process.env.NODE_ENV === 'test') return false
    try {
      accessSync(path, constants.X_OK)
      return process.platform === 'linux' && process.arch === 'x64'
    } catch { return false }
  },
  open(lost) {
    if (!linuxCapture.supported()) throw Error('Microphone unavailable')
    const recorder = spawn(path, ['-q', '-t', 'raw', '-f', 'S16_LE', '-r', '16000', '-c', '1', '-d', '30'], {
      shell: false, stdio: ['ignore', 'pipe', 'ignore'], timeout: holdMs, killSignal: 'SIGKILL',
      env: { XDG_RUNTIME_DIR: '/run/user/' + process.getuid!() },
    })
    return capturePCM(recorder, lost)
  },
}

interface Recorder {
  stdout: Readable
  once(event: 'error' | 'exit', callback: () => void): void
  kill(signal: 'SIGKILL'): boolean
}

export function capturePCM(recorder: Recorder, lost: () => void) {
  const data = Buffer.alloc(rate * 2 * holdMs / 1000)
  let ended = false
  let bytes = 0
  function cancel() {
    if (ended) return
    ended = true
    recorder.stdout.destroy()
    recorder.kill('SIGKILL')
    data.fill(0)
  }
  function drop() {
    if (ended) return
    cancel()
    lost()
  }
  recorder.once('error', drop)
  recorder.once('exit', drop)
  recorder.stdout.once('error', drop)
  recorder.stdout.on('data', (part: Buffer) => {
    if (ended) return
    if (bytes + part.length > data.length) return drop()
    bytes += part.copy(data, bytes)
  })
  return {
    cancel,
    release() {
      if (ended || !bytes || bytes % 2) { cancel(); throw Error('Missing microphone input') }
      const samples = new Float32Array(bytes / 2)
      for (let i = 0; i < samples.length; i++) samples[i] = data.readInt16LE(i * 2) / 32768
      cancel()
      return samples
    },
  }
}

interface Options {
  store: Pick<SceneStore, 'saveDraft'> & {
    readScene(id: string): { generation: number; draft: string }
  }
  scene(): string | null
  focused(): boolean
  request: typeof fetch
  capture?: CaptureDriver
  change(message?: string): void
}
type Action = Extract<Intent, { type: 'dictate' }>
type Approval = { sceneId: string; generation: number }
type Job = Approval & {
  operationId: string
  abort: AbortController
  draft: string
  recording?: ReturnType<CaptureDriver['open']>
  deadline?: ReturnType<typeof setTimeout>
}

/** An explicit grant is in memory for this conversation only. No Send capability is present. */
export function createDictation({ store, scene, focused, request, capture, change }: Options) {
  let permission: Approval | undefined
  let job: Job | undefined
  let mode: NonNullable<SpeechAvailability['dictation']> = 'off'
  function view(): Pick<SpeechAvailability, 'dictation' | 'guidance'> {
    return mode === 'unavailable' ? { dictation: mode, guidance: help } : { dictation: mode }
  }
  function stop(revoke = false) {
    const current = job
    job = undefined
    if (revoke) permission = undefined
    mode = permission ? 'ready' : 'off'
    if (!current) return
    clearTimeout(current.deadline)
    current.abort.abort()
    current.recording?.cancel()
  }
  function valid(target: Approval) {
    return scene() === target.sceneId && focused() && store.readScene(target.sceneId).generation === target.generation
  }
  function live(current: Job) {
    return job === current && valid(current) && store.readScene(current.sceneId).draft === current.draft
  }
  function unavailable(current: Job) {
    if (job !== current) return
    stop(true)
    mode = 'unavailable'
    change(help)
  }
  function recognizer(current: Job) {
    return createLocalRecognizer({ request, approved: () => live(current) })
  }
  async function enable(current: Job) {
    if (!capture?.supported() || !await recognizer(current).ready(current.abort.signal)) return unavailable(current)
    if (!live(current)) return unavailable(current)
    permission = { sceneId: current.sceneId, generation: current.generation }
    stop()
    change()
  }
  async function release(current: Job) {
    if (!current.recording) return
    clearTimeout(current.deadline)
    if (!live(current)) { stop(true); return change() }
    const samples = current.recording.release()
    current.recording = undefined
    mode = 'transcribing'
    change()
    try {
      const engine = recognizer(current)
      const signal = current.abort.signal
      if (!await engine.ready(signal)) return unavailable(current)
      const text = await engine.transcribe(samples, rate, signal)
      if (!live(current)) return
      const prefix = current.draft && !/\s$/.test(current.draft) ? current.draft + ' ' : current.draft
      store.saveDraft(current.sceneId, prefix + text)
      stop()
      change('Review your draft before sending.')
    } finally {
      samples.fill(0)
      if (job === current) {
        stop(!valid(current))
        change('Your draft was kept. Hold to dictate again or type.')
      }
    }
  }

  async function act({ phase, operationId }: Action) {
    if (phase === 'revoke') { stop(true); return change() }
    if (phase === 'cancel' || phase === 'release') {
      const current = job
      if (!current || current.operationId !== operationId) return
      if (phase === 'cancel') { stop(); return change() }
      try { await release(current) }
      catch { unavailable(current) }
      return
    }
    const sceneId = scene()
    if (!sceneId || job || !focused()) return
    const { generation, draft } = store.readScene(sceneId)
    const owner: Job = { sceneId, generation, draft, operationId, abort: new AbortController() }
    if (phase === 'enable') {
      permission = undefined
      job = owner
      mode = 'checking'
      change()
      try { await enable(owner) }
      catch { unavailable(owner) }
    } else if (phase === 'press' && permission && mode === 'ready' && valid(permission) && capture) {
      job = owner
      try {
        owner.recording = capture.open(() => unavailable(owner))
        if (!live(owner)) {
          if (job === owner) { stop(true); change() }
          else owner.recording.cancel()
          return
        }
        owner.deadline = setTimeout(() => {
          if (job === owner) { stop(); change('Recording stopped at 30 seconds. Hold again for a shorter draft.') }
        }, holdMs)
        mode = 'listening'
        change()
      } catch { unavailable(owner) }
    }
  }
  return { act, busy: () => !!job, stop, view }
}
