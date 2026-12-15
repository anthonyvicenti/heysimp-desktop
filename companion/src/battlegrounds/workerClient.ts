import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { Candidate, ReaderSpec, SourceFrame } from '../contracts/modules.ts'
import type { BoardWorkerRequest, BoardWorkerResponse } from './boardWorker.ts'

export interface BoardWorkerClient {
  read(
    frame: SourceFrame,
    width: number,
    height: number,
    data: Buffer,
    spec: ReaderSpec,
    useLobby: boolean,
    signal: AbortSignal,
  ): Promise<Candidate | undefined>
  clear(): void
  dispose(): void
}

export function createBoardWorker(distDir?: string): BoardWorkerClient | undefined {
  if (!distDir) return undefined
  const script = join(distDir, 'board-worker.cjs')
  if (!existsSync(script)) return undefined

  let worker: Worker | null = null
  let nextId = 0
  let disposed = false
  const pending = new Map<number, { resolve: (c: Candidate | undefined) => void; reject: (err: Error) => void }>()

  function failAll(reason: Error) {
    for (const entry of pending.values()) entry.reject(reason)
    pending.clear()
  }

  function ensure(): Worker {
    if (worker) return worker
    const created = new Worker(script)
    created.on('message', (msg: BoardWorkerResponse) => {
      const entry = pending.get(msg.id)
      if (!entry) return
      pending.delete(msg.id)
      if (msg.error) entry.reject(new Error(msg.error))
      else entry.resolve(msg.candidate)
    })
    created.on('error', (err) => {
      if (worker === created) worker = null
      failAll(err instanceof Error ? err : new Error(String(err)))
    })
    created.on('exit', () => {
      if (worker === created) worker = null
      failAll(new Error('Board worker exited'))
    })
    worker = created
    return created
  }

  return {
    read(frame, width, height, data, spec, useLobby, signal) {
      if (disposed || signal.aborted) return Promise.reject(new Error('aborted'))
      const id = ++nextId
      // Copy into an owned ArrayBuffer so transfer detaches only this slice.
      const copy = new Uint8Array(data.byteLength)
      copy.set(data)
      data.fill(0)
      return new Promise<Candidate | undefined>((resolve, reject) => {
        const onAbort = () => {
          pending.delete(id)
          reject(new Error('aborted'))
        }
        signal.addEventListener('abort', onAbort, { once: true })
        pending.set(id, {
          resolve: (c) => {
            signal.removeEventListener('abort', onAbort)
            resolve(c)
          },
          reject: (err) => {
            signal.removeEventListener('abort', onAbort)
            reject(err)
          },
        })
        try {
          const req: BoardWorkerRequest = {
            type: 'read',
            id,
            frame,
            width,
            height,
            data: copy.buffer,
            spec,
            useLobby,
          }
          ensure().postMessage(req, [copy.buffer])
        } catch (err) {
          pending.delete(id)
          signal.removeEventListener('abort', onAbort)
          reject(err instanceof Error ? err : new Error(String(err)))
        }
      })
    },
    clear() {
      if (disposed || !worker) return
      try {
        worker.postMessage({ type: 'clear' } satisfies BoardWorkerRequest)
      } catch {
        // Ignore if worker already exited.
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      failAll(new Error('Board worker disposed'))
      const active = worker
      worker = null
      if (active) void active.terminate().catch(() => undefined)
    },
  }
}
