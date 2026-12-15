import { repeatsDeathrattles, type Card } from './cards.ts'
import { summonedToken, type Token } from './tokens.ts'

type Slot = { attack?: number; health?: number; card?: Card; tags: readonly string[] }
export type Strength = 'strong' | 'even' | 'weak'

function ability(card?: Card) {
  return { card, name: card?.name ?? '', scale: card?.golden ? 2 : 1 }
}

type Ability = ReturnType<typeof ability>
type Fighter = Ability & {
  tribe: string
  attack: number
  hp: number
  maxHp: number
  shield: boolean
  venom: boolean
  poison: boolean
  taunt: boolean
  strikes: number
  refreshes: number
  resilient: boolean
  cleave: boolean
  killer?: Fighter
}
type Side = { row: Fighter[]; next: number }
type Choose = (options: Fighter[]) => Fighter

function fighter({ attack, health, card, tags }: Slot, token?: Token): Fighter {
  const has = (tag: string) => tags.includes(tag) || !!card?.tags.includes(tag)
  // The old Golden Knight has Mega-Windfury and one Frenzy. Newer
  // copies have ordinary Windfury and can regain the shield twice.
  const knight = card?.name === 'Bristleback Knight'
  const goldenFrenzy = knight && card.golden && card.tags.includes('frenzy')
  return {
    ...ability(card), tribe: token?.tribe ?? card?.tribe ?? '',
    attack: attack!, hp: health!, maxHp: health!,
    // A printed shield or Venomous charge can already have been spent.
    shield: token?.shield ?? tags.includes('divine shield'), venom: tags.includes('venomous'),
    poison: has('poisonous'), taunt: token?.taunt ?? has('taunt'),
    strikes: goldenFrenzy ? 4 : has('windfury') ? 2 : 1,
    refreshes: knight ? card.golden && !goldenFrenzy ? 2 : 1 : 0,
    resilient: has('resilient'),
    cleave: has('cleave') || /also damages (the minions next to|adjacent)/i.test(card?.effect ?? ''),
  }
}

const alive = (u: Fighter) => u.hp > 0
const ready = (u: Fighter) => alive(u) && u.attack > 0
const is = (u: Fighter, tribe: string) => u.tribe === 'All' || u.tribe.split('/').includes(tribe)

function buff(u: Fighter, attack: number, hp: number) {
  u.attack = Math.max(0, u.attack + attack)
  u.maxHp = Math.max(1, u.maxHp + hp)
  // Loss of a Health aura lowers the ceiling. Don't charge previously
  // sustained damage a second time. Pre-frame maximum Health is unknown.
  u.hp = hp < 0 ? Math.min(u.hp, u.maxHp) : u.hp + hp
}

// Visible numbers already include these bonuses. Only apply a delta when
// an aura source leaves or a new body enters.
function aura(source: Ability, target: Fighter, direction: 1 | -1) {
  const n = direction * source.scale
  if (source.name === "Mal'Ganis" && is(target, 'Demon')) buff(target, 2 * n, 2 * n)
  if (source.name === 'Siegebreaker' && is(target, 'Demon')) buff(target, n, 0)
  if (source.name === 'Murloc Warleader' && is(target, 'Murloc')) buff(target, 2 * n, 0)
}

// Resolve a cleave or a board-wide hit before granting replacement
// shields. Otherwise the direction of the hit could protect one Mackerel
// from the very damage that triggered it.
function shieldLost(side: Side, target: Fighter) {
  for (const ally of side.row) {
    if (!alive(ally)) continue
    if (ally.name === 'Bolvar, Fireblood') ally.attack += 2 * ally.scale
    if (ally !== target && ally.name === 'Holy Mackerel') ally.shield = true
  }
}

