import type { Bitmap } from './stats.ts'

// Small binary masks for the curved white title and dark rules text. Match
// contrast rather than absolute brightness to tolerate the animated glow.
export const bits = (rows: string[]) => rows.map(row => [...row].flatMap(d =>
  [...parseInt(d, 16).toString(2).padStart(4, '0')].map(Number)))

export function lettering({ data, width, height }: Bitmap, center: number, units: number) {
  const s = height / units
  function score(mask: number[][], x: number, y: number, pitch: number, light = false) {
    let total = 0, squares = 0, positive = 0, ink = 0
    const count = mask.length * mask[0].length
    for (let j = 0; j < mask.length; j++) {
      for (let i = 0; i < mask[j].length; i++) {
        let value = 0
        for (let py = 0; py < pitch; py++) {
          const row = width * Math.floor((y + j * pitch + py + .5) * s)
          for (let px = 0; px < pitch; px++) {
            const p = 4 * (row + Math.floor(center + (x + i * pitch + px + .5) * s))
            value += data[p + 1]
          }
        }
        total += value
        squares += value * value
        positive += mask[j][i] * value
        ink += mask[j][i]
      }
    }
    const variance = squares - total * total / count
    if (variance < count * (18 * pitch * pitch) ** 2) return 0
    return (light ? 1 : -1) * (positive - total * ink / count) / Math.sqrt(variance * ink * (1 - ink / count))
  }
  return function best(mask: number[][], left: number, top: number, pitch: number, light = false, rise = 1.5) {
    let result = 0
    for (let x = -2; x <= 2; x += .5)
      for (let y = -rise; y <= 1; y += .5)
        result = Math.max(result, score(mask, left + x, top + y, pitch, light))
    return result
  }
}
