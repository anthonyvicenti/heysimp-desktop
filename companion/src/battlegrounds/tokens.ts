import type { Card } from './cards.ts'

export type Token = {
  count: number
  attack: number
  health: number
  tribe: string
  taunt?: boolean
  shield?: boolean
}

/** One friendly Deathrattle trigger, before space limits and friendly buffs.
 * Only include plain, predictable summons. The printed upgrades in effects.ts
 * increase either the token stats or the number summoned, never both here.
 */
export function summonedToken(card: Card, attack: number): Token | undefined {
  if (card.partial || card.kind !== 'minion' || !card.tags.includes('deathrattle')
    || !card.tags.includes('summon')) return
  const n = card.golden ? 2 : 1
  switch (card.name) {
    case 'Voidlord': return { count: 3, attack: n, health: 3 * n, tribe: 'Demon', taunt: true }
    case 'Imprisoner': return { count: 1, attack: n, health: n, tribe: 'Demon' }
    case 'Ring Matron': return { count: 2, attack: 3 * n, health: 2 * n, tribe: 'Demon' }
    case 'Harvest Golem': return { count: 1, attack: 2 * n, health: n, tribe: 'Mech' }
    case 'Replicating Menace': return { count: 3, attack: n, health: n, tribe: 'Mech' }
    case 'Cord Puller': return { count: 1, attack: n, health: n, tribe: 'Mech' }
    case 'Annoy-o-Troupe': return { count: 3, attack: n, health: 2 * n, tribe: 'Mech', taunt: true, shield: true }
    case 'Mechorse': return { count: 1, attack: n, health: n, tribe: 'Mech/Beast' }
    case 'Mechano-Egg':
      // The launch Tier 5 print summons a Mech. The Tier 4 Robosaur also counts as a Beast.
      return { count: 1, attack: 8 * n, health: 8 * n, tribe: card.tier === 5 ? 'Mech' : 'Mech/Beast' }
    case 'Mecharoo':
      // The Golden Jo-E Bot retains only the Mech type in both snapshots.
      return { count: 1, attack: n, health: n, tribe: card.golden ? 'Mech' : card.tribe }
    case 'Sewer Rat': return { count: 1, attack: 2 * n, health: 3 * n, tribe: 'Beast', taunt: true }
    case 'Infested Wolf': return { count: 2, attack: n, health: n, tribe: 'Beast' }
    case 'Kindly Grandmother': return { count: 1, attack: 3 * n, health: 2 * n, tribe: 'Beast' }
    case 'Savannah Highmane': return { count: 2, attack: 2 * n, health: 2 * n, tribe: 'Beast' }
    case 'Sated Threshadon': return { count: 3, attack: n, health: n, tribe: 'Murloc' }
    case 'Rat Pack':
      if (!Number.isSafeInteger(attack) || attack <= 0) return
      return { count: attack, attack: n, health: n, tribe: 'Beast' }

    case 'Void Earl': return { count: 2 * n, attack: 1, health: 3, tribe: 'Demon', taunt: true }
    case 'Icky Imp': return { count: 2 * n, attack: 1, health: 1, tribe: 'Demon' }
    case 'Piggyback Imp': return { count: n, attack: 4, health: 1, tribe: 'Demon' }
    case 'Manasaber': return { count: 2 * n, attack: 0, health: 1, tribe: 'Beast', taunt: true }
    case 'Harmless Bonehead': return { count: 2 * n, attack: 1, health: 1, tribe: 'Undead' }
    case 'Cadaver Caretaker': return { count: 3 * n, attack: 1, health: 1, tribe: 'Undead' }
    case 'Timewarped Amalgadon': return { count: 2 * n, attack: 1, health: 1, tribe: '' }

    // No Golden print in the pinned catalog.
    case 'Foul Egg': return card.golden ? undefined : { count: 1, attack: 3, health: 3, tribe: 'Undead/Beast' }
    case 'Infected Peasant': return card.golden ? undefined : { count: 1, attack: 2, health: 2, tribe: 'Undead' }
  }
}
