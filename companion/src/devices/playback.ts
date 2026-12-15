import { randomUUID } from 'node:crypto'
import type { BrowserWindow, IpcMainEvent } from 'electron'
import type { PlaybackDriver } from '../contracts/index.ts'
import { output, type AudioCommand } from './preload.ts'

export function createDesktopPlayback(window: BrowserWindow): PlaybackDriver & { dispose(): void } {
  const contents = window.webContents
  const { ipc } = contents
  let active: (() => void) | undefined
  let closed = false
  function send(command: AudioCommand) {
    if (!contents.isDestroyed()) contents.send(output.command, command)
  }
  return {
    async prepare(clip, signal) {
      signal.throwIfAborted()
      if (closed || contents.isDestroyed()) throw Error('Audio unavailable')
      const id = randomUUID()
      let started = false
      let disposed = false
      let deadline: ReturnType<typeof setTimeout> | undefined
      let receive: ((event: IpcMainEvent, token: unknown, state: unknown) => void) | undefined
      function stop() {
        if (disposed) return
        disposed = true
        clearTimeout(deadline)
        if (active === stop) active = undefined
        if (receive) ipc.off(output.state, receive)
        signal.removeEventListener('abort', stop)
        if (started) send({ type: 'stop', id })
      }
      return {
        start(emit) {
          if (started || disposed || signal.aborted || closed || contents.isDestroyed()) {
            throw Error('Audio unavailable')
          }
          active?.()
          active = stop
          started = true
          signal.addEventListener('abort', stop, { once: true })
          const expire = () => {
            stop()
            emit('output-lost')
          }
          // A lost preload or an interrupted window reload must eventually release the sink.
          deadline = setTimeout(expire, 15_000)
          receive = (event, token, state) => {
            if (token !== id || disposed || event.senderFrame !== contents.mainFrame) return
            if (state === 'started' || state === 'finished' || state === 'failed' || state === 'output-lost') {
              if (state === 'started') {
                clearTimeout(deadline)
                deadline = setTimeout(expire, 15_000 + Math.ceil(clip.bytes.length / 16))
              } else stop()
              emit(state)
            }
          }
          ipc.on(output.state, receive)
          send({ type: 'play', id, bytes: clip.bytes })
        },
        stop, dispose: stop,
      }
    },
    dispose() {
      closed = true
      active?.()
    },
  }
}
