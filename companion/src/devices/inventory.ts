import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Availability, DeviceTransport } from '../contracts/index.ts'
import type { Provider } from './transport.ts'

export interface DeviceInventory {
  writers: { model: string; digest?: string; availability: Availability }[]
  writer: Availability
  voice: Availability
}

export interface TextReadiness {
  state: 'one' | 'several' | 'unverified' | 'offline' | 'empty' | 'incompatible' | 'stale' | 'selected'
  reason: string
  next: string
}

/** The host retains any selection. Only an explicit send or switch may change it. */
export function textReadiness({ writer, writers }: Pick<DeviceInventory, 'writer' | 'writers'>,
  selectedId?: string | null): TextReadiness {
  const reason = writer.reason
  switch (writer.status) {
    case 'unknown':
      return { state: 'unverified', reason, next: 'Check only an Ollama service you trust to work offline.' }
    case 'absent':
    case 'unavailable':
      return { state: 'offline', reason, next: 'Open Ollama on this PC if installed, then check again.' }
    case 'needs-assets':
      return { state: 'empty', reason, next: 'Add a local chat model in Ollama, then check again.' }
    case 'incompatible':
      return { state: 'incompatible', reason, next: 'Use Ollama with a local GGUF chat model, then check again.' }
  }
  if (selectedId && !writers.some(item => item.availability.destination.id === selectedId)) {
    return { state: 'stale', reason: 'Your saved model is missing. Your choice is unchanged.',
      next: 'Restore the saved model and check again, or choose another in Settings.' }
  }
  if (selectedId) return { state: 'selected', reason, next: 'Continue with your saved model.' }
  if (writers.length > 1) return { state: 'several', reason, next: 'Choose a model for this chat.' }
  return { state: 'one', reason, next: 'Review the model before you send.' }
}