// Damage triggers run before dead bodies leave the board. Even a lethal
// hit can summon, but the source still occupies its slot. Khadgar applies
// to these summons, while Deathrattle repeats do not.
function summonOnHit(side: Side, source: Fighter) {
  if (side.row.length >= 7) return
  const n = source.scale
  const token = source.name === 'Security Rover'
    ? { count: 1, attack: 2 * n, health: 3 * n, tribe: 'Mech', taunt: true }
    : { count: 1, attack: n, health: n, tribe: 'Demon' }
  summon(side, side.row.indexOf(source) + 1, token, side.row, 1)
}

// A cleave or a board-wide hit must finish damaging the original targets
// before any new summons can change the row or absorb part of the hit.
type Reactions = Array<() => void>

function damage(side: Side, target: Fighter, source: Fighter, amount: number, physical = false, after?: Reactions) {
  if (!amount || !alive(target)) return
  if (target.shield) {
    target.shield = false
    if (after) after.push(() => shieldLost(side, target))
    else shieldLost(side, target)
    return
  }
  target.hp -= target.resilient ? Math.ceil(amount / 2) : amount
  if (physical && (source.venom || source.poison)) {
    target.hp = 0
    source.venom = false
  }
  if (!alive(target)) target.killer = source
  else if (target.refreshes > 0) {
    target.refreshes--
    target.shield = true
  }
  if (target.name === 'Security Rover' || target.name === 'Imp Gang Boss') {
    if (after) after.push(() => summonOnHit(side, target))
    else summonOnHit(side, target)
  }
}

function blast(side: Side, source: Fighter, targets: Fighter[], amount: number) {
  const after: Reactions = []
  for (const u of targets) damage(side, u, source, amount, false, after)
  for (const react of after) react()
}

function exchange(side: Side, attacker: Fighter, other: Side, target: Fighter) {
  // Retaliation is simultaneous, including when a shield loss buffs Attack.
  const retaliation = target.attack
  const strike = attacker.attack
  const after: Reactions | undefined = attacker.cleave ? [] : undefined
  damage(other, target, attacker, strike, true, after)
  damage(side, attacker, target, retaliation, true)
  if (after) {
    const i = other.row.indexOf(target)
    if (other.row[i - 1]) damage(other, other.row[i - 1], attacker, strike, true, after)
    if (other.row[i + 1]) damage(other, other.row[i + 1], attacker, strike, true, after)
    for (const react of after) react()
  }
}

export function singleTrade(a: Slot, b: Slot) {
  const us = fighter(a), them = fighter(b)
  // A direction-independent comparison would miss the attacker's blast.
  if (us.resilient || them.resilient || us.name === 'Atramedes' || them.name === 'Atramedes') return
  exchange({ row: [us], next: 0 }, us, { row: [them], next: 0 }, them)
  return Number(alive(us)) - Number(alive(them))
}

function repeatsFor(allies: Ability[]) {
  let extra = 0, repeat = 0
  for (const ally of allies) {
    if (ally.name === 'Titus Rivendare') extra += ally.scale
    if (repeatsDeathrattles(ally.name)) repeat = Math.max(repeat, ally.scale)
  }
  return 1 + extra + repeat
}

// Baron repeats the Deathrattle. Khadgar multiplies only the summons,
// so he cannot also repeat a buff or Kaboom Bot's damage.
function summonCount(token: Token, allies: Ability[], repeats: number) {
  let count = token.count * repeats
  for (const ally of allies) if (ally.name === 'Khadgar') count *= 1 + ally.scale
  return count
}

function newborn(token: Token, allies: Ability[]) {
  const child = fighter({ ...token, tags: [] }, token)
  for (const ally of allies) {
    aura(ally, child, 1)
    if (ally.name === 'Mama Bear' && is(child, 'Beast')) {
      const stats = ally.scale * (ally.card?.tier === 6 ? 5 : 6)
      buff(child, stats, stats)
    }
  }
  return child
}

