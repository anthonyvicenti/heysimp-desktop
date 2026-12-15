import type { Rows } from '../contracts/modules.ts'
import { dragonCards, earlierChoices, launchCards, extraCards, poolCards, questCards, type CardRow } from './catalog.ts'
import { choiceEffects, classicEffects, dragonEffects, effects, questEffects } from './effects.ts'

export type CardSet = 'standard' | 'classic' | 'dragons' | 'quests'

export interface Card {
  readonly id: string
  readonly name: string
  readonly golden: boolean
  readonly effect: string
  readonly partial: boolean
  readonly tribe: string
  readonly targets: readonly string[]
  readonly tags: readonly string[]
  readonly tier: number
  readonly attack: number
  readonly health: number
  readonly kind: 'minion' | 'spell'
  readonly cost: number
  readonly currency: 'gold' | 'health'
}

const key = (text: string) => text.trim().toLowerCase().replace(/[’‘]/g, "'")
  .replace(/[‐‑–]/g, '-').replace(/\s+/g, ' ')

// These auras set the repeat count. Titus adds extra Deathrattles separately.
const both = (name: string) => name === 'Moira Bronzebeard' || name === 'Timewarped Deios'
export const repeatsBattlecries = (name: string) => name === 'Brann Bronzebeard' || both(name)
export const repeatsDeathrattles = (name: string) => name === 'Baron Rivendare' || both(name)

const words = (s: string) => Object.freeze(s ? s.split(',') : [])
const byName = (rows: readonly CardRow[]) => new Map(rows.map(row => [key(row[1]), row]))
const choices = byName(earlierChoices)
const launch = byName(launchCards)
const dragons = byName(dragonCards)
const quests = byName(questCards)
export const questPrints: ReadonlySet<string> = new Set(questCards.map(row => row[1]))
const allCards = [...questCards, ...dragonCards, ...launchCards, ...extraCards, ...poolCards]
const standard = byName(allCards)
const ids = new Map<string, { name: string; golden: boolean }>()
for (const [id, name, , , , , , , , goldenId] of allCards) {
  ids.set(id, { name, golden: false })
  if (goldenId) ids.set(goldenId, { name, golden: true })
}
const cache = new Map<CardRow, { plain?: Card; gold?: Card }>()

function brief(row: CardRow, golden: boolean): Card {
  const [id, name, tribe, tier, attack, health, price, flags, races, goldId, goldAttack, goldHealth] = row
  const tags = words(flags)
  const classic = launch.get(key(name)) === row
  const code = id.replace(/^BG_/, '')
  const earlier = choices.get(key(name)) === row
  const template = (classic && classicEffects[code]) || (earlier && choiceEffects[code])
    || (quests.get(key(name)) === row && questEffects[code])
    || (dragons.get(key(name)) === row && dragonEffects[code]) || effects[id] || effects[code]
    || (tags.includes('plain') ? 'No printed ability. Added effects depend on its source.' : undefined)
  const known = template?.replace(/\{([^|{}]*)\|([^|{}]*)\}/g,
    (_, normal: string, gold: string) => golden ? gold : normal)
  const visible = tags.filter(tag => !['buff', 'summon', 'gold'].includes(tag))
  const fallback = visible.length ? 'Keywords include ' + visible.join(', ') + '. ' : ''
  return Object.freeze({
    id: golden && goldId ? goldId : id, name, golden, tier, tribe, tags, targets: words(races),
    effect: known ?? fallback + 'Exact effect unavailable for this version.',
    partial: !known,
    attack: golden ? goldAttack ?? 2 * attack : attack,
    health: golden ? goldHealth ?? 2 * health : health,
    kind: price < 0 ? 'minion' : 'spell',
    cost: id === 'BG37_238' ? 2 : price < 0 ? 3 : price,
    currency: id === 'BG28_571' || id === 'BG25_520' ? 'health' : 'gold',
  })
}

/** Exact names (including punctuation) or Hearthstone IDs. No nearest-name guesses.
 * Stats are printed defaults only. Never substitute them for observed combat stats.
 */
export function lookupCard(nameOrId: string, version: CardSet = 'standard'): Card | undefined {
  const linked = ids.get(nameOrId)
  const name = key(linked?.name ?? nameOrId)
  const rows = version === 'classic' ? launch : version === 'dragons' ? dragons : version === 'quests' ? quests : standard
  // "Golden Monkey" and an upgraded "Monkey" are distinct cards. IDs resolve
  // both unambiguously. Exact English names take precedence over prefixes.
  const prefix = !linked && name.startsWith('golden ') && !rows.has(name)
  const golden = linked?.golden ?? prefix
  const row = rows.get(prefix ? name.slice(7) : name)
  if (!row || golden && row[6] >= 0) return
  let pair = cache.get(row)
  if (!pair) {
    pair = {}
    cache.set(row, pair)
  }
  return golden ? pair.gold ??= brief(row, true) : pair.plain ??= brief(row, false)
}

