import { repeatsDeathrattles, type Card } from './cards.ts'
import { firstSummon } from './combat.ts'
import { summonedToken } from './tokens.ts'

type Slot = {
  base: string
  label: string
  slot: number
  golden: boolean
  card?: Card
  tags: readonly string[]
  tribes: readonly string[]
  attack?: number
  health?: number
}

export const goldrinn = 'Goldrinn, the Great Wolf'
const beast = (v: Slot) => v.tribes.includes('Beast') || v.tribes.includes('All')
const token = (v: Slot) => v.card && summonedToken(v.card, v.attack ?? 0)
const wolves = (v: Slot) => v.base === 'Kindly Grandmother'
const bonus = (n: number) => '+' + n + '/+' + n

// Only cards on this side can be partners. An offered Beast can benefit
// when played, but its presence in a shop or hand does not trigger a buff.
export function beastLinks(all: Slot[], offer?: Slot, focus?: Slot, combat = false) {
  const lines: string[] = []
  const bears = all.filter(u => u.base === 'Mama Bear')
  const khadgar = all.find(u => u.base === 'Khadgar')
  const barons = all.filter(u => u.base === 'Baron Rivendare')
  const baron = barons.find(u => u.golden) ?? barons[0]
  const wolf = all.find(u => u.base === goldrinn && (!focus || focus.base !== goldrinn || focus === u))
  const beastAllies = all.filter(u => u !== wolf && beast(u))
  if (wolf && beastAllies.length && (!focus || focus === wolf || focus === baron || beastAllies.includes(focus))) {
    const label = wolf.golden ? 'Golden Goldrinn' : 'Goldrinn'
    const target = focus && beastAllies.includes(focus) ? focus : undefined
    // The original Tier 5 buff applies to surviving Beasts. Later prints
    // cover different periods and have different numbers.
    if (wolf.card?.tier === 5 && baron) {
      const n = (wolf.golden ? 8 : 4) * (baron.golden ? 3 : 2)
      lines.push(target ? target.label + ' gains ' + bonus(n) + ' if it and ' + baron.label + ' survive ' + label
        : 'if ' + baron.label + ' survives ' + label + ', the repeated Deathrattle gives surviving Beasts ' + bonus(n))
    } else lines.push(label + ' buffs ' + (target?.label ?? 'the other Beasts') + ' on death')
  }
  if (!bears.length && !khadgar) return lines
  const bearBonus = bears.reduce((n, v) => n + (v.golden ? 2 : 1) * (v.card?.tier === 6 ? 5 : 6), 0)
  const bearText = bears.length === 1 ? bears[0].label + ' gives ' : bears.length + ' Mama Bears give '
  if (offer && beast(offer) && !bears.includes(offer) && bears.length)
    lines.unshift(bearText + offer.label + ' ' + bonus(bearBonus) + ' when you play it')
  for (const source of all) {
    if (focus && focus !== source && focus !== khadgar && !bears.includes(focus)) continue
    const body = token(source)
    if (!body || !body.tribe.split('/').includes('Beast')) continue
    const noun = wolves(source) ? 'Wolf' : 'Beast'
    if (bears.length && (!focus || focus === source || bears.includes(focus)))
      lines.push(bearText + 'each ' + noun + ' from ' + source.label + ' ' + bonus(bearBonus) + ' while alive')
    if (khadgar && (!focus || focus === source || focus === khadgar)) {
      const count = khadgar.golden ? 'triples' : 'doubles'
      const detail = khadgar.label + ' ' + count + ' ' + source.label + '’s summons'
      // Combat has its own first-death preview including the token stats.
      const drop = !offer && !combat && firstSummon(source, all.filter(v => v !== source))
      lines.push(detail + (drop && drop.count > drop.room
        ? ', but only ' + drop.room + ' of ' + drop.count + (drop.room === 1 ? ' fits' : ' fit') + ' if ' + source.label + ' dies first'
        : ' if space allows'))
    }
  }
  return lines
}

// In the final duel a surplus summon multiplier may be worth trading
// for a scaling Deathrattle. Compare slots after the merge, replay and
// one Discover minion. More deaths before the summons change this trade.
export function surplusKhadgar(board: Slot[]) {
  if (board.length < 6 || board.length > 7 || board.some(u => !u.card || u.card.partial
    || u.attack == null || !u.health || u.tags.includes('reborn') || u.card.tags.includes('reborn')
    || u.tags.includes('deathrattle') && !u.card.tags.includes('deathrattle'))) return
  const multipliers = board.filter(u => u.base === 'Khadgar')
  const old = multipliers[0]
  if (multipliers.length !== 1 || !old.card || old.tags.length || old.attack! > old.card.attack || old.health! > old.card.health) return
  const copies = board.filter(v => v.base === goldrinn && !v.golden).length
  const baron = board.find(v => v.base === 'Baron Rivendare')
  if (!copies || !baron || !board.some(u => u.base === 'Mama Bear') || board.filter(beast).length - copies < 3) return
  const sources = board.filter(v => v.card?.tags.includes('summon'))
  const source = sources[0]
  if (sources.length !== 1 || !token(source)?.tribe.split('/').includes('Beast')) return
  const others = board.filter(v => v !== old && v !== source)
  if (others.some(u => u.base === 'Titus Rivendare' || u !== baron && repeatsDeathrattles(u.base))) return
  const drop = firstSummon(source, others)
  const afterReplay = board.length - copies
  const afterDiscover = afterReplay + 1
  const room = 8 - afterDiscover
  if (!drop || drop.count < room) return
  const name = wolves(source) ? 'Grandmother' : source.label
  const bodies = wolves(source) ? room === 1 ? 'a Wolf' : 'Wolves' : 'summons'
  return {
    old,
    baron,
    reason: 'If you refill to ' + afterDiscover + ', Baron alone fills ' + room + (room === 1 ? ' slot' : ' slots')
      + ' with ' + bodies + ' when ' + name + ' dies first.',
    trade: 'After the sale and replay you have ' + afterReplay + ' minions. Playing a Discover minion brings that to '
      + afterDiscover + '. Khadgar could still add bodies if other minions die before ' + name + '.',
  }
}
