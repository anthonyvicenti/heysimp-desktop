import { repeatsBattlecries, type Card } from './cards.ts'

type Slot = {
  base: string
  label: string
  golden: boolean
  card?: Card
  tribes: readonly string[]
  tags: readonly string[]
  attack?: number
}

const hasType = (u: Slot, tribe: string) => u.tribes.includes(tribe) || u.tribes.includes('All')
const hasTag = (u: Slot, tag: string) => u.tags.includes(tag) || u.card?.tags.includes(tag)

// A tribe in a spell's text can be an optional bonus, a required target,
// or the type of card it creates. Only check confirmed requirements here.
export function spellPlan(u: Slot, board: Slot[], shop: Slot[], armor?: number) {
  if (u.card?.kind !== 'spell') return
  const ally = (tribe: string) => board.filter(v => hasType(v, tribe))
  const stock = shop.filter(v => v.card?.kind === 'minion')
  const missing = (tribe: string) => ({ skip: 'No friendly ' + tribe + ' target is visible.' })
  switch (u.base) {
    case 'Armor Stash':
      if (armor == null) return { skip: 'Check your armor first. This sets it to 5.' }
      if (armor === 5) return { skip: 'You already have 5 armor.' }
      if (armor > 5) return { skip: 'It would lower your armor from ' + armor + ' to 5.' }
      return { why: 'raises your armor from ' + armor + ' to 5' }
    case 'Nimble Wingbeat': {
      const dragons = ally('Dragon')
      const target = dragons.filter(v => !hasTag(v, 'windfury')).sort((a,b) => (b.attack ?? 0) - (a.attack ?? 0))[0] ?? dragons[0]
      if (!target) return missing('Dragon')
      return { why: 'give ' + target.label + ' +8 Health' + (hasTag(target, 'windfury') ? '' : ' and Windfury') }
    }
    case "Murky's Fish":
    case 'Unholy Ritual': {
      const tribe = u.base === 'Unholy Ritual' ? 'Undead' : 'Murloc'
      const target = ally(tribe)[0]
      if (!target) return missing(tribe)
      return { why: 'target ' + target.label + '. ' + u.card.effect.replace(/\.$/, '') }
    }
    case 'Butchering': {
      const undead = ally('Undead')
      if (!undead.length) return missing('Undead')
      if (undead.length === 1) return { skip: 'It would destroy your only visible Undead, ' + undead[0].label + '.' }
      break
    }
    case "Marauder's Contract": {
      const pirates = stock.filter(v => hasType(v, 'Pirate'))
      if (!pirates.length) return { skip: 'No Pirate is visible in the shop.' }
      if (pirates.length === 1 && shop.every(v => v.card)) return { why: 'take the only shop Pirate, ' + pirates[0].label }
      break
    }
    case 'Arcane Absorption':
    case 'Corrupted Cupcakes':
    case 'Methodical Madness': {
      const tribe = u.base === 'Arcane Absorption' ? 'Elemental' : 'Demon'
      if (!ally(tribe).length) return missing(tribe)
      if (!stock.length) return { skip: 'No shop minion is visible to supply stats.' }
      break
    }
    case 'Dragonstorm':
    case 'Guzzle the Goop':
      if (!ally('Dragon').length) return missing('Dragon')
      break
    case 'Sanctify':
      if (!board.some(v => hasTag(v, 'divine shield'))) return { skip: 'No friendly Divine Shield is visible.' }
      break
  }
}

export function battlecryCount(board: Slot[]) {
  const repeaters = board.filter(v => repeatsBattlecries(v.base))
  const repeater = repeaters.find(v => v.golden) ?? repeaters[0]
  return { repeater, multiple: repeaters.length > 1, repeats: repeater?.golden ? 3 : repeater ? 2 : 1 }
}

// The observed price already includes active effects. Spend the fewest
// free slots needed for the visible discounts, stopping at zero.
export function heldDiscount<T extends Slot>(board: T[], hand: T[], cost: number) {
  if (cost <= 0 || board.length >= 7) return
  const { repeater, multiple, repeats } = battlecryCount(board)
  const reduction = (v: Slot) => (v.golden ? 2 : 1) * (v.base === 'Deck Swabbie' ? repeats : 1)
  const candidates = hand.filter(u => u.base === 'Deck Swabbie' || u.base === 'Gift Pilferer')
    .sort((a,b) => reduction(b) - reduction(a))
  if (!candidates.length) return
  const play: T[] = []
  let price = cost
  for (const u of candidates) {
    if (!price || board.length + play.length === 7) break
    play.push(u)
    price = Math.max(0, price - reduction(u))
  }
  const swabbie = play.some(v => v.base === 'Deck Swabbie')
  const uncertain = swabbie && price > 0 && (board.some(v => !v.card) || multiple)
  const source = swabbie && repeater ? 'With ' + repeater.label + ', the upgrade' : 'The upgrade'
  const names = [...new Set(play.map(u => u.label))].map(name => {
    const n = play.filter(v => v.label === name).length
    return n > 1 ? n + ' copies of ' + name : name
  })
  const line = 'Play ' + names.join(' and ') + ' first for 0 gold. ' + source + ' drops from '
    + cost + ' to ' + (uncertain ? 'at most ' : '') + price + ' gold.'
  return { play, price, uncertain, line }
}
