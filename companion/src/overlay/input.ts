import { env, platform } from 'node:process'
import { join } from 'node:path'
import type { BrowserWindow, Rectangle } from 'electron'

// X11 freezes Electron's cursor cache when the whole window ignores the mouse.
// Apply rectangles only when the layout or the display scale actually changes.
export function inputMask(win: BrowserWindow, distDir: string) {
  if (platform !== 'linux') return
  let previous: Buffer | undefined
  let shape: ((id: number, mask: Buffer) => boolean) | undefined
  if (env.DISPLAY && !env.WAYLAND_DISPLAY) {
    try { shape = require(join(distDir, 'overlay-input.node')) }
    catch { /* Keep the panel interactive if the native extension isn't available. */ }
  }
  if (!shape) return
  return (regions: Rectangle[], scale: number) => {
    if (!shape || !regions.length) return
    const next = Buffer.alloc(regions.length * 8)
    for (const [i, { x, y, width, height }] of regions.entries()) {
      const left = Math.floor(x * scale)
      const top = Math.floor(y * scale)
      const right = Math.ceil((x + width) * scale)
      const bottom = Math.ceil((y + height) * scale)
      if (Math.min(left, top) < -32768 || Math.max(right, bottom) > 32767) return
      next.writeInt16LE(left, i * 8)
      next.writeInt16LE(top, i * 8 + 2)
      next.writeUInt16LE(right - left, i * 8 + 4)
      next.writeUInt16LE(bottom - top, i * 8 + 6)
    }
    if (previous?.equals(next)) return
    if (shape(win.getNativeWindowHandle().readUInt32LE(0), next)) previous = next
    else {
      // On failure restore normal input rather than leaving an unreachable Stop.
      win.setIgnoreMouseEvents(true)
      win.setIgnoreMouseEvents(false)
      shape = undefined
    }
  }
}