export function record(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

export function localModel(v: unknown): v is string {
  return typeof v === 'string' && v.length < 256 && /^[a-z0-9][a-z0-9._/-]*(?::[a-z0-9][a-z0-9._-]*)?$/i.test(v)
    && !/(?:^|[./:_-])cloud(?:$|[./:_-])/i.test(v)
}

function availability(provider: Provider, status: Availability['status'], reason: string,
  model?: string, storageBytes?: number): Availability {
  const device = status === 'ready'
  const writer = provider === 'ollama'
  return {
    status, reason, destination: {
      kind: device ? 'device' : 'unknown', id: model ? 'ollama:' + model.replaceAll('/', '%2F') : provider,
    },
    hardware: writer ? 'Free RAM or GPU memory for your installed model.' : 'CPU and a preloaded Pocket TTS voice.',
    storageBytes, downloadBytes: 0, offline: device,
    recovery: device ? undefined : writer
      ? 'Start Ollama with an installed local GGUF chat model, then check again.'
      : 'Start Pocket TTS with its offline default voice, then check again or keep sound off.',
  }
}

function unchecked(names: string[], reason: string): DeviceInventory {
  return {
    writers: names.map(model => ({ model, availability: availability('ollama', 'unknown', reason, model) })),
    writer: availability('ollama', 'unknown', reason), voice: availability('pocket', 'unknown', reason),
  }
}

function lastNames(profileDir?: string): string[] {
  if (!profileDir) return []
  const path = join(profileDir, 'last-models.json')
  try {
    const stat = lstatSync(path)
    if (stat.isFile() && stat.size <= 128 * 1024) {
      const names: unknown = JSON.parse(readFileSync(path, 'utf8'))
      if (Array.isArray(names) && names.every(localModel)) return names
    }
  } catch {
    // This cache is optional, including on a first launch. Never infer readiness from it.
  }
  return []
}

function failure(provider: Provider, error: unknown) {
  const absent = record(error) && record(error.cause) && error.cause.code === 'ECONNREFUSED'
  return availability(provider, absent ? 'absent' : 'unavailable', absent
    ? 'No local service is listening.' : 'The local service did not answer. Your writing is still available.')
}

async function probe(transport: DeviceTransport, path: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const result = await untilAbort(transport({ method: 'GET', path, signal, maxBytes: 1024 * 1024 }), signal)
  signal.throwIfAborted()
  if (result.status !== 200) throw Error('Local service unavailable')
  const data: unknown = JSON.parse(new TextDecoder().decode(result.bytes))
  return data
}

// A canceled caller can leave a shared check. A stalled transport cannot hold up Stop.
async function untilAbort<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work
  signal.throwIfAborted()
  let cancel!: () => void
  const interrupted = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
  })
  try {
    return await Promise.race([work, interrupted])
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

function remote(item: Record<string, unknown>) {
  return 'remote_host' in item || 'remote_model' in item || item.remote === true || item.cloud === true
}

export async function checkWriters(transport: DeviceTransport, signal: AbortSignal) {
  const writers: DeviceInventory['writers'] = []
  let data
  try {
    data = await probe(transport, '/api/tags', signal)
  } catch (error) {
    return { writers, writer: failure('ollama', error) }
  }
  if (!record(data) || remote(data) || !Array.isArray(data.models)) {
    return { writers, writer: availability('ollama', 'incompatible', 'This service did not list Ollama models.') }
  }
  for (const item of data.models) {
    if (!record(item) || remote(item) || !localModel(item.name)
      || (item.model !== undefined && item.model !== item.name)
      || !record(item.details) || remote(item.details) || item.details.format !== 'gguf'
      || (item.digest !== undefined && (typeof item.digest !== 'string' || !/^[A-Za-z0-9:-]{1,128}$/.test(item.digest)))
      || (item.capabilities !== undefined && (!Array.isArray(item.capabilities) ||
        !item.capabilities.some(value => value === 'completion' || value === 'chat')))
      || typeof item.size !== 'number' || !Number.isSafeInteger(item.size) || item.size <= 0) continue
    if (writers.some(w => w.model === item.name)) continue
    writers.push({
      model: item.name,
      digest: item.digest,
      availability: availability('ollama', 'ready', 'Ollama lists a local model. Only use a service you trust to work offline.',
        item.name, item.size),
    })
    if (writers.length === 256) break
  }
  const writer = writers[0]?.availability ?? (data.models.length
    ? availability('ollama', 'incompatible', 'No supported offline GGUF models were listed.')
    : availability('ollama', 'needs-assets', 'Ollama has no installed models.'))
  return { writers, writer }
}

export async function checkVoice(transport: DeviceTransport, signal: AbortSignal) {
  let data
  try {
    data = await probe(transport, '/openapi.json', signal)
  } catch (error) {
    return failure('pocket', error)
  }
  const compatible = record(data) && record(data.info) && data.info.title === 'Kyutai Pocket TTS API'
    && record(data.paths) && record(data.paths['/tts']) && record(data.paths['/tts'].post)
  return compatible
    ? availability('pocket', 'ready', 'Default voice on your trusted offline Pocket TTS service.')
    : availability('pocket', 'incompatible', 'This service did not offer the Pocket TTS speech interface.')
}

interface CheckOptions {
  trustedOffline: boolean
  retry?: boolean
  signal?: AbortSignal
}

/** Each endpoint has its own clock. Checking text never renews a voice approval. */
function cached<T>(now: () => number, load: (signal: AbortSignal) => Promise<T>, save?: (result: T) => void) {
  let current: { value: T; expires: number } | undefined
  let pending: { controller: AbortController; result: Promise<void> } | undefined
  function read() {
    return current && now() < current.expires ? current.value : undefined
  }
  async function refresh(controller: AbortController, signal?: AbortSignal) {
    const deadline = setTimeout(() => controller.abort(), 4000)
    try {
      const stop = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
      const value = await load(stop)
      signal?.throwIfAborted()
      if (controller !== pending?.controller) return
      current = { value, expires: now() + 30_000 }
      save?.(value)
    } finally {
      clearTimeout(deadline)
      if (controller === pending?.controller) pending = undefined
    }
  }
  async function check({ trustedOffline, retry, signal }: CheckOptions) {
    signal?.throwIfAborted()
    if (!trustedOffline) {
      pending?.controller.abort()
      pending = current = undefined
      return
    }
    if (pending && !pending.controller.signal.aborted) return untilAbort(pending.result, signal)
    if (!retry && read()) return
    const controller = new AbortController()
    const cancel = () => controller.abort()
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      current = undefined
      pending = { controller, result: refresh(controller, signal) }
      await pending.result
    } finally {
      signal?.removeEventListener('abort', cancel)
    }
  }
  return { read, check }
}

export function createInventory({ ollama, pocket, now = Date.now, profileDir }: {
  ollama: DeviceTransport; pocket: DeviceTransport; now?: () => number; profileDir?: string
}) {
  let names = lastNames(profileDir)
  const text = cached(now, signal => checkWriters(ollama, signal), models => {
    if (!models.writers.length) return
    names = models.writers.map(w => w.model)
    if (profileDir) {
      const target = join(profileDir, 'last-models.json')
      const temp = target + '.' + randomUUID()
      try {
        writeFileSync(temp, JSON.stringify(names), { flag: 'wx', mode: 0o600 })
        renameSync(temp, target)
      } catch {
        // Failure to save display hints cannot disable an available writer.
      }
    }
  })
  const voice = cached(now, signal => checkVoice(pocket, signal))
  function read(): DeviceInventory {
    const fallback = unchecked(names, 'Check the installed services before use. A local address alone cannot confirm offline processing.')
    return structuredClone({ ...text.read() ?? fallback, voice: voice.read() ?? fallback.voice })
  }
  return {
    read,
    async checkText(options: CheckOptions) {
      await text.check(options)
      options.signal?.throwIfAborted()
      return read()
    },
    async check(options: CheckOptions) {
      await Promise.all([text.check(options), voice.check(options)])
      options.signal?.throwIfAborted()
      return read()
    },
  }
}
