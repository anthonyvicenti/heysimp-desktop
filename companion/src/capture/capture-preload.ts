import { ipcRenderer } from 'electron'
import { sampleVideo, stableChange } from './change.ts'

declare const MediaStreamTrackProcessor: new (options: {
  track: MediaStreamTrack; maxBufferSize: number
}) => { readable: ReadableStream<VideoFrame> }

// Runs only in the dedicated sandbox. No bridge in the untrusted page world.
window.addEventListener('DOMContentLoaded', () => {
  const status = document.querySelector<HTMLElement>('[role=status]')!
  const source = document.querySelector<HTMLSelectElement>('#source')!
  const video = document.querySelector('video')!
  const preview = document.querySelector<HTMLButtonElement>('#preview')!
  const select = document.querySelector<HTMLButtonElement>('#select')!
  const cancel = document.querySelector<HTMLButtonElement>('#cancel')!
  document.querySelector('main')!.style.padding = '1.5rem'
  document.querySelector('h1')!.style.margin = '0'
  document.querySelector('footer')!.style.textAlign = 'right'
  video.style.width = '100%'
  video.style.maxHeight = '205px'
  video.style.borderRadius = '12px'
  video.style.marginTop = '.75rem'

  const change = stableChange()
  let rgba = new Uint8ClampedArray(0)
  let reader: ReadableStreamDefaultReader<VideoFrame> | undefined
  let stream: MediaStream | undefined
  let track: MediaStreamTrack | undefined
  let epoch = 0
  let analyzing = false
  let animatedBoard = false
  let paused = false
  let encoding = false
  let closed = false
  let frameErrors = 0

  function close() {
    if (closed) return
    closed = true
    epoch++
    void reader?.cancel().catch(() => {})
    rgba.fill(0)
    change.reset()
    video.srcObject = null
    stream?.getTracks().forEach(t => t.stop())

  }

  function fail() {
    if (closed) return
    close()
    ipcRenderer.send('capture:lost')
  }

  function blank() {
    epoch++
    change.reset()
    if (!paused && analyzing) ipcRenderer.send('capture:blank')
    paused = true
  }

  let encodeCanvas: HTMLCanvasElement | undefined
  let encodeCtx: CanvasRenderingContext2D | null = null

  async function sampleFrame(frame: VideoFrame) {
    if (closed || !analyzing || encoding) return
    if (!track || track.readyState !== 'live') return fail()
    const { width, height } = frame.visibleRect ?? {width:0,height:0}
    if (track.muted || !width || !height) return blank()
    const ticket = epoch
    if (width * height > 3840 * 2160) return fail()
    try {
      // Repeated drawImage(video) retained whole RGBA surfaces under software
      // rendering. Copy to a single reusable buffer and close every frame.
      const layout = { format: 'RGBA' as const, layout: [{stride:width*4, offset:0}] }
      if (rgba.length !== width * height * 4) rgba = new Uint8ClampedArray(width * height * 4)
      await frame.copyTo(rgba, layout)
      frameErrors = 0
      if (closed || track.muted || ticket !== epoch) return
      const sample = sampleVideo(rgba, width, height, animatedBoard)
      const result = change.compare(sample, animatedBoard ? performance.now() : undefined)
      if (result === 'blank') return blank()
      if (result !== 'changed') return
      paused = false
      // Fast zero-PNG path: convert RGBA -> BGRA directly and transfer raw bitmap
      // when <=1440p (skips 150-300ms PNG encode + main-thread PNG decode).
      if (height <= 1440 && width <= 2560) {
        const bgra = new Uint8Array(width * height * 4)
        for (let i = 0; i < bgra.length; i += 4) {
          bgra[i] = rgba[i + 2]
          bgra[i + 1] = rgba[i + 1]
          bgra[i + 2] = rgba[i]
          bgra[i + 3] = rgba[i + 3]
        }
        if (!closed && ticket === epoch && !paused && !track?.muted) {
          ipcRenderer.send('capture:raw', { width, height, bgra })
        }
        bgra.fill(0)
        return
      }
      if (!encodeCanvas) {
        encodeCanvas = document.createElement('canvas')
        encodeCtx = encodeCanvas.getContext('2d')
      }
      if (encodeCanvas.width !== width || encodeCanvas.height !== height) {
        encodeCanvas.width = width
        encodeCanvas.height = height
      }
      encodeCtx!.putImageData(new ImageData(rgba, width, height), 0, 0)
      encoding = true
      encodeCanvas.toBlob(async blob => {
        try {
          if (closed || paused) return
          if (!blob || blob.size > 16 * 1024 * 1024) return fail()
          const bytes = new Uint8Array(await blob.arrayBuffer())
          if (!closed && ticket === epoch && !paused && !track?.muted) ipcRenderer.send('capture:frame', bytes)
          bytes.fill(0)
        } catch {
          if (!track || track.readyState !== 'live' || ++frameErrors >= 10) fail()
        }
        finally { encoding = false }
      }, 'image/png')
    } catch {
      // Transient DXGI/DWM surface glitches (e.g. game scene switches or Alt-Tab)
      // should not tear down a live capture session unless the track itself ended.
      if (!track || track.readyState !== 'live' || ++frameErrors >= 10) fail()
    }
  }

  async function pump(track: MediaStreamTrack) {
    try {
      reader = new MediaStreamTrackProcessor({track, maxBufferSize:1}).readable.getReader()
      while (!closed) {
        const {done,value} = await reader.read()
        if (done) { if (!closed) fail(); return }
        try { await sampleFrame(value) } finally { value.close() }
      }
    } catch { if (!closed) fail() }
  }

  ipcRenderer.on('capture:list', (_event, payload: string[] | { labels: string[]; targetName?: string; hint?: string }) => {
    const labels = Array.isArray(payload) ? payload : payload.labels
    const heading = document.querySelector('h1')
    if (!Array.isArray(payload) && payload.targetName && heading) {
      heading.textContent = 'Select your ' + payload.targetName + ' window'
    }
    for (const label of labels) source.add(new Option(label))
    preview.disabled = !labels.length
    if (!labels.length) {
      status.textContent = !Array.isArray(payload) && payload.hint
        ? payload.hint
        : 'No open window found. Open the app in windowed or borderless mode, or analyze a screenshot instead.'
    } else if (!Array.isArray(payload) && payload.hint) {
      status.textContent = payload.hint
    }
  })
  ipcRenderer.once('capture:start', (_event, board: boolean) => {
    if (closed || !track || track.readyState !== 'live' || analyzing) return fail()
    analyzing = true
    animatedBoard = board === true
    track.enabled = true
    video.pause()
    video.srcObject = null
    void pump(track)
  })
  ipcRenderer.once('capture:stop', close)
  window.addEventListener('pagehide', close)
  function decline() {
    close()
    ipcRenderer.send('capture:cancel')
  }
  cancel.addEventListener('click', decline)
  window.addEventListener('keydown', event => { if (event.key === 'Escape') decline() })
  preview.addEventListener('click', async () => {
    preview.disabled = source.disabled = true
    status.textContent = 'Opening a local video-only preview…'
    try {
      if (!await ipcRenderer.invoke('capture:choose', source.selectedIndex)) throw Error()
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 4, max: 5 } }, audio: false })
      const tracks = stream.getVideoTracks()
      track = tracks[0]
      if (closed || stream.getAudioTracks().length || tracks.length !== 1
        || track.getSettings().displaySurface !== 'window') throw Error()
      track.addEventListener('ended', fail)
      track.addEventListener('mute', () => { if (analyzing) blank() })
      video.muted = true
      video.srcObject = stream
      video.hidden = false
      await video.play()
      if (closed) throw Error()
      status.textContent = 'Check the preview, then click Use this window.'
      preview.hidden = true
      select.hidden = false
      select.focus()
    } catch {
      stream?.getTracks().forEach(t => t.stop())
      video.srcObject = null
      video.hidden = preview.hidden = true
      status.textContent = 'Window preview unavailable. Cancel and try a screenshot instead.'
      cancel.focus()
    }
  })
  select.addEventListener('click', () => {
    if (closed || !track || track.readyState !== 'live') return fail()
    select.disabled = true
    track.enabled = false
    ipcRenderer.send('capture:selected')
  })
})
