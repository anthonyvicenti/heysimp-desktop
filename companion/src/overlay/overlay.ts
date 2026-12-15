import './overlay.css'
import { mountOverlay } from './view.ts'
import type { OverlayBridge } from './bridge.ts'

declare global {
  interface Window { floatingCompanion: OverlayBridge }
}

const dispose = mountOverlay(document.querySelector('main')!, window.floatingCompanion)
window.addEventListener('pagehide', dispose, { once: true })
