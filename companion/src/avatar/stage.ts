import type { PlaybackEvent } from '../contracts/index.ts'

/** Mirror the existing stage protocol without transferring clips or launching the account stage. */
export function stageSignal(event: PlaybackEvent): { type: 'playback'; id: string; status: 'started' | 'failed' | 'ended' } {
  return { type: 'playback', id: event.playbackId,
    status: event.status === 'started' ? 'started' : event.status === 'failed' ? 'failed' : 'ended' }
}

export function stagePose(active: boolean): { type: 'state'; state: 'speaking' | 'idle' } {
  return { type: 'state', state: active ? 'speaking' : 'idle' }
}
