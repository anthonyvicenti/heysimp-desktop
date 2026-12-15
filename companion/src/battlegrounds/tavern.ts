import { priceLayout, readGold, type Bitmap, type BoardStats } from './stats.ts'

interface Tavern {
  tier?: number
  levelCost?: number
  refreshCost?: number
  gold?: number
}

type Measure = (r: number, g: number, b: number) => boolean
const purple: Measure = (r, g, b) => r > 64 && b > 58 && r - g > 34 && b - g > 25
const yellow: Measure = (r, g, b) => r > 130 && g > 90 && r - b > 72 && g - b > 40 && r - g < 80

// Count disconnected yellow stars inside the small purple badge next to
// the innkeeper. The big single star on the upgrade button isn't our tier.
export function countStars(matches: (x: number, y: number, test: Measure) => boolean) {
  const pixels = new Set<number>()
  const stride = 64
  let background = 0
  for (let y = -22; y <= 22; ++y) {
    for (let x = -25; x <= 25; ++x) {
      if (matches(x, y, yellow)) pixels.add((y + 22) * stride + x + 25)
      else if (matches(x, y, purple)) background++
    }
  }
  if (background < 300) return
  const stars: { x: number; y: number }[] = []
  for (const seed of pixels) {
    const todo = [seed]
    pixels.delete(seed)
    let left = 50, right = 0, top = 44, bottom = 0
    for (let i = 0; i < todo.length; ++i) {
      const p = todo[i], x = p % stride, y = Math.floor(p / stride)
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
      for (let dy = -1; dy <= 1; ++dy) {
        for (let dx = -1; dx <= 1; ++dx) {
          const neighbor = p + dy * stride + dx
          if (pixels.delete(neighbor)) todo.push(neighbor)
        }
      }
    }
    if (todo.length < 20) continue
    if (todo.length > 130 || right - left > 16 || bottom - top > 16) return
    stars.push({ x: (left + right) / 2 - 25, y: (top + bottom) / 2 - 22 })
  }
  // Verify the layout too. A tooltip hiding one side must not lower our tier.
  const middle = [[0, 0]]
  const pair = (y: number) => [[-9, y], [9, y]]
  const patterns = [
    [], middle, pair(0), [...pair(-6), [0, 7]], [...pair(-7), ...pair(7)],
    [...pair(-12), ...middle, ...pair(12)], [...pair(-12), ...pair(0), ...pair(12)],
  ]
  if (!stars.length || !patterns[stars.length]) return
  if (patterns[stars.length].every(([x, y]) =>
    stars.some(s => Math.abs(s.x - x) <= 4 && Math.abs(s.y - y) <= 4))) return stars.length
}

/** Coordinates relative to the Refresh price account for cropped or wider UI layouts. */
export function readTavern(image: Bitmap, scanned?: BoardStats): Tavern | undefined {
  const { data, width, height } = image
  if (height < 420 || width < height * 1.2 || data.length !== width * height * 4) return
  const layout = scanned ? scanned.prices : priceLayout(image)
  if (!layout) return
  const { refresh, upgrade, origin, stretch } = layout
  const scale = height / 823
  const matches = (x: number, y: number, test: Measure) => {
    const index = 4 * (Math.round(y * scale) * width + Math.round(width / 2 + x * scale))
    return test(data[index + 2], data[index + 1], data[index])
  }
  function button(x: number, y: number) {
    let violet = 0, gold = 0
    for (let i = -26; i < 26; i += 2) {
      for (let j = -26; j < 26; j += 2) {
        if (matches(x + i, y + j, purple)) violet++
        if (matches(x + i, y + j, yellow)) gold++
      }
    }
    return violet > 150 && gold > 60
  }
  if (!button(refresh.x, refresh.y + 43) || !button(refresh.x + 85 * stretch, refresh.y + 19)) return
  const levelCost = upgrade && button(upgrade.x, upgrade.y + 43) ? upgrade.value : undefined
  const tier = countStars((x, y, test) => matches(origin - 59 * stretch + x, refresh.y + 55 + y, test))
  const gold = scanned ? scanned.gold : readGold(image, origin + 229 * stretch, stretch)
  return { tier, levelCost, refreshCost: refresh.value, gold }
}
