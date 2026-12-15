import { bits, lettering } from './hand-text.ts'
import type { Bitmap } from './stats.ts'

// Binary letter masks from the classic English raised spell. Read both the
// curved white title and the dark "Discover a minion" line. There are other
// Triple Rewards, including one offering prizes instead of minions.
const title = bits([
  '0000000f0000000', '000030048000000', '082033049d00000', '70a795a73de9802',
  '33269625b0e3dde', '333693ad9cb2916', '133600700203934',
])
const discover = bits([
  '00000000000000', '3a000000008000', '2c4dab62343098', '269b6f612aa154',
  '26715f452a8154', '2abfd7452a8154', '004c8200000000',
])
const tierLabel = bits(['4001c0001f00', '800180000d00', 'bea8bff7c576', 'aaa89bf5457c', 'aaa8ab454544', 'a6a8bb754574'])
// Upright body text uses a different typeface from the combat stats.
const numerals = [
  '3c7ee7e7e7e7e7e7e7e77e3c', '183878781818181818181818', '3c7e6ee7060e0e1c3870ffff',
  '3c7ee707073e3e0707e77e3c', '0e1e1e3e366666c6ffff0606', '7e7e60607c7e070707e77e3c',
  '3c7ee7e0fcfee7e7e7e77e3c', 'ffff070e0e1c1c3838707070',
  '3c7ee7e77e3c7ee7e7e77e3c', '3c7ee7e7e7e77f3f07e77e3c',
].map(hex => bits(hex.match(/../g)!))

// The caller verifies the raised card's green edges and position in hand.
// The title ribbon moves a few pixels independently of the body text.
export function tripleReward(image: Bitmap, center: number) {
  const best = lettering(image, center, 671)
  if (best(title, -60.5, 489, 2, true, 4) < .53 || best(discover, -56.5, 564, 2) < .53) return
  if (best(tierLabel, -54.5, 582, 2) < .53) return 'Triple Reward'
  const ranks = numerals.map((mask, digit) => ({ digit, score: best(mask, 41.5, 582, 1) }))
    .sort((a, b) => b.score - a.score)
  const first = ranks[0]
  return first.digit > 0 && first.digit <= 7 && first.score > .78 && first.score - ranks[1].score > .12
    ? 'Triple Reward [tier ' + first.digit + ']' : 'Triple Reward'
}
