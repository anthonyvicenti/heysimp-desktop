import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { Activity, ActivityEvent } from '../../src/contracts/index.ts'

interface Binding { runId: string; source: string }
export interface Frame { atMs: number; event: ActivityEvent }
export type Launcher = 'astra' | 'claude'
interface Start extends Binding { approved: boolean; startMs?: number; signal?: AbortSignal }

const runFile = promisify(execFile)
const producer = fileURLToPath(new URL('./producer.ts', import.meta.url))

// Both simulated launchers ask the same adapter to watch exactly one board.
const launchers = {
  astra: ({ runId, source }: Binding) => ({ runId, source, owner: 'Astra-style launcher (simulation)' }),
  claude: ({ runId, source }: Binding) => ({ runId, source, owner: 'Claude-style launcher (simulation)' }),
}

export function request(kind: Launcher, input: Binding) {
  if (!Object.hasOwn(launchers, kind) || ![input.runId, input.source].every(
    value => typeof value === 'string' && value.trim() && value.length <= 160 && !value.includes('\0'),
  )) throw new Error('Invalid match request')
  return {
    ...launchers[kind](input),
    status: 'pending',
    destination: { kind: 'device', id: 'example.creator.match' },
    end: 'Match end, source loss or Stop',
  } as const satisfies Activity
}

/** The caller checks both explicit start and current route approval. No ambient launch. */
export async function launch(kind: Launcher, input: Start): Promise<Frame[]> {
  const { runId, source } = request(kind, input)
  const { approved, startMs = 0, signal } = input
  if (approved !== true || signal?.aborted) return []
  if (!Number.isSafeInteger(startMs) || startMs < 0 || !Number.isSafeInteger(startMs + 50)) {
    throw new Error('Invalid match clock')
  }
  try {
    const { stdout } = await runFile(process.execPath,
      [producer, '--approved', runId, source, String(startMs)],
      { signal, env: {}, timeout: 5000, maxBuffer: 32_768, encoding: 'utf8' })
    // Only the fixed fixture can supply these frames. The host still checks every event.
    return signal?.aborted ? [] : JSON.parse(stdout)
  } catch (error) {
    if (signal?.aborted) return []
    throw error
  }
}