// Show why the projected token can differ from the printed body. The
// first-death condition keeps all visible friendly bonuses and slots fixed.
export function firstSummon(slot: Slot, others: Slot[]) {
  if (!slot.card || others.length >= 7) return
  const token = summonedToken(slot.card, slot.attack ?? 0)
  if (!token) return
  const allies = others.map(u => ability(u.card))
  const child = newborn(token, allies)
  const count = summonCount(token, allies, repeatsFor(allies))
  return { count, room: 7 - allies.length, attack: child.attack, health: child.hp, taunt: child.taunt }
}

function summon(side: Side, at: number, token: Token, allies: Fighter[], repeats: number) {
  const count = Math.min(7 - allies.length, summonCount(token, allies, repeats))
  const child = newborn(token, allies)
  for (const ally of allies) {
    if (count && is(child, 'Mech')) {
      if (ally.name === 'Cobalt Guardian' || ally.name === 'Deflect-o-Bot') ally.shield = true
      if (ally.name === 'Deflect-o-Bot') ally.attack += 2 * ally.scale * count
    }
    if (is(child, 'Murloc') && ally.name === 'Murloc Tidecaller') ally.attack += ally.scale * count
  }
  side.row.splice(at, 0, ...Array.from({ length: count }, () => ({ ...child })))
  if (at < side.next) side.next += count
}

const namedDeaths = new Set(['Kaboom Bot', 'Selfless Hero', "Spawn of N'Zoth", 'Leeroy the Reckless',
  'Tunnel Blaster', 'Unstable Ghoul'])

// The launch print buffs only Beasts present when the Deathrattle resolves.
// Later versions can also affect future summons, even in subsequent fights.
const classicGoldrinn = (card: Card) => card.name === 'Goldrinn, the Great Wolf' && card.tier === 5

export function modelsDeath(card: Card) {
  return namedDeaths.has(card.name) || classicGoldrinn(card) || !!summonedToken(card, 1)
}

function onDeath(dead: Fighter, side: Side, other: Side, pick: Choose) {
  const index = side.row.indexOf(dead)
  side.row.splice(index, 1)
  if (index < side.next) side.next--
  const allies = side.row.filter(alive)
  for (const ally of allies) {
    const n = ally.scale
    switch (ally.name) {
      case 'Scavenging Hyena': if (is(dead, 'Beast')) buff(ally, 2 * n, n); break
      case 'Junkbot': if (is(dead, 'Mech')) buff(ally, 2 * n, 2 * n); break
      case 'Bird Buddy':
        for (const beast of allies) if (is(beast, 'Beast')) buff(beast, n, n)
        break
    }
  }
  if (!dead.card?.tags.includes('deathrattle')) return
  const repeats = repeatsFor(allies)
  if (classicGoldrinn(dead.card)) {
    const amount = 4 * dead.scale * repeats
    for (const ally of allies) if (is(ally, 'Beast')) buff(ally, amount, amount)
    return
  }
  const token = summonedToken(dead.card, dead.attack)
  if (token) return summon(side, index, token, allies, repeats)
  const hits = dead.name === 'Unstable Ghoul' ? repeats : repeats * dead.scale
  for (let i = 0; i < hits; i++) {
    switch (dead.name) {
      case 'Kaboom Bot': {
        const targets = other.row.filter(alive)
        if (targets.length) damage(other, pick(targets), dead, 4)
        break
      }
      case 'Selfless Hero': {
        const allies = side.row.filter(u => alive(u) && !u.shield)
        if (allies.length) pick(allies).shield = true
        break
      }
      case "Spawn of N'Zoth":
        for (const ally of side.row) if (alive(ally)) buff(ally, 1, 1)
        break
      case 'Leeroy the Reckless':
        if (dead.killer && alive(dead.killer)) {
          dead.killer.hp = 0
          dead.killer.killer = dead
        }
        return
      case 'Tunnel Blaster':
      case 'Unstable Ghoul': {
        const amount = dead.name === 'Tunnel Blaster' ? 3 : dead.card.id === 'TB_BaconUps_118' ? 2 : 1
        for (const team of [side, other]) blast(team, dead, team.row, amount)
        break
      }
    }
  }
}

