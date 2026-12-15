import { tierBadge } from './layout.ts'
import type { Bitmap } from './stats.ts'

type Measure = (r: number, g: number, b: number) => number
const luma: Measure = (r, g, b) => .21 * r + .72 * g + .07 * b
const lit: Measure = (r, g, b) => Number(luma(r, g, b) > 80)
const white: Measure = (r, g, b) => Number(Math.min(r, g, b) > 175)
const green: Measure = (r, g, b) => Number(g > 145 && g - r > 40 && g - b > 35)
const gold: Measure = (r, g, b) => Number(r > 135 && g > 65 && r - b > 60 && g - b > 12)
const purple: Measure = (r, g, b) => Number(r > 65 && b > 53 && r - g > 28 && b - g > 15)
const pale: Measure = (r, g, b) => Number(g > 110 && r > 125 && r - b > 6)

/** Portrait centers in the original bitmap. Only a visible empty tray
 * returns []. Pass a verified popup center for the small raised layouts. */
export function handCenters(image: Bitmap, raised?: number): number[] | undefined {
  const { width, height, data } = image
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || height < 420 ||
    width < height * 1.2 || data.length !== width * height * 4) return
  const scale = height / 823
  const center = (x: number) => width / 2 + x * scale
  const sample = (x: number, y: number, measure: Measure) => {
    const p = 4 * (Math.floor((y + .5) * scale) * width + Math.floor(center(x + .5)))
    return measure(data[p + 2], data[p + 1], data[p])
  }
  function mean(x: number, y: number, w: number, h: number, measure: Measure, step = 2) {
    let sum = 0, count = 0
    for (let j = y; j < y + h; j += step) {
      for (let i = x; i < x + w; i += step) {
        sum += sample(i, j, measure)
        count++
      }
    }
    return sum / count
  }

  // The empty tray is dark, with a lighter curved lip at the very bottom.
  // A solid black crop or an obscuring window must not clear a known hand.
  if (raised == null && mean(-160, 764, 260, 50, lit, 4) < .01) {
    const level = mean(-160, 764, 260, 50, luma, 4)
    const rise = mean(-60, 802, 80, 10, luma, 4) - mean(-60, 764, 80, 10, luma, 4)
    if (level > 14 && level < 45 && rise > 10) return []
    return
  }

  // The upper-left marker is either a tier flag or a number inside a coin.
  function marker(x: number, y: number) {
    if (tierBadge(image, center(x + 2), y * scale, 19 * scale)
      || tierBadge(image, center(x + 3), (y + 2) * scale, 19 * scale)) return true
    if (mean(x - 6, y - 6, 13, 13, white, 1) < .18) return false
    let ring = 0, outer = 0
    for (let i = 0; i < 24; i++) {
      const dx = Math.cos(i * Math.PI / 12), dy = Math.sin(i * Math.PI / 12)
      ring += sample(Math.round(x + 10 * dx), Math.round(y + 10 * dy), gold)
      outer += sample(Math.round(x + 15 * dx), Math.round(y + 15 * dy), gold)
    }
    return ring >= 14 && outer <= 8
  }
  const body = (x: number) => mean(x - 35, 764, 70, 50, lit) > .20 &&
    mean(x - 33, 777, 66, 20, white, 1) > .012

  if (raised != null) {
    // The enlarged card hides most of its neighbor. Require a separate
    // upper-left corner, lit rail, title fragment, text box and outer gaps.
    // JPEG compression can wash out the yellow stars. The remaining
    // purple and pale pixels confirm a corner only, never a card identity.
    const corner = marker(-123, 723) || mean(-130, 713, 17, 18, purple, 1) > .1
      && mean(-130, 713, 17, 18, pale, 1) > .05
    if (Math.abs(raised - center(21)) < 10 * scale && corner
      && mean(-135, 746, 10, 66, green) > .22 && mean(-126, 784, 30, 12, white, 1) > .04
      && mean(-110, 798, 63, 22, lit) > .35 && mean(-159, 763, 16, 50, lit) < .03
      && mean(112, 794, 20, 20, lit) < .03) return [center(-82), raised]
    // A centered popup alone is not enough. Other cards can protrude
    // from underneath an enlarged middle card in a larger hand.
    if (Math.abs(raised - center(-32)) <= 12 * scale && mean(-190, 789, 20, 24, lit) < .04
      && mean(115, 789, 20, 24, lit) < .04) return [raised]
    return
  }

  // Small hands sit just left of the hero. Verify every expected title
  // and marker, plus a gap on both sides, before accepting the count.
  const middle = -29
  for (let count = 1; count <= 3; count++) {
    const first = middle - 50 * (count - 1)
    const last = middle + 50 * (count - 1)
    if (mean(first - 79, 764, 20, 50, lit) > .03 || mean(last + 59, 764, 20, 50, lit) > .03) continue
    const row = Array.from({ length: count }, (_, i) => first + 100 * i)
    if (row.every(x => body(x) && marker(x - 40, 723))) return row.map(center)
  }

  // With the rightmost card raised, the remaining four fan out. Require
  // three separate corners, the fourth title below the popup and its own
  // green edge. The raised card has an enlarged flag and two lit edges.
  const fan = [middle - 168, middle - 84, middle, middle + 84]
  if (fan.every(body) && marker(fan[0] - 47, 756) && marker(fan[1] - 45, 736) &&
    marker(middle - 40, 723) && mean(-14, 788, 19, 30, green) > .20 &&
    mean(25, 788, 37, 17, white, 1) > .025 &&
    tierBadge(image, center(31), 452 * scale, 58 * scale) &&
    mean(-6, 500, 25, 125, green) > .25 && mean(230, 500, 24, 125, green) > .25)
    return [...fan, 125].map(center)
}
