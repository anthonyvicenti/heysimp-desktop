import { handCenters } from './hand-layout.ts'
import { bits, lettering } from './hand-text.ts'
import { hoverCenters, hoveredMinion } from './hover.ts'
import { tierBadge } from './layout.ts'
import { matchPortrait } from './portrait.ts'
import { tripleReward } from './reward.ts'
import { readHeldStats, type Bitmap } from './stats.ts'

// Gold Coin (TB_BaconShop_HP_008a) has no Tavern tier or shop print. This
// 7 × 9 descriptor samples the held art in the public Duos recording still.
const coin = [['Gold Coin', 'RZWNOtSLR5RoRZSMSuNXMkMkQjU0OcM1NFNERkeFlDM1NFNUV1V0i2x0M0NVWGemnH3I6mQ0Rkame23Z7K7bc0lkuVy3647dyrlm2F6W637JmJU1NIaLeKVXM3MmQ3A=']]

function ordinaryCard(image: Bitmap, x: number, offset: number, verified?: ReadonlySet<string>) {
  // Cards at the edges of a fan sit lower and tilt outwards.
  const scale = image.height / 823
  const y = (750 + 3.5 * offset ** 2) * scale
  const angle = offset * .19
  const dx = (-36 * Math.cos(angle) + 23 * Math.sin(angle)) * scale
  const dy = (-36 * Math.sin(angle) - 23 * Math.cos(angle)) * scale
  const badge = tierBadge(image, x + dx, y + dy, 18 * scale)
    || !offset && tierBadge(image, x - 37 * scale, y - 25 * scale, 19 * scale)
  const offsets = [-2, 0, 2].flatMap(i => [-2, 0, 2].map(j => [i * scale, j * scale]))
  const match = matchPortrait(image, x, y, [84 * scale], offsets, false, badge ? undefined : coin, angle)
  if (badge && match.shared && verified?.has(match.shared)) return match.shared
  if (badge) return match.score >= .84 && match.margin >= .15 ? match.name : null
  return match.score >= .9 ? match.name : null
}

function raisedCard(image: Bitmap, x: number) {
  const card = hoveredMinion(image)
  if (!card || Math.abs(card.x - x) > .015 * image.height) return null
  const { attack, health } = readHeldStats(image, card.x)
  const stats = attack == null && health == null ? '' : ' ' + (attack ?? '?') + '/' + (health ?? '?')
  return (card.golden ? 'Golden ' : '') + card.name + stats
}

// The portrait is covered. In the classic English layout, the visible
// "Replic..." prefix together with "Magnetic" identifies one minion.
const prefix = bits([
  '000000000', '0000048e0', '20000cc25', '360044d8d', '333364de6', '334924cc0',
  '3e7126c00', '366120000', '3b3980000', '000180000', '000000000',
])
const magnetic = bits([
  '000000080', '330080680', '3777777b8', '375555ea8', '3f7757ea0',
  '2fd455ea8', '2bf7d73b8', '000d80000', '000700000', '000000000',
])
function coveredMinion(image: Bitmap, x: number) {
  const s = image.height / 823
  if (!tierBadge(image, x - 39 * s, 723 * s, 19 * s)) return null
  const best = lettering(image, x, 991)
  return best(prefix, -51, 947, 1, true) > .57 && best(magnetic, -17, 978, 1) > .63
    ? 'Replicating Menace' : null
}

/** Preserve covered slots. An omitted hand is unknown and an empty hand is
 * an observation. Small portraits have no readable in-play numbers. */
export function readHand(image: Bitmap, verified?: ReadonlySet<string>): (string | null)[] | undefined {
  const centers = handCenters(image)
  if (!centers) {
    const raised = hoverCenters(image)
    if (raised.length !== 1) return
    const slots = handCenters(image, raised[0])
    if (!slots) return
    const card = tripleReward(image, raised[0]) ?? raisedCard(image, raised[0])
    if (slots.length === 2) return [coveredMinion(image, slots[0]), card]
    if (card) return [card]
    return
  }
  if (centers.length <= 3) return centers.map(x => ordinaryCard(image, x, 0, verified))
  // In the verified five-card fan the raised rightmost card obscures
  // the fourth portrait. Its title confirms an occupied slot only.
  return centers.map((x, i) => {
    if (i < 3) return ordinaryCard(image, x, i - 2, verified)
    return i === 4 ? raisedCard(image, x) : null
  })
}
