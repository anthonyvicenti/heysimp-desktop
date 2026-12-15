import { tierBadge } from './layout.ts'
import { matchPortrait } from './portrait.ts'
import spells from './spells.json' with { type: 'json' }
import type { Bitmap, StatSlot } from './stats.ts'

/** Recruit only. Require a positive read of the separate price coin and the
 * ordinary Tavern flag. A missing pair of minion stats alone proves nothing.
 * Discounts and balance changes can make the price differ from the catalog.
 */
export function identifySpell(image: Bitmap, slot: StatSlot, cost: number | undefined): string | null {
  if (cost == null || !Number.isInteger(cost) || cost < 0 || cost > 9
    || slot.attack != null || slot.health != null) return null
  const { height, width, data } = image
  if (height < 420 || data.length !== width * height * 4
    || !tierBadge(image, slot.x, slot.y - .069 * height, .027 * height)) return null
  const scale = height / 823
  const offsets = [-3, 0, 3].flatMap(dx => [-2, 1, 4].map(dy => [dx * scale, dy * scale]))
  const match = matchPortrait(image, slot.x, slot.y, [104 * scale, 112 * scale], offsets, true, spells)
  return match.score >= .84 && match.margin >= .15 ? match.name : null
}
