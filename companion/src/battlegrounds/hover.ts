import { tierBadge } from './layout.ts'
import { matchPortrait } from './portrait.ts'
import type { Bitmap } from './stats.ts'

/** The green outline of an enlarged hand card spans the lower board. Both
 * spells and minions can have this outline. Return actual screen coordinates.
 */
export function hoverCenters({ width, height, data }: Bitmap): number[] {
  if (height < 420 || width < height * 1.2 || data.length !== width * height * 4) return []
  const bands: number[][] = []
  for (let x = Math.round(width / 2 - height * .52); x < width / 2 + height * .52; x++) {
    let hits = 0
    for (let i = 0; i < 24; i++) {
      const y = Math.round(height * (.60 + i * .011))
      const p = (width * y + x) * 4
      const g = data[p + 1]
      if (g > 170 && g - data[p] > 55 && g - data[p + 2] > 42) hits++
    }
    if (hits < 16) continue
    const last = bands.at(-1)
    if (last && x - last[1] < height * .007) last[1] = x
    else bands.push([x, x])
  }
  const edges = bands.filter(([a, b]) => b > a && b - a < .035 * height).map(([a, b]) => (a + b) / 2)
  const centers = []
  for (let i = 1, j = 0; i < edges.length; i++) {
    while (edges[i] - edges[j] > .32 * height) j++
    if (edges[i] - edges[j] >= .29 * height) centers.push((edges[i] + edges[j]) / 2)
  }
  return centers
}

// A Golden card has both gilded rails and a dark text panel. Ordinary class
// borders can be yellow too. Withhold the card on conflicting or weak cues.
function goldenFrame({ data, width, height }: Bitmap, x: number): boolean | undefined {
  function fraction(cx: number, cy: number, w: number, h: number, test: (r: number, g: number, b: number) => boolean) {
    let hits = 0
    for (let j = -5; j <= 5; j++) {
      const y = Math.round(height * (cy + j * h / 11))
      for (let i = -4; i <= 4; i++) {
        const p = (y * width + Math.round(x + height * (cx + i * w / 9))) * 4
        if (test(data[p + 2], data[p + 1], data[p])) hits++
      }
    }
    return hits / 99
  }
  const gold = (r: number, g: number, b: number) =>
    r >= 170 && g >= 125 && r - b > 65 && g - b > 28 && r >= g && g > r * .68
  const left = fraction(-.122, .65, .018, .085, gold)
  const right = fraction(.122, .65, .018, .085, gold)
  const dark = fraction(0, .856, .20, .092, (r, g, b) => r > 38 && r < 121 && r - b > 5 && g > b)
  if (left > .4 && right > .4 && dark > .58) return true
  const light = fraction(0, .856, .20, .092, (r, g, b) => r >= 136 && g >= 112 && b >= 84 && r > g && g > b)
  if (Math.min(left, right) < .35 && light > .5) return false
}

export function hoveredMinion(image: Bitmap): { x: number; name: string; golden: boolean } | undefined {
  const centers = hoverCenters(image)
  if (centers.length !== 1) return
  const x = centers[0], h = image.height
  if (!tierBadge(image, x - .112 * h, .554 * h, .051 * h)) return
  const golden = goldenFrame(image, x)
  if (golden == null) return
  const offsets = [-.005, 0, .005].flatMap(dx => [-.005, 0, .005].map(dy => [dx * h, dy * h]))
  const match = matchPortrait(image, x, h * .64, [h * .26, h * .27], offsets)
  if (match.score >= .84 && match.margin >= .15) return { x, name: match.name, golden }
}
