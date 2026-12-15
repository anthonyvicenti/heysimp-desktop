import type { Facts, Rows } from '../contracts/modules.ts'
import { cardSet, lookupCard, lookupChoice, lookupShop, repeatsBattlecries, repeatsDeathrattles, type CardSet } from './cards.ts'
import { firstSummon, modelsDeath, project, singleTrade, type Strength } from './combat.ts'
import { battlecryCount, heldDiscount, spellPlan } from './tavern-actions.ts'
import { beastLinks, goldrinn, surplusKhadgar } from './beasts.ts'
import { positioning } from './positioning.ts'

type Observation = { facts: Facts; rows?: Rows }
type Row = readonly (string | null)[]
type OfferZone = 'choices' | 'shop' | 'hand'

// Keep positions even when only the numbers were legible. Printed stats are
// useful for evaluating an offer but must never replace a missing combat read.
function parse(value: string | null, index: number, version: CardSet, zone?: OfferZone) {
  const label = value?.trim() ?? ''
  const owned = zone === 'hand'
  // A Triple Reward is already owned. Its printed tier can differ from the
  // player's current tier. Never infer a missing tier or put it in the shop.
  const reward = owned ? /^Triple Reward(?: \[tier ([1-7])\])?$/i.exec(label) : null
  const coin = owned && /^Gold Coin$/i.test(label)
  const tags = /\[([^\]]*)\]$/.exec(label)?.[1].toLowerCase().split(',').map(s => s.trim()) ?? []
  const text = label.replace(/\s*\[[^\]]*\]$/, '')
  const stats = /(?:^|\s)(\d{1,6}|\?)\s*\/\s*(\d{1,6}|\?)$/.exec(text)
  const name = text.slice(0, stats?.index).trim()
  const attack = stats && stats[1] !== '?' ? Number(stats[1]) : undefined
  const health = stats && stats[2] !== '?' ? Number(stats[2]) : undefined
  const card = !name || name === '?' ? undefined
    : zone === 'choices' && version === 'standard' ? lookupChoice(name, attack, health)
    : zone === 'shop' && version === 'standard' ? lookupShop(name, tags, attack, health)
    : lookupCard(name, version)
  const golden = card?.golden ?? /^golden /i.test(name)
  const base = reward ? 'Triple Reward' : coin ? 'Gold Coin' : card?.name ?? ''
  return {
    slot: index + 1, base, golden, card, owned, choice: zone === 'choices',
    label: base ? (golden ? 'Golden ' : '') + base : 'slot ' + (index + 1),
    reward: reward ? 'Discover a ' + (reward[1] ? 'Tier ' + reward[1] + ' ' : '') + 'minion' : undefined,
    // Visible minion flags select a print in cardSet. They aren't
    // buffs. Preserve spell badges untouched for strict price validation.
    attack, health, tags: owned ? tags.filter(t => !t.endsWith(' gold')) : card?.kind === 'spell' ? tags
      : tags.filter(t => !/^tier [1-7]$/.test(t)),
    tribes: card?.tribe.split('/').filter(Boolean) ?? [],
  }
}
type Unit = ReturnType<typeof parse>
export function slotCard(value: string | null, classic: boolean, choice = false) {
  return parse(value, 0, classic ? 'classic' : 'standard', choice ? 'choices' : undefined).card
}
const units = (row: Row = [], version: CardSet, zone?: OfferZone) => row.map((v, i) => parse(v, i, version, zone))
const has = (u: Unit, key: string) => u.tags.includes(key) || u.card?.tags.includes(key)
const is = (u: Unit, tribe: string) => u.tribes.includes(tribe) || u.tribes.includes('All')
const statLine = (u: Unit) => u.attack == null && u.health == null ? '' : (u.attack ?? '?') + '/' + (u.health ?? '?')
const readable = (u: Unit) => u.attack !== undefined && !!u.health
const copies = (row: Unit[]) => row.reduce((sum, u) => sum + (u.golden ? 2 : 1), 0)

const omittedDeath = (u: Unit) => has(u, 'deathrattle') && (!u.card || !modelsDeath(u.card))

export function combatStrength(rows: Rows, phase: 'combat' | 'recruit' = 'combat'): Strength | undefined {
  const version = cardSet(rows)
  const ours = units(rows.warband, version)
  const theirs = units(rows.opponent, version)
  if ([...ours, ...theirs].some(u => u.tags.includes('taking damage'))) return
  const result = project(ours, theirs)
  // A tentative lead can still be useful in combat. Don't spend the next
  // turn's gold on that lead when it ignores an opposing Deathrattle.
  if (phase === 'recruit' && (result === 'strong' && theirs.some(omittedDeath)
    || result === 'weak' && ours.some(omittedDeath))) return
  return result
}

function deathPreview(u: Unit, others: Unit[]) {
  const drop = firstSummon(u, others)
  if (!drop) return
  const { count, room, attack, health, taunt } = drop
  const bodies = taunt ? 'Taunts' : 'summons'
  const stats = attack + '/' + health
  const start = 'if ' + u.label + ' dies first, '
  if (room < count)
    return start + 'only ' + room + ' of its ' + count + ' ' + bodies + (room === 1 ? ' fits' : ' fit')
      + ' in the seven slots at ' + stats + (room > 1 ? ' each' : '')
  return start + 'it summons ' + (count === 1 ? 'one ' + stats + (taunt ? ' Taunt' : ' minion')
    : count + ' ' + stats + (taunt ? ' Taunts' : ' minions'))
}

