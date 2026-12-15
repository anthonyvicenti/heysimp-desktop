/**
 * Background worker thread for Hearthstone Battlegrounds CV (`readBoard`).
 * Keeps 70M-250M FLOPs of portrait NCC matching completely off Electron's
 * main process event loop so UI, overlay HUD, and audio never stutter.
 */
import { parentPort } from 'node:worker_threads'
import type { Candidate, ReaderSpec, SourceFrame } from '../contracts/modules.ts'
import { lobbyReader } from './lobby.ts'
import { readBoard } from './reader.ts'

export type BoardWorkerRequest =
  | { type: 'clear' }
  | {
      type: 'read'
      id: number
      frame: SourceFrame
      width: number
      height: number
      data: ArrayBuffer
      spec: ReaderSpec
      useLobby: boolean
    }

export type BoardWorkerResponse = {
  id: number
  candidate?: Candidate
  error?: string
}

const port = parentPort
if (port) {
  const notices = lobbyReader()
  port.on('message', (msg: BoardWorkerRequest) => {
    if (msg.type === 'clear') {
      notices.clear()
      return
    }
    const bytes = new Uint8Array(msg.data)
    try {
      const candidate = readBoard(
        msg.frame,
        { width: msg.width, height: msg.height, data: bytes },
        msg.spec,
        msg.useLobby ? notices : undefined,
      )
      port.postMessage({ id: msg.id, candidate } satisfies BoardWorkerResponse)
    } catch (err) {
      port.postMessage({
        id: msg.id,
        error: err instanceof Error ? err.message : String(err),
      } satisfies BoardWorkerResponse)
    } finally {
      bytes.fill(0)
    }
  })
}
