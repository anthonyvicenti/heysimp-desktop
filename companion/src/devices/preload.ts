export const output = { command: 'companion:audio', state: 'companion:audio-state' }
export type AudioCommand = { type: 'play'; id: string; bytes: Uint8Array } | { type: 'stop'; id: string }
type Listener = (event: unknown, command: AudioCommand) => void
interface OutputIpc {
  on(channel: string, listener: Listener): void
  off(channel: string, listener: Listener): void
  send(channel: string, id: string, status: string): void
}

// This stays in the isolated preload. No page API can submit a clip or choose an output path.
export function installAudioOutput(ipc: OutputIpc, makeAudio = () => new Audio(), scope = window) {
  let active: { id: string; stop(): void } | undefined
  const listen: Listener = (_event, command) => {
    if (command.type === 'stop') {
      if (active?.id === command.id) active.stop()
      return
    }
    const { id, bytes } = command
    active?.stop()
    const audio = makeAudio()
    const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'audio/wav' }))
    const devices = scope.navigator.mediaDevices
    function stop() {
      if (active?.id !== id) return
      active = undefined
      devices?.removeEventListener('devicechange', lost)
      audio.onplaying = audio.onended = audio.onerror = null
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
      URL.revokeObjectURL(url)
    }
    function finish(status: 'failed' | 'output-lost' | 'finished') {
      if (active?.id !== id) return
      stop()
      ipc.send(output.state, id, status)
    }
    const lost = () => finish('output-lost')
    active = { id, stop }
    // The deliberate choice is the current system output only. Never switch devices on loss.
    devices?.addEventListener('devicechange', lost)
    audio.onplaying = () => {
      audio.onplaying = null
      if (active?.id === id) ipc.send(output.state, id, 'started')
    }
    audio.onended = () => finish('finished')
    audio.onerror = () => finish('failed')
    audio.src = url
    void audio.play().catch(() => finish('failed'))
  }
  function dispose() {
    active?.stop()
    ipc.off(output.command, listen)
    scope.removeEventListener('pagehide', dispose)
  }
  ipc.on(output.command, listen)
  scope.addEventListener('pagehide', dispose)
  return dispose
}
