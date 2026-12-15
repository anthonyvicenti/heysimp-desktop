import type { Card } from './cards.ts'
import { summonedToken } from './tokens.ts'

type Slot = {
  base: string
  label: string
  slot: number
  card?: Card
  golden: boolean
  tags: readonly string[]
  attack?: number
  health?: number
}

// A printed shield may already be gone. Only count shields seen on the
// actual board, including ones granted to normally unshielded minions.
const shielded = (v: Slot) => v.tags.includes('divine shield')
const interferes = new Set(['aura', 'adjacent buff', 'reborn', 'rally', 'cleave', 'start of combat', 'windfury', 'poisonous', 'venomous'])
const specialTriggers = new Set(['Khadgar', 'Holy Mackerel', 'Cobalt Guardian', 'Deflect-o-Bot', 'Bolvar, Fireblood'])

/** A no-cost move for Recruit. The caller checks the phase, gold and hand. */
export function positioning(board: readonly Slot[]) {
  if (board.length < 2 || board.length > 7 || board.some((v, i) => v.slot !== i + 1
    || v.card?.kind !== 'minion' || v.card.partial || v.attack == null || !v.health)) return
  const ghoul = board.find(v => v.base === 'Unstable Ghoul')
  const menace = board.find(v => v.base === 'Replicating Menace')
  if (!ghoul || ghoul.golden) return
  // Other death triggers, repeats, adjacent buffs or conversions can
  // change both the optimal lead and which summons survive the damage.
  for (const v of board) {
    const tags = [...v.tags, ...v.card!.tags]
    const otherSummons = tags.includes('summon') && !tags.includes('battlecry')
    if (specialTriggers.has(v.base) || tags.some(t => interferes.has(t))
      || v !== ghoul && v !== menace && (tags.includes('deathrattle') || otherSummons)) return
  }
  const lead = board.find(v => v !== ghoul && shielded(v) && v.attack! > 0)
  if (!lead) return
  const bots = menace?.card && summonedToken(menace.card, menace.attack!)
  const fragile = bots?.health === 1
  // Avoid moving a small shield ahead of a much larger opening strike.
  // A Menace that dies early risks losing its Microbots to Ghoul as well.
  const before = board.slice(0, board.indexOf(lead))
  const exposedAttack = fragile ? Math.min(8 - board.length, bots.count) * bots.attack : 0
  if (before.some(v => v.attack! > lead.attack! + (v === menace ? exposedAttack : 0))) return

  const name = board.some(v => v !== lead && v.base === lead.base) ? lead.label + ' in slot ' + lead.slot : lead.label
  const move = lead === board[0] ? 'Keep ' + name : 'Move ' + name
  const headline = move + ' far left so it can use Divine Shield before Ghoul dies.'
    + (fragile ? ' If Menace dies first, Ghoul can wipe its 1/1 Microbots.' : '')
  const notes = [
    'From the far left, ' + name + ' attacks first on your side. Taunt can still draw the enemy’s first hit to Unstable Ghoul before you attack.',
  ]
  const fragileAllies = board.filter(v => v !== ghoul && !shielded(v) && v.health === 1)
  const losses = fragileAllies.map(v => v.label)
  const victims = losses.length > 1 ? losses.slice(0, -1).join(', ') + ' and ' + losses.at(-1) : losses[0]
  notes.push('If Unstable Ghoul dies first, its 1 damage removes any remaining Divine Shields'
    + (victims ? ' and kills ' + victims + ' at 1 Health.' : '.'))
  if (menace && bots) {
    const stats = bots.attack + '/' + bots.health
    if (fragileAllies.includes(menace)) {
      const count = Math.min(bots.count, 7 - board.length + 1 + fragileAllies.length)
      notes.push('If that damage kills ' + menace.label + ', up to ' + count + ' ' + stats + ' Microbots enter after the hit.')
    }
    notes.push(menace.label + ' dying first leaves its ' + stats + ' Microbots '
      + (fragile ? 'vulnerable to Ghoul’s Deathrattle.' : 'able to survive one hit from Ghoul’s Deathrattle at full Health.'))
  }
  return { headline, notes }
}