// Evaluate each engine against friendly cards only. "offer" distinguishes a
// Battlecry we can still play from a spent one already sitting on the board.
function links(board: Unit[], offer?: Unit, combat = false, focus = offer) {
  const all = offer ? [...board, offer] : board
  const pairs = beastLinks(all, offer, focus, combat)
  const drops: string[] = []
  // Each Drake grants Attack in one event. A Golden Drake doubles the
  // amount, while two ordinary Drakes trigger each Smuggler twice.
  const drakes = all.filter(u => u.base === 'Nether Drake')
  const smugglers = all.filter(u => u.base === 'Whelp Smuggler')
  if (drakes.length && smugglers.length && (!focus || smugglers.includes(focus) || is(focus, 'Dragon'))) {
    if (drakes.every(u => u.card?.tier === 2)) {
      const bonus = '+' + copies(drakes) + '/+' + drakes.length * copies(smugglers)
      pairs.push('at turn end, ' + drakes.length + (drakes.length === 1 ? ' Nether Drake' : ' Nether Drakes')
        + ' and ' + smugglers.length + (smugglers.length === 1 ? ' Smuggler give' : ' Smugglers give')
        + ' each Dragon ' + bonus)
    } else pairs.push('each Nether Drake buff triggers Whelp Smuggler for extra Dragon Health at turn end')
  }
  if (combat) {
    const spawns = all.filter(u => u.base === "Spawn of N'Zoth")
    const cleave = all.find(u => has(u, 'cleave'))
    if (cleave && spawns.length && (!focus || focus === cleave || spawns.includes(focus))) {
      const amount = copies(spawns)
      pairs.push((spawns.length === 1 ? spawns[0].label : spawns.length + " Spawns of N’Zoth") + ' can give '
        + cleave.label + ' +' + amount + '/+' + amount + ' if ' + (spawns.length === 1 ? 'it dies' : 'they die')
        + ' before it cleaves')
    }
    const tusk = all.find(u => u.base === 'Tough Tusk')
    const caller = all.find(u => u.base === 'Thorncaller')
    if (tusk && caller && (!focus || focus === tusk || focus === caller))
      pairs.push(caller.label + ' supplies Blood Gems for Tough Tusk’s shield in Recruit')
  }
  // The displayed stats already include these auras. Describe their source
  // without adding the bonuses a second time in the trade projection.
  const auras = all.filter(u => u.base === "Mal'Ganis" || u.base === 'Siegebreaker')
  const demon = all.find(u => is(u, 'Demon') && !auras.includes(u))
  const stacked = auras.length > 1 && demon && !focus
  if (stacked) {
    const health = auras.reduce((n,u) => n + (u.base === "Mal'Ganis" ? u.golden ? 4 : 2 : 0), 0)
    const attack = auras.reduce((n,u) => n + (u.base === 'Siegebreaker' ? u.golden ? 2 : 1 : 0), health)
    pairs.push(auras.length + ' auras buff Demons, giving ' + demon.label + ' +' + attack + '/+' + health)
  }
  for (const engine of all) {
    const other = all.filter(u => u !== engine && (!focus || focus === engine || focus === u))
    const name = engine.base
    if (!offer && (combat || name === 'Voidlord') && (!focus || focus === engine)) {
      const preview = deathPreview(engine, other)
      if (preview) {
        if (name === 'Voidlord') pairs.push(preview)
        else drops.push(preview)
      }
    }
    if (!other.length) continue
    const deaths = other.find(u => has(u, 'deathrattle'))
    const summons = other.find(u => has(u, 'summon') && has(u, 'deathrattle'))
    if (has(engine, 'avenge')) {
      const fodder = summons ?? other.find(u => has(u, 'reborn'))
      if (fodder) pairs.push(fodder.label + ' can supply extra deaths for ' + engine.label + '’s Avenge')
    }
    if (summons && /^(Deadstomper|Captain Bonerender|Octosari, Wrap God)$/.test(name))
      pairs.push(summons.label + '’s summons can trigger ' + engine.label)
    if (name === 'Jelly Belly' && other.some(u => has(u, 'reborn')))
      pairs.push('friendly Reborn triggers grow Jelly Belly')
    if ((name === 'Titus Rivendare' || repeatsDeathrattles(name)) && deaths
      && !(name === 'Baron Rivendare' && deaths.base === goldrinn && deaths.card?.tier === 5 && all.some(v => v !== deaths && is(v, 'Beast'))))
      pairs.push(name + ' repeats ' + deaths.label + '’s Deathrattle')
    if (name === 'Monstrous Macaw' && deaths && all.find(u => u !== engine && has(u, 'deathrattle')) === deaths)
      pairs.push('Macaw can trigger ' + deaths.label + ' on attack')
    if (name === 'Soul Juggler' && other.some(u => is(u, 'Demon')))
      pairs.push('Soul Juggler fires when friendly Demons die')
    if (!stacked && auras.includes(engine) && other.some(u => is(u, 'Demon')))
      pairs.push(engine.label + ' buffs the other Demons while alive')
    if (name === 'Junkbot' && other.some(u => is(u, 'Mech')))
      pairs.push('Junkbot grows as friendly Mechs die')
    if (/^(Cobalt Guardian|Deflect-o-Bot)$/.test(name)) {
      const source = other.find(u => /^(Harvest Golem|Mechano-Egg|Replicating Menace|Security Rover|Cord Puller|Auto Assembler)$/.test(u.base)
        || u.card?.targets.includes('Mech') && has(u, 'summon') && has(u, 'deathrattle'))
      if (source) pairs.push(source.label + ' can restore ' + name + '’s shield')
      else if (other.some(u => u.base === "Sneed's Old Shredder"))
        pairs.push('Sneed’s could restore ' + name + '’s shield if it summons a Mech')
    }
    if (name === "Kangor's Apprentice" && other.some(u => is(u, 'Mech')))
      pairs.push('Kangor’s Apprentice can bring back fallen Mechs')
    if ((name === 'Hammer Hero' || name === 'Bolvar, Fireblood')
      && other.some(u => combat ? u.tags.includes('divine shield') : has(u, 'divine shield')))
      pairs.push((name === 'Hammer Hero' ? 'Hammer Hero buffs the team' : 'Bolvar gains Attack') + ' when a friendly shield breaks')
    if (name === 'Holy Mackerel') {
      const shield = other.find(u => u.tags.includes('divine shield'))
      if (shield) pairs.push(shield.label + ' losing its shield gives ' + engine.label + ' Divine Shield')
      if (!offer && other.some(u => u.base === name) && all.some(u => u.tags.includes('divine shield')))
        pairs.push('once shielded, the two Mackerels can restore each other’s shields')
    }
    if (name === 'Bloodsnout Warlord' && other.some(u => has(u, 'rally')))
      pairs.push('friendly Rally attacks trigger Bloodsnout Warlord’s Gems')
    if (name === 'Whelp Smuggler') {
      const guardian = other.find(u => u.base === 'Glim Guardian')
      if (guardian) pairs.push(engine.label + ' adds ' + (engine.golden ? 2 : 1) + ' Health when ' + guardian.label + ' gains Attack')
    }
    if (name === 'Evolving Chromawing' && other.some(u => is(u, 'Dragon'))) {
      const n = all.filter(u => is(u, 'Dragon')).length
      pairs.push('with ' + n + ' Dragons, a Tavern upgrade gives ' + engine.label + ' +' + n * (engine.golden ? 2 : 1) + ' Attack')
    }
    if ((name === 'Scavenging Hyena' || name === 'Hungry Snapjaw') && other.some(u => is(u, 'Beast')))
      pairs.push(name + ' grows as friendly Beasts die')
    if (name === 'Festeroot Hulk' && other.some(u => has(u, 'windfury')))
      pairs.push('Windfury gives Festeroot Hulk extra attack triggers')
    const combatBuff = has(engine, 'deathrattle') || has(engine, 'rally') || has(engine, 'avenge')
    if (name !== goldrinn && !name.startsWith('Kalecgos,') && has(engine, 'buff') && !has(engine, 'summon')
      && (combatBuff || !combat && (!has(engine, 'battlecry') || engine === offer))) {
      const target = engine.card?.targets.find(t => other.some(u => is(u, t)))
      if (name === 'Metaltooth Leaper' && target === 'Mech') {
        const n = other.filter(u => is(u, 'Mech')).length
        pairs.push('gives +' + (engine.golden ? 4 : 2) + ' Attack to ' + n + ' friendly Mech' + (n > 1 ? 's' : ''))
      } else if (target) pairs.push(engine.label + ' can buff friendly ' + target + 's')
    }
    if (name === 'Wrath Weaver' && other.some(u => u.base === "Mal'Ganis"))
      pairs.push('in Recruit, Mal’Ganis shields the hero from Wrath Weaver’s damage')
    if (combat) {
      if (name === 'Wrath Weaver' && other.some(u => u.base === 'Voidlord'))
        pairs.push('Voidlord summons Demons without playing them, so Wrath Weaver won’t grow')
      if (name === 'Metaltooth Leaper' && other.some(u => is(u, 'Mech')))
        pairs.push('Metaltooth Leaper buffs Mechs when played in Recruit and won’t buff new summons on its own')
      if (name === 'Micro Machine') {
        const guards = other.filter(u => has(u, 'taunt'))
        if (guards.length) pairs.push(guards.length + ' Taunt' + (guards.length === 1 ? ' protects ' : 's protect ')
          + (statLine(engine) ? statLine(engine) + ' ' : '') + 'Micro Machine, which grows only at turn start')
      }
      continue
    }
    if (name === 'Wrath Weaver') {
      const guard = other.find(u => u.base === 'Soul Rewinder' || u.base === 'Archimonde')
      if (guard) pairs.push(guard.label + ' undoes Wrath Weaver’s self-damage')
    }
    if (name === 'Wrath Weaver' && offer && engine !== offer && is(offer, 'Demon'))
      pairs.push('playing this Demon grows Wrath Weaver')
    if (offer && offer !== engine && has(offer, 'battlecry')) {
      if (repeatsBattlecries(name)) pairs.push((name === 'Brann Bronzebeard' ? 'Brann' : name) + ' repeats its Battlecry')
      if (name.startsWith('Kalecgos,')) pairs.push('its Battlecry lets Kalecgos buff your Dragons')
      if (name === 'Crowd Favorite') pairs.push('playing this Battlecry gives ' + engine.label
        + (engine.golden ? ' +2/+2' : ' +1/+1'))
    }
    if (offer?.card?.kind === 'spell' && /^(Sha of Fear|Timecap'n Hooktail|Wizened Captain|Living Azerite)$/.test(name))
      pairs.push('casting the Tavern spell triggers ' + name)
    if (name === 'Drakkari Enchanter') {
      const target = other.find(u => has(u, 'end of turn'))
      if (target) pairs.push('Drakkari repeats ' + target.label + '’s end-of-turn effect')
    }
    if (name === 'Young Murk-Eye' && other.some(u => has(u, 'battlecry')))
      pairs.push('Murk-Eye can repeat adjacent Battlecries at turn end')
  }
  return [...new Set([...pairs, ...drops])]
}

// Keep potential attacks separate from friendly interactions. The target can
// change before Zapp swings, so require a unique visible minimum and qualify it.
function matchup(ours: Unit[], theirs: Unit[], brief = false) {
  return [ours, theirs].flatMap((side, index) => {
    const zapp = side.find(u => u.base === 'Zapp Slywick')
    const rivals = index ? ours : theirs
    const owner = index ? 'Their ' : 'Your '
    const dragon = side.find(u => u.base === 'Atramedes')
    if (dragon && !zapp && dragon.attack && rivals.length) {
      const guards = rivals.filter(u => has(u, 'taunt'))
      const targets = guards.length ? guards : rivals
      const splash = (u: Unit) => rivals.slice(Math.max(0, u.slot - 2), u.slot + 1)
      if (targets.length === 1 && rivals.every(u => u.card)) {
        const target = targets[0]
        const group = splash(target)
        const spawns = group.filter(u => u.base === "Spawn of N'Zoth" && u.health && u.health <= 3
          && !u.tags.includes('divine shield'))
        if (spawns.length === 2)
          return [owner + dragon.label + ' can kill both Spawns before trading into Taunt.']
        if (group.length > 1)
          return [owner + dragon.label + ' can hit ' + target.label + ' and ' + (group.length - 1)
            + (group.length === 2 ? ' neighbor' : ' neighbors') + ' before trading.']
      }
      if (targets.some(u => splash(u).filter(v => v.tags.includes('divine shield')).length >= 2))
        return [owner + dragon.label + ' can break two shields before trading.']
    }
    if (!zapp || !rivals.length || rivals.some(u => u.attack == null)) return []
    const lowest = Math.min(...rivals.map(u => u.attack!))
    const targets = rivals.filter(u => u.attack === lowest)
    if (targets.length !== 1) return []
    const target = targets[0]
    const bypass = !has(target, 'taunt') && rivals.some(u => has(u, 'taunt')) ? 'bypass Taunt and ' : ''
    if (brief) return [owner + 'Zapp can ' + bypass + 'hit ' + target.label + ' at ' + lowest + ' Attack.']
    return [owner + zapp.label + ' can ' + bypass + 'hit ' + target.label
      + ' if it stays lowest at ' + lowest + ' Attack.'
      + (target.base === 'Kaboom Bot' ? ' Killing it risks ' + (target.golden ? 'two random 4-damage hits.' : 'a random 4-damage hit.')
        : has(target, 'deathrattle') ? ' Killing it triggers its Deathrattle.' : '')]
  })
}

const coin = (u: Unit) => u.base === 'Gold Coin' || u.base === 'Tavern Coin' || u.base === 'Hasty Excavation'

function heroDamage(u: Unit, board: Unit[], triple = false) {
  if ([...board, u].some(v => v.base === "Mal'Ganis" || v.base === 'Soul Rewinder' || v.base === 'Archimonde')) return 0
  if (u.card?.kind === 'spell')
    return board.reduce((n, v) => n + (v.base === 'Dream Inquisitor' ? v.golden ? 2 : 1 : 0), 0)
  if (!is(u, 'Demon')) return 0
  // Merged copies leave play before the Golden minion can be played.
  // The classic Golden Weaver is typeless and takes just one hit. Its
  // newer Demon print repeats both parts of the trigger.
  const weavers = board.filter(v => v.base === 'Wrath Weaver' && (!triple || v.golden || v.base !== u.base))
    .reduce((n, v) => n + (v.golden && is(v, 'Demon') ? 2 : 1), 0)
  if (!has(u, 'battlecry')) return weavers
  const repeat = triple || u.golden ? 2 : 1
  const hit = u.base === 'Vulgar Homunculus' ? 2 : u.base === 'Keyboard Igniter' ? 2 * repeat
    : u.base === 'Backstage Security' ? repeat : 0
  return weavers + hit * battlecryCount(board).repeats
}

function damageWarning(damage: number, facts: Facts) {
  if (!damage) return
  const hp = number(facts.hp)
  if (hp == null) return 'Playing it deals ' + damage + ' to your hero. Check your HP first.'
  if (hp + (number(facts.armor) ?? 0) <= damage)
    return 'Playing it deals ' + damage + ' to your hero and could be lethal at ' + hp + ' HP.'
}

function effect(u: Unit) {
  if (u.reward) return u.reward + ' for 0 gold. Casting the reward needs no open board slot.'
  if (u.base === 'Gold Coin') return 'Cast for 0 gold to gain 1 gold. It stays in hand until used.'
  if (u.owned && u.base === 'Hasty Excavation') return 'Cast for 0 gold to gain 1 gold. The Health purchase cost is already paid.'
  if (u.owned && u.base === 'Leeching Felhound') return 'Already in hand. Playing it costs no further Health.'
  const text = u.card?.effect ?? 'Card identity unreadable.'
  return u.owned && u.card?.kind === 'spell' ? 'Already in hand. Cast for 0 gold. ' + text : text
}

function attachment(u: Unit, board: Unit[], triple = false) {
  if (!u.card?.tags.includes('magnetic')) return
  const tribes = u.card.targets.length ? u.card.targets : ['Mech']
  // If this completes a triple, the plain copies leave the board first.
  const targets = board.filter(v => (!triple || v.golden || v.base !== u.base)
    && tribes.some(t => is(v, t)) && !(v.golden && u.base.endsWith('Probius')))
  if (!targets.length) return
  if (u.base === 'Replicating Menace') {
    // The shield engine has to survive the Deathrattle to see the summons.
    const engine = targets.find(v => v.base === 'Cobalt Guardian' || v.base === 'Deflect-o-Bot')
    const others = targets.filter(v => v !== engine)
    const target = others.find(v => has(v, 'taunt')) ?? others[0]
    if (engine && target) return { target, reason: 'Its Microbots can restore ' + engine.label + '’s shield' }
  }
  return { target: targets[0] }
}

function fit(u: Unit, board: Unit[], hand: Unit[], price?: number, quantity = 1) {
  const card = u.card
  const attack = readable(u) ? u.attack! : card?.attack ?? 0
  const health = readable(u) ? u.health! : card?.health ?? 0
  // Only a single explicit price on a gold spell can replace its catalogue
  // price. Minion badges and Health costs have different meanings.
  const shown = card?.kind === 'spell' && card.currency === 'gold' && u.tags.length === 1
    ? /^(0|[1-9]\d?) gold$/.exec(u.tags[0]) : null
  const cost = u.owned || u.choice ? 0 : card?.kind === 'spell' ? shown ? Number(shown[1]) : card.cost
    : price == null || price === 3 ? card?.cost ?? 3 : price
  const copies = !u.owned && !u.golden && card?.kind === 'minion'
    ? [...board, ...hand].filter(v => !v.golden && v.base === u.base).length : 0
  const pip = u.base === 'First Mate Pip'
  const triple = copies + quantity === (pip ? 2 : 3)
  const magnet = attachment(u, board, triple)
  const damage = heroDamage(u, board, triple)
  const space = triple && board.some(v => !v.golden && v.base === u.base)
    || !!magnet || card?.kind === 'spell' || board.length < 7
  const held = hand.filter(v => v.card?.kind === 'minion')
  const murlocs = held.filter(v => is(v, 'Murloc'))
  let handLink = u.base === 'Diremuck Forager' && murlocs.length
    ? 'can summon a Murloc from your hand' + (murlocs.length === 1 ? ' (' + murlocs[0].label + ')' : '')
    : u.base === 'Scourfin' && held.length
      ? 'can buff a minion in your hand' + (held.length === 1 ? ' (' + held[0].label + ')' : '')
      : undefined
  // A second line of play can require putting a held minion down first.
  // Only award it when the necessary slots could exist. Avoid treating
  // an effect in hand as an active one, or replaying an on-board Battlecry.
  const required = card?.kind === 'spell' ? 1 : 2
  if (u.base.startsWith('Kalecgos,') && board.length + 2 <= 7) {
    const trigger = held.find(v => has(v, 'battlecry') && !heroDamage(v, board))
    if (trigger) handLink = 'play Kalecgos before the held ' + trigger.label + ' to trigger the Dragon buff'
  }
  if (!handLink && !u.owned && card && board.length + required <= 7) {
    for (const partner of held) {
      if (partner.base === u.base || heroDamage(partner, board) || heroDamage(u, [...board, partner], triple) > damage) continue
      const link = links([partner], u)[0]
      if (link) {
        handLink = 'with ' + (required === 1 ? 'one slot' : 'two slots') + ' open, play ' + partner.label + ' first. Then ' + link
        break
      }
    }
  }
  const combo = links(board, u)[0] || handLink
  const tribe = u.tribes.find(t => t !== 'All' && board.some(v => is(v, t)))
  const count = tribe ? board.filter(v => is(v, tribe)).length : 0
  const summonsToken = u.base === 'Alleycat' || u.base === 'Murloc Tidehunter'
  const token = board.length <= 5 && summonsToken
  const blockedToken = board.length === 6 && summonsToken && !triple
  // Unlike Alleycat, Sellemental leaves a replacement in hand only on
  // sale. No second slot is needed and its resale isn't spendable now.
  const sale = u.base === 'Sellemental' && !u.golden && !u.owned && !u.choice
    && !copies && space && hand.length < 10
    ? 'with an open slot, play ' + (readable(u) ? 'the ' + statLine(u) : 'it') + ' for this fight. '
      + 'Sell later for 1 gold if that funds a buy. Leave hand space for the replacement Elemental'
    : undefined
  // Prefer a concrete interaction over an incidental shared type. The score
  // orders visible offers only and is never presented as a win probability.
  const stats = attack + health
  const score = (triple ? 100 : copies * 6) + (magnet ? 14 : 0) + (combo ? 17 : 0)
    + Math.min(6, count * 2) + Math.min(15, stats / 2) + (space ? 0 : -4)
    + (token ? 7 : sale ? 2 : 0) - damage
    + (has(u, 'divine shield') ? 3 : 0) + (has(u, 'deathrattle') && has(u, 'summon') ? 2 : 0)
    + (has(u, 'battlecry') && /permanently .*shop minions/i.test(card?.effect ?? '') ? 3 : 0)
  const fallback = card && !card.partial ? effect(u).replace(/[.]$/, '') : stats
    ? (readable(u) ? '' : 'printed ') + attack + '/' + health + ' for immediate stats' : 'effect unreadable'
  const why = triple ? pip ? 'two copies make it Golden' : 'completes a triple'
    : blockedToken ? 'only one slot is open, so its token won’t fit'
    : magnet ? 'magnetizes onto ' + magnet.target.label + ' without a free slot' + (magnet.reason ? '. ' + magnet.reason : '')
      : combo || sale || (token ? 'two bodies now, with a token you can sell for 1 gold later' : copies === 1 ? 'makes a pair'
        : count ? 'joins ' + count + ' other ' + tribe + (count === 1 ? '' : 's') : fallback)
  return { u, score, why, cost: cost * quantity, quantity, space, triple, combo, magnet, damage, token, blockedToken, copies, count, handLink, sale }
}

function offerFit(u: Unit, board: Unit[], hand: Unit[], hidden = false) {
  if (!u.card) return
  const value = fit(u, board, hand)
  if (hidden) return value.triple || value.copies || value.sale ? value.why : value.handLink
  const needs = has(u, 'buff') && !has(u, 'summon') && u.card.targets.length === 1 ? u.card.targets[0] : undefined
  let role: string | undefined
  if (u.owned && is(u, 'Murloc') && board.some(v => v.base === 'Diremuck Forager') && !hand.some(v => is(v, 'Murloc')))
    return 'keep in hand for Diremuck Forager to summon'
  if (value.triple || value.magnet || value.combo || value.token || value.blockedToken || value.copies || value.sale) role = value.why
  else if (u.base === 'Holy Mackerel') role = 'needs another friendly shield to start the effect'
  else if (u.base.startsWith('Kalecgos,')) {
    const dragons = board.filter(v => is(v, 'Dragon'))
    const target = dragons.length === 1 ? dragons[0].label + ' is your only visible Dragon. ' : ''
    role = target + 'Play a Battlecry minion after Kalecgos to get the buff'
  }
  else if (/^(Titus|Baron) Rivendare$|^Monstrous Macaw$/.test(u.base)) role = 'no friendly Deathrattle visible'
  else if (u.base === 'Drakkari Enchanter') role = 'no friendly end-of-turn effect visible'
  else if (u.base === 'Scourfin' || u.base === 'Diremuck Forager')
    role = 'no ' + (u.base === 'Scourfin' ? 'minion' : 'Murloc') + ' visible in hand'
  else if (u.base === 'Scavenging Hyena') role = 'no friendly Beast partner visible'
  else if (u.base === 'Junkbot') role = 'no friendly Mech partner visible'
  else if (needs && !board.some(v => is(v, needs))) role = 'no friendly ' + needs + ' partner visible'
  else if (u.base === 'Felemental') role = 'improves future buys while your current minions keep their stats'
  else if (u.card.kind === 'spell') role = u.owned || u.choice ? 'needs no minion slot' : 'uses ' + value.cost + ' ' + u.card.currency + ' and no minion slot'
  else if (value.count) role = value.why
  else if (has(u, 'divine shield')) role = 'can absorb a hit without needing a partner'
  else if (!u.card.partial) role = 'adds ' + (readable(u) ? statLine(u) : u.card.attack + '/' + u.card.health) + ' with no clear combo'
  return [role, !value.space && 'needs an open slot', value.damage && 'playing it deals ' + value.damage + ' to your hero']
    .filter(Boolean).join(', ')
}

function choices(offers: Unit[], board: Unit[], hand: Unit[], source: 'current' | 'previous' | 'hidden', detailed: boolean, facts: Facts) {
  const ranked = offers.map(u => fit(u, board, hand)).filter(v => v.u.card || readable(v.u))
    .map(v => ({ ...v, warning: damageWarning(v.damage, facts) }))
    .sort((a,b) => Number(!!a.warning) - Number(!!b.warning) || b.score - a.score)
  const best = ranked[0]
  if (!best) return ['I can’t read the choices. Show their names or correct a choice slot.']
  const { u, space, why } = best
  const visible = ranked.length < offers.length ? 'Of the readable choices, take ' : 'Take '
  const title = (v: Unit) => v.slot + (v.card ? ' (' + v.label + ')' : '')
  const unknown = source === 'hidden' || board.length > 0 && !board.some(v => v.card)
  // Discover puts the pick in hand. It can be kept there when every
  // legible option would be unsafe to put on the board.
  const advice = [visible + 'option ' + title(u) + (best.warning ? ' and hold it. ' + best.warning
    : ' — ' + why + (best.damage ? ', but playing it deals ' + best.damage + ' to your hero' : '') + '.'),
    source === 'previous' && 'Based on your last visible warband.',
    unknown && (hand.some(v => v.card?.kind === 'minion') ? 'Based on the visible hand. Your warband is unclear.'
      : 'Your warband is unclear, so build fit is unknown.'),
    !space && 'Your board is full, so make space before playing it.']
  const comparison = [
    ...ranked.slice(1).map(v => 'Option ' + title(v.u) + ' — ' + (v.warning ?? ((!unknown && offerFit(v.u, board, hand) || v.why) + '.'))),
    ...offers.filter(u => !u.card && !readable(u)).map(u => 'Option ' + u.slot + ' is unreadable.'),
  ]
  if (!detailed && [...advice, ...comparison].filter(Boolean).join(' ').length > 300)
    return [...advice, 'Others — ' + offers.filter(v => v !== u).map(v => v.card ? title(v) : v.label + ' unclear').join(', ') + '.']
  return [...advice, ...comparison, ...(detailed ? ranked.map(v => description(v.u)) : [])]
}

function number(value: Facts[string], max = 9999) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max ? value : undefined
}

export function standings(tier: number | undefined, players: Facts[string], lobby: Row = []) {
  const count = number(players, 8)
  if (!tier || !number(tier, 7) || !lobby.length || lobby.length > 7 || players != null && (!count || lobby.length >= count)) return
  // players includes us. Seven rival slots alone establish a full lobby.
  // A null is an unknown tier. Other malformed values invalidate the row.
  if (lobby.some(v => v !== null && (typeof v !== 'string' || !/^[1-7]$/.test(v)))) return
  const visible = lobby.filter(t => t !== null).map(Number)
  if (!visible.length) return
  const opponents = count ? count - 1 : lobby.length === 7 ? 7 : undefined
  const higher = visible.filter(v => v > tier).length
  const complete = opponents === visible.length
  const missing = opponents == null ? undefined : opponents - visible.length
  const sample = visible.length + (complete ? '' : ' visible') + (visible.length === 1 ? ' opponent' : ' opponents')
  const share = complete ? ' (' + Math.round(100 * higher / visible.length) + '%)' : ''
  const comparison = (higher ? 'above' : 'at or below') + ' your Tier ' + tier + '.'
  const summary = opponents === 1 ? 'Your only opponent is ' + comparison
    : visible.length === 1 ? 'I saw one opponent ' + comparison
      : higher + ' of ' + sample + share + (higher === 1 ? ' is' : ' are') + ' above your Tier ' + tier + '.'
  return {
    // Even if every unseen rival is below us, a majority must still lead.
    // Two glimpses or a heads-up fight alone shouldn't cost a full turn.
    behind: (complete ? visible.length > 1 : visible.length >= 3) && higher * 2 > (opponents ?? 7),
    text: summary + (missing ? ' ' + missing + (missing === 1 ? ' tier unknown.' : ' tiers unknown.') : ''),
  }
}

// Only suggest selling a spent, plain Battlecry for a visible upgrade. Keep
// pairs, triples, engine pieces and unknown slots. Ordinary sales return one.
function replaceable(board: Unit[], hand: Unit[], offer: Unit) {
  if (!readable(offer) || offer.card?.kind !== 'minion' || board.some(u => u.base === 'Young Murk-Eye')
    || hand.some(u => !u.card || u.base === offer.base)) return
  return board.find(u => u.card && u.card.tier <= 2 && !u.golden && !u.tags.length && readable(u)
    && u.card.tags.length === 1 && has(u, 'battlecry') && u.base !== offer.base
    && ![...board, ...hand].some(v => v !== u && v.base === u.base)
    && u.attack! < offer.attack! && u.health! < offer.health!)
}

// A missed triple can be decisive heads-up. Require a complete read and
// exactly one ordinary sale, after checking for coins and a free hand slot.
function fundTriple(board: Unit[], hand: Unit[], shop: Unit[], item: ReturnType<typeof fit>, gold: number, detailed: boolean, seconds?: number) {
  const { u, cost } = item
  if (cost !== gold + 1 || item.quantity !== 1 || item.damage || !readable(u)
    || !board.length || board.length > 7 || !board.every(readable) || hand.length >= 10
    || ![...board, ...hand, ...shop].every(v => v.card && !v.card.partial)
    || hand.some(v => v.golden || v.base !== u.base)) return
  const spent = replaceable(board, [], u)
  if (spent && !shop.some(v => v.base === spent.base) && !links(board, undefined, false, spent).length) {
    return ['Sell ' + spent.label + ' in slot ' + spent.slot + ' for 1 gold.',
      'Buy ' + u.label + ' for ' + cost + ' gold to complete the triple. Play the Golden copy before Discover.',
      'That spends all ' + (gold + 1) + ' gold. ' + spent.label + ' already used its Battlecry.']
  }
  if (u.base !== goldrinn || shop.some(v => v.base === 'Khadgar' || v.base === 'Mama Bear')) return
  const sale = surplusKhadgar(board)
  if (!sale) return
  const { old } = sale
  const bears = board.filter(v => v.base === 'Mama Bear').length
  return ['Sell ' + old.label + ' in slot ' + old.slot + ' for 1 gold, buy Goldrinn for ' + cost + ' gold and play the triple far left.',
    'Discover next. ' + (bears === 2 ? 'Keep both Mama Bears.' : 'Keep Mama Bear.'),
    sale.reason, (seconds != null && seconds <= 15 ? seconds + 's showing. If rushed, freeze instead' : 'If time is short, freeze instead')
      + (hand.length && board.length < 7 ? ' and play the held Goldrinn.' : '.'),
    detailed && 'The shop copy completes Golden Goldrinn. ' + gold + ' gold plus 1 pays the full ' + cost + '.',
    detailed && sale.trade, detailed && u.card?.tier === 5 && 'Golden Goldrinn gives surviving Beasts +8/+8 on death, '
      + (sale.baron.golden ? 'three times if Golden Baron survives.' : 'twice if Baron survives.')]
}

// Keep acquisition separate from deployment. A player can cast or magnetize
// with seven occupied slots, and cards in hand have already been paid for.
function handPlan(board: Unit[], hand: Unit[], known: boolean, facts: Facts) {
  const cards = hand.filter(u => u.card && !u.card.partial)
    .map(u => fit(u, board, hand.filter(v => v !== u)))
    .sort((a,b) => b.score - a.score)
  const keep = board.some(u => u.base === 'Diremuck Forager') && hand.filter(u => is(u, 'Murloc')).length === 1
  let note: string | undefined
  for (const item of cards) {
    const { u, magnet, combo, damage, blockedToken, space } = item
    const warning = damageWarning(damage, facts)
    if (warning) {
      note ??= 'Hold ' + u.label + '. ' + warning
    } else if (u.card?.kind === 'spell') {
      if (coin(u)) continue
      // Don't casually recommend a spell that sacrifices a minion, replaces
      // the entire shop or requires an unseen target.
      if (/^(Tavern Dish Banana|Defender's Rites|Alliance Flag|Lantern Light)$/.test(u.base) && board.some(v => v.card))
        return { play: 'Cast ' + u.label + ' from hand for 0 gold. '
          + (damage ? 'This deals ' + damage + ' to your hero. ' : '') + u.card.effect }
      note ??= u.label + ' is in hand. ' + effect(u)
    } else if (keep && is(u, 'Murloc')) {
      note ??= 'Keep ' + u.label + ' in hand for Diremuck Forager to summon.'
    } else if (magnet) {
      return { play: 'Magnetize ' + u.label + ' from hand onto ' + magnet.target.label + ' for 0 gold. '
        + (magnet.reason ?? 'No open slot needed') + '.' }
    } else if (!known) {
      note ??= u.label + ' is in hand. I can’t verify an open board slot.'
    } else if (!space) {
      note ??= 'Keep ' + u.label + ' in hand until a board slot opens.'
    } else if (blockedToken) {
      note ??= 'Hold ' + u.label + ' for two open slots. Only one is open, so its token won’t fit.'
    } else {
      const why = damage ? 'Playing it deals ' + damage + ' damage to your hero.'
        : combo ? sentence(combo) : effect(u)
      return { play: 'Play ' + u.label + ' from hand for 0 gold. ' + why }
    }
  }
  return { note }
}

function recruit(facts: Facts, rows: Rows, board: Unit[], hand: Unit[], shop: Unit[], question?: string): Parts {
  const askedHand = !!question && /\bhand\b/i.test(question) && /\b(play|cast|use|hold)\b/i.test(question)
  const askedLevel = !!question && /\b(level\w*|tiers?|upgrade|lobby)\b/i.test(question)
  const gold = number(facts.gold, 999)
  const seconds = number(facts.secondsLeft, 999)
  if (seconds === 0) return ['The clock showed 0s. Check the next board before acting.']
  // This is a snapshot, not a live stopwatch. With at most six seconds
  // showing, avoid chains that pull minions off the board or open a menu.
  const rushed = seconds != null && seconds <= 6
  const cost = number(facts.levelCost, 99)
  const tier = number(facts.tier, 7) || undefined
  const price = number(facts.buyCost, 99) ?? 3
  const roll = number(facts.refreshCost, 99) ?? 1
  const hp = number(facts.hp)
  const armor = number(facts.armor)
  const low = hp != null && hp + (armor ?? 0) <= 10
  const lobby = standings(tier, facts.players, rows.lobby)
  const strong = facts.strength === 'strong'
  const weak = facts.strength === 'weak'
  const budget = gold == null ? 'Your gold is unclear.' : gold + ' gold available.'
  const upgrade = tier && tier < 6 && cost != null ? 'Tier ' + (tier + 1) + ' costs ' + cost + ' gold'
    + (gold == null ? '.' : gold >= cost ? ', leaving ' + (gold - cost) + '.' : ', ' + (cost - gold) + ' more than you have.') : undefined
  const reward = hand.find(u => u.reward)
  if (reward && !rushed) {
    const menace = hand.find(u => u.base === 'Replicating Menace')
    const link = menace && attachment(menace, board)
    return ['Play Triple Reward from hand first for 0 gold.', reward.reward + ' before spending.',
      budget, upgrade, board.length === 7 && 'The reward fits even with seven minions.',
      menace && link?.reason && 'After Discover, consider ' + menace.label + ' on ' + link.target.label + '. ' + link.reason + '.']
  }
  const coins = hand.filter(coin).sort((a,b) => heroDamage(a, board) - heroDamage(b, board))
  // Re-evaluate once with the held discount applied. Every Pirate played
  // uses a slot so the follow-up buy must fit the new board.
  if (!rushed && !askedHand && rows.warband && tier && tier < 6 && cost && gold != null) {
    const prep = heldDiscount(board, hand, cost)
    if (prep && (prep.price === 0 || !weak && !low && prep.price <= gold + coins.length
      && (strong && lobby?.behind || prep.price + price <= gold || hand.every(v => coin(v) || prep.play.includes(v))))) {
      if (prep.uncertain) return [prep.line, 'Check the new price before spending.', budget, lobby?.text]
      const after = { ...rows, hand: rows.hand.filter((_, i) => !prep.play.includes(hand[i])) }
      return [prep.line, ...recruit({ ...facts, levelCost: prep.price }, after, [...board, ...prep.play],
        hand.filter(v => !prep.play.includes(v)), shop, question)]
    }
  }
  const spells = new Map([...hand, ...shop].map(u => [u, spellPlan(u, board, shop, armor)]))
  const allowed = (u: Unit) => !spells.get(u)?.skip
  const held = handPlan(board, hand.filter(allowed), !!rows.warband, facts)
  const hold = hand.find(u => !allowed(u))
  if (hold) held.note ??= 'Hold ' + hold.label + '. ' + spells.get(hold)?.skip
  const reserve = coins.length ? 'Keep ' + coins[0].label + ' in hand. It adds 1 gold only when cast.' : undefined
  const canLevel = tier && tier < 6 && cost != null && gold != null && cost <= gold
  const canCombine = tier && tier < 6 && cost != null && !weak && !low
    && (strong || lobby?.behind || board.length >= tier)
  // One cast both adds one gold and frees one hand slot. A normal Gold
  // Coin doesn't trigger Dream Inquisitor, but a Tavern Coin does.
  const bridge = (target: number, purchase?: ReturnType<typeof fit>) => {
    if (gold == null || hand.length > 10) return
    const needed = target - gold
    if (needed < 1 || needed > coins.length || hand.length - needed + (purchase?.quantity ?? 0) > 10) return
    const spend = coins.slice(0, needed)
    const damage = spend.reduce((n,u) => n + heroDamage(u, board), 0)
    if (damageWarning(damage + (purchase?.damage ?? 0), facts)) return
    const names = [...new Set(spend.map(u => u.label))].map(name => {
      const n = spend.filter(u => u.label === name).length
      return n === 1 ? name : n + ' ' + name + 's'
    })
    return 'Cast ' + names.join(' and ') + ' from hand to go from ' + gold + ' to ' + target + ' gold.'
      + (damage ? ' This deals ' + damage + ' to your hero.' : '')
  }
  const offers = shop.filter(u => u.card?.currency === 'gold' && !u.base.startsWith('Timewarped ') && allowed(u))
    .map(u => fit(u, board, hand, price)).sort((a,b) => b.score - a.score)
  const dangerous = offers.find(o => damageWarning(o.damage, facts))
  const safe = offers.filter(o => !damageWarning(o.damage, facts))
  // Count a double purchase only alongside an owned plain copy. The
  // incoming copies must both fit before the merge. Keep singles available
  // when either the second hand slot or the combined budget is missing.
  if (gold != null) {
    for (const [i, item] of offers.entries()) {
      if (item.copies !== 1 || item.triple || !offers.slice(i + 1).some(o => o.copies === 1 && o.u.base === item.u.base)) continue
      const pair = fit(item.u, board, hand, price, 2)
      if (damageWarning(pair.damage, facts)) continue
      if (gold >= pair.cost && hand.length <= 8 || bridge(pair.cost, pair) || canCombine && bridge(cost + pair.cost, pair))
        safe.push(pair)
    }
    safe.sort((a,b) => b.score - a.score)
  }
  const best = safe[0]
  if (rushed) {
    const clock = seconds + 's showing.'
    const hold = reward && 'Hold Triple Reward for next turn so you have time to Discover.'
    if (askedHand) return [held.play ?? hold ?? held.note ?? reserve ?? 'I can’t see a playable card in hand.', clock]
    // Buying a third copy immediately takes any matching regular minions
    // off the board. Freezing preserves them if the replay is too late.
    if (best?.triple) {
      const pulls = board.some(u => u.base === best.u.base && !u.golden)
      return ['Freeze ' + best.u.label + ' now with ' + seconds + 's showing.',
        pulls ? 'Buying the triple pulls your regular copies off the board until you replay it.'
          : 'Save the merge for next turn.', seconds >= 4 && held.play, budget]
    }
    if (held.play) return [held.play, clock, budget]
    const early = tier === 1 && board.length > 0 && gold === 4 && cost === 4
      && (facts.turn === 2 || (facts.turn == null && shop.length > 0 && board.length <= 2))
    if (canLevel && (cost === 0 || !weak && !low && (early || strong && lobby?.behind))) {
      return ['Level to Tier ' + (tier + 1) + ' for ' + cost + ' gold with ' + seconds + 's showing.',
        lobby?.text, strong && 'You looked strong last combat.', gold - cost + ' gold left.']
    }
    if (gold == null) return [clock + ' I can’t read your gold.', hold ?? held.note]
    const quick = safe.find(o => o.space && !o.damage && o.cost <= gold && o.quantity === 1 && !o.handLink)
    if (quick && hand.length < 10 && seconds >= 3) {
      const play = rows.warband && quick.u.card?.kind === 'minion' && !quick.magnet && !quick.blockedToken
        && board.length < 7 ? ' and play it' : ''
      return ['Buy ' + quick.u.label + ' for ' + quick.cost + ' gold' + play + ' with ' + seconds + 's showing.',
        quick.token && !rows.warband ? 'Its token needs a second slot.' : sentence(spells.get(quick.u)?.why ?? quick.why),
        gold - quick.cost + ' gold left.', hold]
    }
    if (seconds >= 3 && !gold && rows.hand?.length === 0) {
      const move = positioning(board)
      if (move) return [move.headline, clock]
    }
    if (best && (best.copies || best.combo || best.magnet || best.token && tier === 1))
      return ['Freeze ' + best.u.label + ' with ' + seconds + 's showing.',
        best.token ? 'Next turn it can fill two slots.' : sentence(best.why),
        best.token && best.combo && sentence(best.combo), hold]
    return [clock, hold ?? held.note ?? (hand.length >= 10 ? 'Your hand is full.' : 'Skip the refresh.'), budget]
  }
  const buy = (item: ReturnType<typeof fit>, limit = 300) => {
    const alternative = item.token && offers.find(v => v.damage)
    const reason = item.damage ? (item.triple ? item.why + ', but ' : has(item.u, 'taunt') ? 'Taunt, but ' : '')
      + 'playing it deals ' + item.damage + ' to your hero'
      : item.token && !rows.warband ? 'two bodies if you have two open slots' : spells.get(item.u)?.why ?? item.why
    const action = 'Buy ' + (item.quantity === 2 ? 'two copies of ' : '') + item.u.label + ' for ' + item.cost + ' gold'
      + (item.quantity === 2 ? ' total' : '')
    const line = action + ' — ' + reason + '.'
      + (item.triple && !item.space ? ' Hold the Golden copy in hand until a board slot opens.' : '')
      + (item.triple && item.space && item.u.base === goldrinn ? ' Play Golden Goldrinn on the left before Discover.' : '')
      + (item.quantity === 2 && !rows.hand ? ' Check for two free hand slots first.' : '')
      + (alternative ? ' ' + alternative.u.label + ' would deal ' + alternative.damage + ' to your hero.' : '')
    // A lengthy printed effect should never crowd the entire purchase out of
    // a live caption. Keep any immediate downside even in the short version.
    return line.length <= limit ? line : action + (item.triple ? ' to go Golden' : '')
      + (item.damage ? ' (' + item.damage + ' hero damage on play).' : '.')
      + (item.triple && !item.space ? ' Keep it in hand.' : '')
  }
  // A coin in hand is optional. Only spend enough to unlock a concrete buy
  // or a justified upgrade, and never add it to the observed gold counter.
  if (coins.length && gold != null && hand.length <= 10) {
    if (canCombine && best?.triple) {
      const cast = bridge(cost + best.cost, best)
      if (cast) {
        const level = 'Level to Tier ' + (tier + 1) + ' for ' + cost + ' gold, leaving ' + best.cost + '.'
        return [cast, level, buy(best, 277 - cast.length - level.length), '0 gold after buying.',
          lobby?.text, strong && 'You looked strong last combat.']
      }
    }
    if (tier && tier < 6 && cost != null && !best?.triple && strong && lobby?.behind && !low) {
      const cast = bridge(cost)
      if (cast) return [cast, 'Level to Tier ' + (tier + 1) + ' for ' + cost + ' gold.', lobby.text,
        'You looked strong last combat.', '0 gold left.', held.play]
    }
    if (best && (best.triple || best.space && (!canLevel || cost > 0 && (weak || low)) && !held.play)) {
      const cast = bridge(best.cost, best)
      if (cast) return [cast, buy(best), '0 gold left.']
    }
  }
  if (hand.length >= 10) return ['Your hand is full.', held.play ?? held.note,
    'Free a hand slot before buying.', budget, upgrade]
  if (askedHand) return [held.play ?? held.note ?? reserve ?? (rows.hand?.length === 0 ? 'Your hand is empty.'
    : 'I can’t identify a card in your hand.'), budget, upgrade]
  // If the lower row vanished, a match in hand is firmer evidence than
  // a hypothetical combo that requires two open slots on that hidden row.
  if (!rows.warband && !best?.triple && !canLevel && !coins.length
    && (gold == null || !safe.some(v => v.cost <= gold))) {
    const match = safe.find(v => v.copies === 1 && !v.triple && !v.damage && !v.u.card?.partial)
    if (match) return [
      gold == null ? match.u.label + ' costs ' + match.cost + ' gold. I can’t read your gold.'
        : 'Freeze ' + match.u.label + '. You have ' + gold + ' of ' + match.cost + ' gold.',
      'One copy is in hand. The shop copy makes a pair, or a triple if another regular copy is on your board.',
      'I can’t see your warband.', upgrade,
    ]
  }
  if (gold == null) return [held.play ?? held.note ?? reserve, 'I can’t read your gold.', upgrade, lobby?.text,
    best && !!(best.combo || best.copies || best.count || best.magnet) && 'Best visible fit — ' + best.u.label + ' — ' + best.why + '.']
  if (best?.triple && best.cost > gold) {
    if (facts.players === 2 && tier === 6 && rows.hand && !coins.length && (facts.buyCost == null || facts.buyCost === price)) {
      const sale = fundTriple(board, hand, shop, best, gold, !!question, seconds)
      if (sale) return sale
    }
    return ['Freeze ' + best.u.label + (best.u.base === 'First Mate Pip' ? ' for the Golden pair.' : ' for the triple.')
      + ' You’re ' + (best.cost - gold) + ' gold short.', held.play, lobby?.text]
  }
  if (canLevel && (!best?.triple || gold - cost >= best.cost)) {
    const left = gold - cost
    const next = safe.find(o => o.cost <= left && (o.space || o.triple))
    const early = tier === 1 && board.length > 0 && gold === 4 && cost === 4
      && (facts.turn === 2 || (facts.turn == null && shop.length > 0 && board.length <= 2))
    // A missing shop does not mean the board is full. Spending the entire
    // turn on a paid upgrade needs both a combat edge and real tier pressure,
    // except for the standard four-gold turn-two opening.
    const both = next && (next.u.card?.kind === 'minion' || next.combo || left >= price)
      && (strong || lobby?.behind || board.length >= tier)
    const priority = early || strong && lobby?.behind || both
    if (cost === 0 || !weak && !low && priority) {
      const level = ['Level to Tier ' + (tier + 1) + ' now for ' + cost + ' gold.',
        lobby?.text, strong && 'You looked strong last combat.',
        early && 'You already have a minion and this spends all four gold on turn two.',
        left + ' gold left.']
      const space = 299 - level.filter(Boolean).join(' ').length
      return [...level, next ? buy(next, space) : held.play,
        next && (left - next.cost) + ' gold after buying.',
        best?.combo && best.cost > left && 'Freeze ' + best.u.label + ' for next turn.',
        !next && shop.length > 0 && shop.length === offers.length && !best?.combo && left >= roll + price
          && 'Refresh for ' + roll + ' gold and keep ' + (left - roll) + ' for a buy.']
    }
  }
  const risk = low ? 'At ' + hp + ' HP' + (armor == null ? ' showing' : ' and ' + armor + ' armor')
    + (gold ? ', spend on this fight.' : ', you have no gold left.')
    : weak ? 'You looked behind last combat.' : undefined
  const item = safe.find(o => o.cost <= gold && (o.space || o.triple))
  const missing = !tier && askedLevel ? 'Your Tavern tier is unclear.'
    : tier && tier < 6 && cost == null && (lobby || askedLevel) ? 'The Tier ' + (tier + 1) + ' price is unclear.'
      : undefined
  const shortage = tier && tier < 6 && cost != null && cost > gold
    ? 'Tier ' + (tier + 1) + ' costs ' + cost + ' gold. With ' + gold + ', you’re ' + (cost - gold) + ' short.' : missing
  const stay = canLevel ? 'Stay at Tier ' + tier + '. Paying ' + cost + ' to level would leave ' + (gold - cost) + ' gold'
    + (item && item.cost > gold - cost ? ', short of this ' + (item.triple ? 'triple' : 'buy') : '') + '.' : undefined
  if (gold === 0 && !item && rows.hand?.length === 0 && !canLevel) {
    const move = positioning(board)
    const shield = board.find(u => u.tags.includes('divine shield'))
    if (shield && best?.u.base === 'Holy Mackerel' && board.length <= 5 && !best.copies &&
        safe.filter(o => o.u.base === best.u.base && !o.u.golden).length === 2) {
      return [move?.headline, 'Freeze both Holy Mackerels at 0 gold.',
        'If you survive, ' + best.cost * 2 + ' gold buys both. When ' + shield.label + ' loses Divine Shield, both fish can gain it.',
        !!question && 'Then each can regain Divine Shield when the other loses it.',
        ...(question && move ? move.notes : [])]
    }
    if (move) return [move.headline, budget,
      best && (best.copies || best.combo) ? 'Freeze ' + best.u.label + ' for next turn.' : undefined,
      ...(question ? move.notes : [])]
  }
  if (held.play && !best?.triple) return [held.play, budget, risk, stay ?? upgrade, lobby?.text,
    best?.combo && best.cost > gold && 'Freeze ' + best.u.label + ' for next turn.']
  if (best && !best.triple && best.cost <= gold + 1 && (!best.space || !item && best.cost > gold)) {
    const old = replaceable(board, hand, best.u)
    if (old) return ['Sell ' + old.label + ' in slot ' + old.slot + ' for 1 gold.', buy(best),
      'That swaps ' + statLine(old) + ' for ' + statLine(best.u) + ' with ' + (gold + 1 - best.cost) + ' gold left.',
      risk, lobby?.text]
  }
  if (item) {
    const context = [risk, stay ?? shortage, (gold - item.cost) + ' gold left.', lobby?.text]
    return [buy(item, 299 - context.filter(Boolean).join(' ').length), ...context,
      best.combo && best.cost > gold && 'Freeze ' + best.u.label + ' for next turn.']
  }
  if (!best && dangerous) return ['Skip ' + dangerous.u.label + '.', damageWarning(dangerous.damage, facts), stay ?? shortage, lobby?.text]
  const skip = shop.find(u => !allowed(u))
  if (!best && skip) return ['Skip ' + skip.label + '.', spells.get(skip)?.skip, held.note, budget, stay ?? shortage, lobby?.text]
  if (best && best.cost > gold && (best.combo || best.magnet || best.copies))
    return ['Freeze ' + best.u.label + ' — ' + best.why + '.', 'You have ' + gold + ' of ' + best.cost + ' gold.', risk,
      stay ?? shortage, lobby?.text]
  if (best && !best.space) {
    const skip = !best.combo && !best.copies && !best.count
    return ['Your seven slots are full. ' + (skip ? 'Skip ' + best.u.label + ' — no clear combo.'
      : 'Hold off on ' + best.u.label + ' until you can free a slot.'),
    skip && gold < roll && shop.length === offers.length && 'Leave the shop unfrozen.',
    risk, gold >= roll + price && 'Refresh for ' + roll + ' gold and keep ' + (gold - roll) + ' for a buy.',
    stay ?? shortage, lobby?.text]
  }
  if (held.note) return [held.note, budget, upgrade, risk]
  if (rows.hand?.length === 0 && (!canLevel || low || weak) && board.every(u => u.card)
    && shop.length && offers.length === shop.length && safe.every(o => o.cost > gold)) {
    // Two copies in the shop aren't a pair the player owns. Protect offers
    // matching the actual board, including lower-ranked pairs.
    const keep = safe.find(o => o.copies || o.combo || o.magnet)
    if (keep) return ['Freeze ' + keep.u.label + ' — ' + keep.why + '.', budget, stay ?? shortage, lobby?.text]
    if (!rows.warband && best) {
      // The opening board can be empty or hidden. Preserve a visible token
      // option without assuming there is something available to sell.
      const cheapest = Math.min(...safe.map(o => o.cost))
      return [budget, 'The cheapest safe offer costs ' + cheapest + ' gold.',
        tier === 1 && best.token
          ? 'Freeze ' + best.u.label + ' for next turn if you have two slots for it and its token.'
          : 'Show your warband before refreshing. I can’t tell which offers make a pair.',
        shortage]
    }
    if (roll <= gold) {
      const weaver = board.some(u => u.base === 'Wrath Weaver') && !low
      return ['Refresh for ' + roll + ' gold. Your hand is empty and no offer is affordable.',
        weaver ? 'Look for a Demon to grow Wrath Weaver.' : 'No offer pairs with your board.',
        (gold - roll) + ' gold left.', stay ?? shortage, lobby?.text]
    }
  }
  if (best?.u.card?.kind === 'spell' && best.cost > gold)
    return [best.u.label + ' costs ' + best.cost + ' gold. You’re ' + (best.cost - gold) + ' short.', risk, shortage]
  if (reserve) return [reserve, budget, upgrade]
  if (!offers.length && (canLevel || askedLevel || lobby))
    return [gold ? 'Hold your ' + gold + ' gold. Show the shop before spending.' : 'No gold left. Show the shop to check for a freeze.',
      risk, stay ?? shortage, lobby?.text]
  return [risk, shortage, lobby?.text, gold + ' gold available.',
    rows.hand?.length === 0 && gold < roll && shop.length === offers.length && shop.length > 0
      ? 'End the turn. Your hand is empty and you can’t afford a refresh or a buy.'
      : gold >= price || rows.hand?.length === 0 ? 'I can’t identify a buy. Show the shop before rolling away a possible upgrade.'
      : 'A standard minion costs ' + price + ' gold. Check your hand before ending the turn.']
}

function describe(board: Unit[], combat: boolean) {
  const detail = links(board, undefined, combat)
  const largest = board.filter(readable).sort((a,b) => b.attack! - a.attack!)[0]
  const shield = board.find(u => u.tags.includes('divine shield'))
  const taunt = board.find(u => has(u, 'taunt'))
  const deaths = board.filter(u => has(u, 'deathrattle')).length
  if (combat && !detail.length) {
    const source = board.find(u => u.card?.effect.startsWith('Deathrattle ') && has(u, 'deathrattle'))
    if (source?.card) {
      const effect = source.card.effect.replace(/\.$/, '')
      detail.push(source.label + '’s ' + effect + (omittedDeath(source) ? ' outside this estimate' : ''))
    }
  }
  if (taunt && board.length > 1) detail.push(taunt.label + ' draws attacks')
  if (shield) detail.push(shield.label + ' has Divine Shield')
  if (deaths) detail.push(deaths + ' Deathrattle' + (deaths === 1 ? '' : 's') + ' in play')
  if (largest) detail.push(largest.label + ' has ' + statLine(largest))
  return detail
}

function directTrade(ours: Unit[], theirs: Unit[]) {
  if (!ours.length || !theirs.length || ![...ours, ...theirs].every(readable)) return
  const threat = (side: Unit[]) => side.reduce((a,b) => a.attack! >= b.attack! ? a : b)
  const a = threat(ours)
  const b = threat(theirs)
  const trade = singleTrade(a, b)
  if (trade === 1 && !has(b, 'deathrattle'))
    return 'Your ' + statLine(a) + ' can beat their ' + statLine(b) + ' head-on and survive.'
  if (trade === -1 && !has(a, 'deathrattle'))
    return 'Their ' + statLine(b) + ' can beat your ' + statLine(a) + ' head-on and survive.'
}

function deathNotes(ours: Unit[], theirs: Unit[]) {
  const notes: string[] = []
  const deaths = [ours, theirs].flatMap((row, i) => row.filter(u => has(u, 'deathrattle'))
    .map(u => ({ label: (i ? 'their ' : 'your ') + u.label, omitted: omittedDeath(u) })))
  for (const omitted of [false, true]) {
    const labels = deaths.filter(d => d.omitted === omitted).map(d => d.label)
    if (!labels.length) continue
    const names = [...new Set(labels)].map(label => {
      const copies = labels.filter(name => name === label).length
      return copies === 1 ? label : copies + ' copies of ' + label
    })
    const list = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names.at(-1) : names[0]
    notes.push('The estimate ' + (omitted ? 'leaves out' : 'includes') + ' Deathrattles from ' + list + '.')
  }
  return notes
}

function fight(ours: Unit[], theirs: Unit[], detailed: boolean) {
  const a = ours.filter(readable)
  const b = theirs.filter(readable)
  const hidden = ours.length + theirs.length - a.length - b.length
  const total = (board: Unit[]) => board.reduce((n, u) => n + u.attack!, 0) + '/'
    + board.reduce((n, u) => n + u.health!, 0)
  if (!!a.length !== !!b.length) {
    const visible = a.length ? a : b
    const side = a.length ? 'Your' : 'Their'
    const missing = a.length ? 'Their' : 'Your'
    return [missing + ' row is unclear, so I can’t call this fight yet.',
      side + ' ' + visible.length + (visible.length === 1 ? ' readable minion has ' : ' readable minions total ')
        + total(visible) + '.',
      ...describe(a.length ? ours : theirs, true).slice(0, detailed ? 4 : 1).map(sentence)]
  }
  const midHit = [...ours, ...theirs].some(u => u.tags.includes('taking damage'))
  const projected = !midHit && hidden <= 1 && ours.length <= 7 && theirs.length <= 7 ? project(a, b, !!hidden) : undefined
  // Dropping a blurred minion can change who attacks first. A one-sided
  // projection can only support the side that is already ahead without it.
  const strength = hidden && !(projected === 'strong' && a.length < ours.length ||
    projected === 'weak' && b.length < theirs.length) ? undefined : projected
  const verdict = strength === 'strong' ? 'You look ahead' : strength === 'weak' ? 'They look ahead' : 'Looks close'
  const lead = midHit ? 'A hit is still resolving. ' + (a.length && b.length
    ? 'I can read ' + a.length + ' of your ' + ours.length + ' minions (' + total(a)
      + ' total) and ' + b.length + ' of their ' + theirs.length + ' (' + total(b) + ' total).'
    : 'I can’t call the fight yet.')
    : strength
    ? verdict + ' on visible trades. ' + (hidden ? 'One slot unclear. Readable totals ' : 'You have ')
      + total(a) + ' vs their ' + total(b) + '.'
    : hidden === 1 && a.length && b.length
    ? 'One slot unclear. Readable totals ' + total(a) + ' vs their ' + total(b)
      + '. I can’t call it without ' + (a.length < ours.length ? 'your' : 'their') + ' slot '
      + (a.length < ours.length ? ours : theirs).find(u => !readable(u))!.slot + ' stats.'
    : !hidden && a.length && b.length && a.length <= 7 && b.length <= 7
    ? 'I can’t call this fight. Too many trades were still unresolved after 96 attacks per trial.'
    : 'I can’t call the fight yet. I need both rows with attack and health for every slot.'
  const summary = (label: string, board: Unit[]) => {
    const why = describe(board, true)
    return why.length ? label + ' — ' + why.slice(0, detailed ? 4 : 1).map(sentence).join(' ') : ''
  }
  const targets = midHit ? [] : matchup(ours, theirs, !detailed)
  return [lead, ...targets, summary('Your side', ours), summary('Their side', theirs),
    !midHit && (detailed || !targets.length && ![...ours, ...theirs].some(u => has(u, 'deathrattle'))) && directTrade(ours, theirs),
    ...(detailed && strength ? deathNotes(ours, theirs) : []),
    detailed && 'Random summons, hero powers, other triggers and attack order can change the result.']
}

function description(u: Unit) {
  const details = [statLine(u), u.card?.tribe, ...u.tags].filter(Boolean).join(', ')
  const label = u.base ? u.slot + '. ' + u.label : 'Slot ' + u.slot
  return label + (details && !u.reward ? ' (' + details + ')' : '') + ' — ' + effect(u)
}

type Parts = (string | undefined | false)[]
function caption(parts: Parts, detailed: boolean) {
  const limit = detailed ? 2000 : 300
  let text = ''
  for (const part of parts) {
    if (!part) continue
    const line = (text ? ' ' : '') + part
    if (text.length + line.length <= limit) text += line
    else if (!text) return part.slice(0, limit - 1) + '…'
  }
  return text || undefined
}

const titles = { warband: 'Your side', opponent: 'Their side', choices: 'Choices', shop: 'Shop', hand: 'Hand' }
type Zone = keyof typeof titles
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1) + '.'

function parseZones(rows: Rows, phase: Facts['phase'], previousWarband?: Row) {
  const earlier = phase === 'choice' && !rows.warband && !!previousWarband
  const version = cardSet(earlier ? { ...rows, warband: previousWarband } : rows)
  const zones = {
    warband: units(earlier ? previousWarband : rows.warband, version),
    opponent: units(rows.opponent, version), choices: units(rows.choices, version, 'choices'),
    shop: units(rows.shop, version, 'shop'), hand: units(rows.hand, version, 'hand'),
  }
  const hidden = !earlier && !rows.warband || zones.warband.length > 0 && !zones.warband.some(u => u.card)
  return { earlier, version, zones, hidden }
}

/** Full offline card reference for the panel. The spoken verdict stays short. */
export function cardNotes(rows: Rows, phase: Facts['phase'], previousWarband?: Row): string[] {
  const { earlier, version, zones, hidden } = parseZones(rows, phase, previousWarband)
  const { warband, opponent, hand } = zones
  const notes: string[] = []
  const combat = phase === 'combat'
  for (const zone of Object.keys(titles) as Zone[]) {
    const title = zone === 'warband' ? earlier ? 'Last warband' : 'Your warband' : zone === 'opponent' ? 'Opponent' : titles[zone]
    if (zone === 'warband' || zone === 'opponent') {
      const interactions = links(zones[zone], undefined, combat)
      if (interactions.length) notes.push(title + ' — ' + interactions.map(sentence).join(' '))
      if (zone === 'warband' && phase === 'recruit') {
        const move = positioning(warband)
        if (move) notes.push(...move.notes.map(note => 'Positioning — ' + note))
      }
    }
    for (const u of zones[zone]) {
      if (!u.base) continue
      const fit = (zone === 'choices' || zone === 'shop' || zone === 'hand')
        && offerFit(u, warband, hand.filter(v => v !== u), hidden)
      notes.push(title + ' ' + u.slot + ' · ' + u.label + ' — ' + effect(u)
        + (fit ? ' Fit — ' + sentence(fit) : ''))
    }
  }
  if (combat && ![...warband, ...opponent].some(u => u.tags.includes('taking damage'))) {
    const trade = directTrade(warband, opponent)
    notes.push(...matchup(warband, opponent).map(line => 'Matchup — ' + line))
    if (trade) notes.push('Matchup — ' + trade)
    if (warband.length && opponent.length && [...warband, ...opponent].every(readable))
      notes.push(...deathNotes(warband, opponent))
  }
  if (notes.length) {
    if (zones.choices.length || zones.shop.length) {
      if (hidden) notes.unshift(hand.some(u => u.card?.kind === 'minion') ? 'Only your hand is visible for judging fit.'
        : 'Build fit is unknown until your warband is visible.')
      else if (earlier) notes.unshift('Build fit uses your last visible warband.')
    }
    notes.unshift(version === 'classic' ? 'Likely classic card set. Effects can differ by patch.'
      : version === 'dragons' ? 'Likely early Dragons card set. Effects can differ by patch.'
      : version === 'quests' ? 'Likely Season 2 Quests card set. Effects can differ by patch.'
      : 'Offline card reference. Effects can differ by patch.')
  }
  return notes
}

function explain(q: string, zones: Record<Zone, Unit[]>, combat: boolean, version: CardSet, hidden: boolean) {
  const selected: Zone | undefined = /\b(their|opponent|enemy|top|upper)\b/.test(q) ? 'opponent'
    : /\bhand\b/.test(q) ? 'hand' : /\b(shop|tavern)\b/.test(q) ? 'shop'
      : /\b(triple reward|gold coins?)\b/.test(q) ? 'hand'
      : /\b(choices?|options?|discover)\b/.test(q) ? 'choices'
        : /\b(my|our|mine|bottom|lower|warband)\b/.test(q) ? 'warband' : undefined
  const slot = /\b(?:slot|card|option|choice|minion)\s*#?\s*(\d+|one|two|three|four|five|six|seven)\b/.exec(q)?.[1]
  const ordinal = /\b(first|second|third|fourth|fifth|sixth|seventh) (?:slot|card|option|choice|minion)\b/.exec(q)?.[1]
  const index = ordinal ? ['','first','second','third','fourth','fifth','sixth','seventh'].indexOf(ordinal)
    : Number(slot) || ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven'].indexOf(slot ?? '')
  const effect = /\b(does|do|effects?|abilities|ability|describe|explain|each|every|all|read|list)\b/.test(q)
    || /\b(?:what|which).*?\bin (?:my |our |the )?hand\b/.test(q)
  const linksOnly = /\b(synerg\w*|interactions?|together|combo\w*|works? with|goes with|pairs? with)\b/.test(q)
  const archival = version === 'classic' ? 'Using the classic card set.'
    : version === 'dragons' ? 'Using the early Dragons card set.'
    : version === 'quests' ? 'Using the Season 2 Quests card set.' : ''
  const sections = selected ? [selected] : Object.keys(titles) as Zone[]
  const explainFit = (zone: Zone, u: Unit) => !u.card ? undefined
    : offerFit(u, zones.warband, zone === 'hand' ? zones.hand.filter(v => v !== u) : zones.hand, hidden)
      || (hidden ? 'Build fit is unknown until your warband is visible' : undefined)
  function inspect(zone: Zone, u: Unit) {
    const result: Parts = [titles[zone], description(u)]
    if (zone === 'warband' || zone === 'opponent') {
      result.push(...links(zones[zone], undefined, combat, u).map(sentence))
      if (combat) {
        const trade = matchup(zones.warband, zones.opponent)
          .find(t => u.base === 'Zapp Slywick' ? t.startsWith(zone === 'warband' ? 'Your ' : 'Their ')
            : t.includes('hit ' + u.label + ' ') && t.startsWith(zone === 'warband' ? 'Their ' : 'Your '))
        if (trade) result.push(trade)
      } else if (zone === 'warband' && linksOnly) {
        for (const offers of ['choices', 'shop', 'hand'] as const) {
          for (const candidate of zones[offers]) {
            const pair = links([u], candidate)[0]
            if (pair) result.push(titles[offers] + ' ' + candidate.slot + ' · ' + candidate.label + ' — ' + pair + '.')
          }
        }
      }
    } else {
      const pair = explainFit(zone, u)
      if (pair) result.push(sentence(pair))
    }
    return [...result, archival]
  }
  if (slot || ordinal) {
    if (!combat && /\bsell\b/.test(q)) return
    const zone = selected ?? 'warband'
    const u = zones[zone][index - 1]
    if (!u) return ['I can’t see ' + zone + ' slot ' + index + '.']
    return inspect(zone, u)
  }
  if (/\b(win\w*|losing|lose|ahead|behind|buy|pick|choose|level|roll|refresh|freeze|what should)\b/.test(q)) return
  if (linksOnly || /\b(what|how|does|explain|effect)\b/.test(q) && !/\b(take|sell)\b/.test(q)) {
    const match = sections.flatMap(zone => zones[zone].map(u => ({ zone, u })))
      .filter(({ u }) => u.base && (q.includes(u.base.toLowerCase().replaceAll('’', "'"))
        || u.base === goldrinn && /\bgoldrinn\b(?!'s)/.test(q)
        || u.base === 'Baron Rivendare' && /\bbaron\b/.test(q)))
      .sort((a,b) => b.u.base.length - a.u.base.length)[0]
    if (match) return inspect(match.zone, match.u)
    if (/\b(goes with|pairs? with)\b/.test(q)) return
  }
  // An offer can only interact with today's warband. Never score a second
  // mutually exclusive option, stock in the shop, or an enemy as its partner.
  if (zones.choices.length && (linksOnly || /\b(fit|works? with|picks?|choose|better|best)\b/.test(q))) return
  if (linksOnly || effect && /\b(cards?|minions?|slots?|boards?|warbands?|sides?|row|hand|shop)\b/.test(q)) {
    const result: Parts = []
    for (const zone of sections) {
      const row = zones[zone]
      if (!row.length) continue
      if (linksOnly && (zone === 'shop' || zone === 'hand' || zone === 'choices')) {
        result.push(titles[zone], ...row.map(u => {
          const why = explainFit(zone, u)
          return description(u) + (why ? ' ' + sentence(why) : '')
        }))
      } else if (linksOnly) {
        const reasons = describe(row, combat)
        result.push(titles[zone] + ' — ' + (reasons.map(sentence).join(' ') || 'No clear interaction visible.'))
      } else result.push(titles[zone], ...row.map(description))
    }
    if (combat && linksOnly && !selected) result.push(...matchup(zones.warband, zones.opponent))
    return result.length ? [...result, archival] : ['I can’t see that row.']
  }
}

/** Returns undefined for unrelated questions so the normal adviser can answer. */
export function analyzeBoard({ facts, rows = {} }: Observation, question?: string, previousWarband?: Row) {
  const { earlier, version, zones, hidden } = parseZones(rows, facts.phase, previousWarband)
  const { warband, opponent } = zones
  const detailed = !!question
  if (question) {
    const q = question.toLowerCase().replaceAll('’', "'")
    if (facts.phase === 'recruit' && /\b(clock|timer|seconds? left|how (much time|long) (left|do|until|is))\b/.test(q)) {
      const seconds = number(facts.secondsLeft, 999)
      return seconds == null ? 'I can’t read the Recruit clock.' : 'The Recruit clock showed ' + seconds
        + (seconds === 1 ? ' second' : ' seconds') + ' at capture. Check the game for the time left now.'
    }
    if (facts.phase === 'recruit' && /\b(position\w*|order|attack first|move left|far left)\b/.test(q)) {
      const move = positioning(warband)
      if (move && facts.secondsLeft !== 0) return caption([move.headline, ...move.notes], true)
    }
    const answer = explain(q, zones, facts.phase === 'combat', version, hidden)
    if (answer) return caption([earlier && 'Using your previous warband.', ...answer], true)
    if (/\b(hp|health|armor|life)\b/.test(q) && /\b(my|our|their|enemy|opponent|hero|left)\b/.test(q)) {
      const us = facts.hp == null ? 'Your HP is unclear.' : 'You have ' + facts.hp + ' HP'
        + (facts.armor == null ? ', armor unclear.' : ' and ' + facts.armor + ' armor.')
      return us + (facts.opponentHp == null ? '' : ' Your opponent shows ' + facts.opponentHp + ' HP.')
    }
    if (/\bhow (much|many) gold\b/.test(q)) return facts.gold == null ? 'Your gold is unclear.' : 'You have ' + facts.gold + ' gold.'
    if (!/\b(win\w*|los\w*|ahead|behind|favou?red|fight|combat|strong\w*|weak\w*|better|best|board|build|why|take|pick|choose|choices?|discover|options?|buy|sell|shop|roll|refresh|gold|level\w*|tiers?|lobby|upgrade|freeze|play|move|next|recommend\w*|advice|fit|synerg\w*|together|triple|what (should|now))\b/.test(q))
      return
  }
  switch (facts.phase) {
    case 'combat':
      if (rows.opponent && !opponent.length && warband.some(readable))
        return 'You look ahead. Only your side has minions left on screen. Watch for any pending summons.'
      if (rows.warband && !warband.length && opponent.some(readable))
        return 'They look ahead. Only their side has minions left on screen. Watch for any pending summons.'
      return caption(fight(warband, opponent, detailed), detailed)
    case 'choice': {
      const source = earlier ? 'previous' : rows.warband ? 'current' : 'hidden'
      return caption(choices(zones.choices, warband, zones.hand, source, detailed, facts), detailed)
    }
    case 'recruit': return caption(recruit(facts, rows, warband, zones.hand, zones.shop, question), detailed)
  }
}
