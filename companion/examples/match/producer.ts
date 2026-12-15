import { writeSync } from 'node:fs'
import type { ActivityEvent } from '../../src/contracts/index.ts'
import type { Frame } from './index.ts'

// Synthetic snapshots never leave this process. Only the reduced facts go to the host.
const boards = [
  { at: 5, players: 4, hp: 5 },
  { at: 8, players: 4, hp: 5 },
  { at: 10, players: 4, hp: 5 },
  { at: 15, players: 2, hp: 1 },
]

function match(runId: string, source: string, start: number) {
  const frames: Frame[] = []
  function emit(at: number, id: string, kind: ActivityEvent['kind'], facts: ActivityEvent['facts'],
    observed = at, expires = 50) {
    frames.push({ atMs: start + at, event: {
      runId, source, id, kind, facts, time: start + observed, expiresAt: start + expires,
    } })
  }

  emit(1, 'ready', 'status', { phase: 'running' })
  let previous: typeof boards[number] | undefined
  for (const board of boards) {
    const { at, players, hp } = board
    if (!previous) emit(at, 'baseline', 'observation', { players, hp })
    else if (previous.players > 2 && players === 2 && hp === 1) {
      emit(at, 'final-two', 'update', { players, hp })
      // A transport retry preserves the original occurrence and timestamps.
      frames.push({ ...frames.at(-1)!, atMs: start + at + 1 })
    }
    previous = board
  }
  // A different notification arrives after its useful window.
  emit(30, 'stale', 'update', { players: 2, hp: 1 }, 17, 20)
  emit(35, 'ended', 'status', { phase: 'ended' })
  return frames
}

const [approval, runId, source, start] = process.argv.slice(2)
if (import.meta.main && approval === '--approved' && runId && source && start) {
  writeSync(1, JSON.stringify(match(runId, source, Number(start))))
}