// Resolve deaths before the next Windfury strike. Each wave removes at
// least one original minion or a plain token. Tokens cannot spawn children.
function settle(first: Side, second: Side, pick: Choose) {
  const sides = [first, second]
  while (true) {
    const fallen = sides.map(team => team.row.filter(u => !alive(u)))
    if (!fallen[0].length && !fallen[1].length) return
    for (const i of [0, 1]) {
      for (const dead of fallen[i])
        for (const ally of sides[i].row) if (alive(ally)) aura(dead, ally, -1)
    }
    for (const i of [0, 1])
      for (const dead of fallen[i]) onDeath(dead, sides[i], sides[1 - i], pick)
  }
}

function swing(side: Side, other: Side, pick: Choose) {
  const attacker = side.row[side.next % side.row.length]
  side.next = side.next % side.row.length + 1
  for (let i = 0; i < attacker.strikes && ready(attacker) && other.row.length; i++) {
    const enemies = other.row
    const guards = enemies.filter(u => u.taunt)
    const lowest = attacker.name === 'Zapp Slywick' ? Math.min(...enemies.map(u => u.attack)) : undefined
    const targets = lowest !== undefined ? enemies.filter(u => u.attack === lowest) : guards.length ? guards : enemies
    const target = pick(targets)
    if (attacker.name === 'Atramedes') {
      // The blast uses fixed damage, even on a buffed Dragon. Separate
      // waves can break a shield and then damage the same minion.
      const at = enemies.indexOf(target)
      const victims = enemies.slice(Math.max(0, at - 1), at + 2)
      for (let wave = 0; wave < attacker.scale; wave++) blast(other, attacker, victims, 3)
      settle(side, other, pick)
      if (!alive(attacker) || !alive(target)) continue
    }
    exchange(side, attacker, other, target)
    settle(side, other, pick)
  }
}

/** A bounded, repeatable comparison, never a win probability. Unknown
 * random summons have no invented stats. Each trial gets fresh combat state. */
export function project(ours: Slot[], theirs: Slot[], incomplete = false): Strength | undefined {
  if (!ours.length || !theirs.length || ours.length > 7 || theirs.length > 7
    || [...ours, ...theirs].some(u => u.attack == null || !u.health)) return
  const start = [ours, theirs].map(row => row.map(u => fighter(u)))
  let seed = 0, margin = 0, unresolved = 0
  const pick: Choose = options => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return options[Math.floor(seed / 4294967296 * options.length)]
  }
  const trials = 96
  const equal = ours.length === theirs.length
  for (let trial = 0; trial < trials; trial++) {
    // Equal boards get a pair of trials per seed, one per side going first.
    // Swapping top and bottom must reverse the margin even on a close fight.
    seed = (17 + Math.imul(0x9e3779b1, equal ? trial >>> 1 : trial)) >>> 0
    const sides = start.map(row => ({ row: row.map(u => ({ ...u })), next: 0 }))
    let turn = equal ? trial % 2 : ours.length > theirs.length ? 0 : 1
    for (let swings = 0; swings < 96; turn = 1 - turn) {
      const side = sides[turn], other = sides[1 - turn]
      if (!side.row.length || !other.row.length) break
      if (!side.row.some(ready)) {
        if (!other.row.some(ready)) break
        continue
      }
      while (!ready(side.row[side.next % side.row.length])) side.next++
      swing(side, other, pick)
      swings++
    }
    if (sides.every(side => side.row.length) && sides.some(side => side.row.some(ready))) unresolved++
    else margin += Number(!!sides[0].row.length) - Number(!!sides[1].row.length)
  }
  const threshold = incomplete ? trials * .85 : trials / 3
  // Apply the time bound conservatively. An unfinished fight isn't a tie.
  if (Math.abs(margin) - unresolved > threshold) return margin > 0 ? 'strong' : 'weak'
  if (Math.abs(margin) + unresolved <= threshold) return 'even'
}