/** Discover art may be reused across patches. Only match another print when
 * both base stats differ as a pair. This must never be used on an in-play unit.
 */
export function lookupChoice(name: string, attack?: number, health?: number): Card | undefined {
  const current = lookupCard(name)
  if (!current || attack == null || health == null) return current
  const variant = choices.get(key(current.name))
  if (!variant) return current
  const earlier = brief(variant, current.golden)
  return earlier.attack === attack && earlier.health === health ? earlier : current
}

/** A shop can buff its minions. Only switch prints when the flag also
 * distinguishes the older tier and both printed numbers still match. */
export function lookupShop(name: string, tags: string[], attack?: number, health?: number) {
  const current = lookupCard(name)
  const tiers = tags.filter(tag => /^tier [1-7]$/.test(tag))
  if (current?.kind !== 'minion' || tiers.length !== 1) return current
  const tier = Number(tiers[0].slice(5))
  if (tier === current.tier) return current
  const variant = lookupChoice(name, attack, health)
  return variant?.tier === tier ? variant : current
}

export function cardCatalog(): readonly Card[] {
  return Array.from(standard.values(), row => lookupCard(row[1])!)
}

// A retired card alone is a poor date stamp. Require corroboration from a
// second launch card, and disqualify a frame with a known later card.
const early = new Set(['GVG_062', 'EX1_185', 'GVG_021', 'BGS_023', 'BGS_024', 'BGS_025', 'BGS_031'])
export function cardSet(rows: Rows): CardSet {
  const seen = new Set<string>()
  const dated = new Set<string>()
  let marker = false
  let atLaunch = true, atDragons = true
  // Only a combat pairing can corroborate the Season 2 prints. Neither
  // a single shared portrait nor the size of a buff is version evidence.
  let atQuests = !!rows.warband && !!rows.opponent && !rows.shop && !rows.hand && !rows.choices
  for (const zone of ['warband', 'opponent', 'choices', 'shop', 'hand']) {
    for (const slot of rows[zone] ?? []) {
      if (!slot) continue
      const label = slot.replace(/\s*\[[^\]]*\]$/, '').replace(/\s+[\d?]+\s*\/\s*[\d?]+$/, '')
      const card = lookupCard(label)
      if (!card) continue
      const old = launch.get(key(card.name))
      const dragon = dragons.get(key(card.name))
      if (!old) atLaunch = false
      if (!dragon) atDragons = false
      if (!questPrints.has(card.name)) atQuests = false
      if (!atLaunch && !atDragons && !atQuests) return 'standard'
      // Shop flags date a print independently of stat buffs. A single
      // matching flag or an in-play stat line cannot resolve shared art.
      const tags = zone === 'shop' && /\[([^\]]*)\]$/.exec(slot)?.[1]
      if (tags) {
        const tiers = tags.toLowerCase().split(',').map(t => t.trim()).filter(t => /^tier [1-7]$/.test(t))
        if (tiers.length > 1) return 'standard'
        if (tiers.length) {
          const tier = Number(tiers[0].slice(5))
          if (tier !== old?.[3]) atLaunch = false
          if (tier !== dragon?.[3]) atDragons = false
          if (old && tier !== card.tier && tier !== choices.get(key(card.name))?.[3]) dated.add(old[0])
        }
      }
      // Shielded Minibot is only in our launch Tavern pool. Discover and
      // generated cards can draw from outside the current shop pool.
      if (old && (early.has(old[0]) || zone === 'shop' && old[0] === 'GVG_058')) marker = true
      seen.add(card.name)
    }
  }
  if (atLaunch && (marker && seen.size > 1 || dated.size >= 2 && seen.size >= 3)) return 'classic'
  // Two copies of the same fish do not corroborate each other. Restrict
  // historical effects to the reviewed subset with consistent shop flags.
  if (atDragons && seen.has('Holy Mackerel') && seen.size > 1) return 'dragons'
  if (atQuests && seen.has('Evolving Chromawing') && seen.has('Atramedes') && seen.has('Nether Drake')) return 'quests'
  return 'standard'
}

export function classicBoard(rows: Rows) {
  return cardSet(rows) === 'classic'
}
