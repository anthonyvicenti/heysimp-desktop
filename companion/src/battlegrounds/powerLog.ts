/**
 * Hearthstone Battlegrounds Power.log parser (same official GameState log
 * stream used by Hearthstone Deck Tracker and Firestone).
 *
 * Pure state machine with zero filesystem or network I/O. Only processes
 * `GameState.DebugPrint*` lines (ignoring `PowerTaskList.*` animation replays)
 * and maps entities directly to HeySimp's structured `Candidate` observations.
 */
import type { Candidate, Fact, SourceFrame } from '../contracts/modules.ts'
import { lookupCard } from './cards.ts'
import { formatSlot } from './reader.ts'

interface Entity {
  id: number
  cardId: string
  entityName: string
  tags: Map<string, string>
}

interface PlayerRecord {
  playerId: number
  entityId: number
  name: string
  accountHi: string
  accountLo: string
}

interface ChoiceState {
  id: number
  entityIds: number[]
}

const GAME_STATE = /GameState\.(DebugPrintPower|DebugPrintGame|DebugPrintEntityChoices|SendChoices|DebugPrintEntitiesChosen|DebugPrintSendChoices|DebugPrintChoices)\(\)\s*-\s*(.*)$/
const CREATE_GAME = /^CREATE_GAME\b/
const GAME_ENTITY = /^GameEntity EntityID=(\d+)/
const PLAYER_HEADER = /^Player EntityID=(\d+) PlayerID=(\d+) GameAccountId=\[hi=(\d+) lo=(\d+)\]/
const PLAYER_NAME = /^PlayerID=(\d+),\s*PlayerName=(.+)$/
const FULL_ENTITY_CREATING = /^FULL_ENTITY - Creating ID=(\d+) CardID=([^\s]*)/
const FULL_ENTITY_UPDATING = /^FULL_ENTITY - Updating (.+?) CardID=([^\s]*)/
const SHOW_ENTITY = /^SHOW_ENTITY - Updating Entity=(.+?) CardID=([^\s]*)/
const HIDE_ENTITY = /^HIDE_ENTITY - Entity=(.+?) tag=(\w+) value=(.+)$/
const TAG_CHANGE = /^TAG_CHANGE Entity=(.+?) tag=(\w+) value=(.+)$/
const TAG_LINE = /^tag=(\w+) value=(.+)$/
const CHOICE_HEADER = /^id=(\d+)\s+Player=(.+?)\s+TaskList=/
const CHOICE_ENTITY = /^Entities\[(\d+)\]=(.+)$/
const SEND_CHOICE = /^id=(\d+)\b/

const SHOP_BUTTON_RE = /(?:TechUp|Refresh|Reroll|Freeze|BaconShop_8P_PlayerE|BaconShop_DragBuy|BaconShop_DragSell|_Button$)/i
const TECH_UP_RE = /TechUp/i
const REFRESH_RE = /(?:Refresh|Reroll)/i
const BOB_CARD_RE = /^TB_BaconShop_HERO_PH/i

function parseEntityRef(raw: string): { id?: number; name?: string; cardId?: string; player?: number } {
  const trimmed = raw.trim()
  if (/^\d+$/.test(trimmed)) return { id: Number(trimmed) }
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const idMatch = /\bid=(\d+)\b/.exec(trimmed)
    const nameMatch = /entityName=(.+?)\s+id=\d+/.exec(trimmed)
    const cardMatch = /\bcardId=([^\s\]]*)/.exec(trimmed)
    const playerMatch = /\bplayer=(\d+)\b/.exec(trimmed)
    return {
      id: idMatch ? Number(idMatch[1]) : undefined,
      name: nameMatch ? nameMatch[1].trim() : undefined,
      cardId: cardMatch && cardMatch[1] ? cardMatch[1].trim() : undefined,
      player: playerMatch ? Number(playerMatch[1]) : undefined,
    }
  }
  return { name: trimmed }
}

function cleanTagValue(raw: string): string {
  return raw.replace(/\s+DEF\s+CHANGE\s*$/i, '').trim()
}

function intTag(entity: Entity | undefined, key: string): number | undefined {
  if (!entity) return undefined
  const raw = entity.tags.get(key)
  if (raw === undefined) return undefined
  const n = Number(raw)
  return Number.isFinite(n) ? Math.trunc(n) : undefined
}

function boundedInt(value: number | null | undefined, min: number, max: number): number | null {
  if (value == null || !Number.isFinite(value)) return null
  const n = Math.trunc(value)
  return n >= min && n <= max ? n : null
}

function cleanSlot(value: string | null): string | null {
  if (!value) return null
  const cleaned = value.replace(/\0/g, '').trim()
  if (!cleaned) return null
  return cleaned.length <= 120 ? cleaned : cleaned.slice(0, 120).trim()
}

function boolTag(entity: Entity | undefined, key: string): boolean {
  const raw = entity?.tags.get(key)
  return raw === '1' || raw === 'TRUE' || raw === 'true'
}

function cardName(entity: Entity): string | null {
  if (entity.cardId) {
    const known = lookupCard(entity.cardId)
    if (known) return known.name
  }
  const clean = entity.entityName.trim()
  if (clean && !/^UNKNOWN ENTITY/i.test(clean)) return clean
  if (entity.cardId) return entity.cardId
  return null
}

function minionBadges(entity: Entity): string[] {
  const badges: string[] = []
  if (boolTag(entity, 'PREMIUM')) badges.push('golden')
  if (boolTag(entity, 'TAUNT')) badges.push('taunt')
  if (boolTag(entity, 'DIVINE_SHIELD')) badges.push('divine shield')
  if (boolTag(entity, 'REBORN')) badges.push('reborn')
  if (boolTag(entity, 'VENOMOUS')) badges.push('venomous')
  else if (boolTag(entity, 'POISONOUS')) badges.push('poisonous')
  if (boolTag(entity, 'WINDFURY') || boolTag(entity, 'MEGA_WINDFURY')) badges.push('windfury')
  if (boolTag(entity, 'STEALTH')) badges.push('stealth')
  if (boolTag(entity, 'FROZEN')) badges.push('frozen')
  return badges
}

function formatMinionEntity(entity: Entity): string | null {
  const name = cardName(entity)
  const atk = intTag(entity, 'ATK') ?? null
  const maxHp = intTag(entity, 'HEALTH')
  const dmg = intTag(entity, 'DAMAGE') ?? 0
  const hp = maxHp != null ? Math.max(0, maxHp - dmg) : null
  const badges = minionBadges(entity)
  const slot = formatSlot(name, atk, hp, badges)
  return slot && slot.length <= 120 ? slot : (name ? name.slice(0, 120) : null)
}

function formatSpellOrHandEntity(entity: Entity): string | null {
  const cardType = entity.tags.get('CARDTYPE')
  if (cardType === 'MINION') return formatMinionEntity(entity)
  const name = cardName(entity)
  if (!name) return null
  if (cardType === 'HERO') {
    const armor = intTag(entity, 'ARMOR')
    const label = armor != null && armor > 0 ? `${name} (${armor} armor)` : name
    return label.length <= 120 ? label : name.slice(0, 120)
  }
  const cost = intTag(entity, 'COST')
  const label = cost != null ? `${name} [${cost} gold]` : name
  return label.length <= 120 ? label : name.slice(0, 120)
}

export interface PowerLogReading {
  candidate: Candidate
  extraContext: string
  inBattlegrounds: boolean
}

export class BattlegroundsPowerLogParser {
  private entities = new Map<number, Entity>()
  private players = new Map<number, PlayerRecord>()
  private playerByName = new Map<string, number>()
  private gameEntityId = 1
  private currentEntityId: number | undefined
  private localPlayerId: number | undefined
  private activeChoice: ChoiceState | undefined
  private readingChoice = false
  private inGame = false
  private dirty = false
  private linesProcessed = 0

  reset(): void {
    this.entities.clear()
    this.players.clear()
    this.playerByName.clear()
    this.gameEntityId = 1
    this.currentEntityId = undefined
    this.localPlayerId = undefined
    this.activeChoice = undefined
    this.readingChoice = false
    this.inGame = false
    this.dirty = false
  }

  get processedLines(): number {
    return this.linesProcessed
  }

  get hasGame(): boolean {
    return this.inGame
  }

  consumeDirty(): boolean {
    const was = this.dirty
    this.dirty = false
    return was
  }

  private ensureEntity(id: number, cardId = '', entityName = ''): Entity {
    let entity = this.entities.get(id)
    if (!entity) {
      entity = { id, cardId, entityName, tags: new Map() }
      this.entities.set(id, entity)
    } else {
      if (cardId) entity.cardId = cardId
      if (entityName && !/^UNKNOWN ENTITY/i.test(entityName)) entity.entityName = entityName
    }
    return entity
  }

  private resolveEntityId(raw: string): number | undefined {
    const trimmed = raw.trim()
    if (trimmed === 'GameEntity') return this.gameEntityId
    const ref = parseEntityRef(trimmed)
    if (ref.id != null) {
      if (ref.cardId || ref.name) this.ensureEntity(ref.id, ref.cardId ?? '', ref.name ?? '')
      return ref.id
    }
    if (ref.name) {
      const byName = this.playerByName.get(ref.name)
      if (byName != null) return byName
      for (const player of this.players.values()) {
        if (player.name === ref.name) return player.entityId
      }
      if (/#\d+$/.test(ref.name)) {
        const localId = this.inferLocalPlayer()
        const localRec = localId != null ? this.players.get(localId) : undefined
        if (localRec && (!localRec.name || /^UNKNOWN/i.test(localRec.name))) {
          localRec.name = ref.name
          this.playerByName.set(ref.name, localRec.entityId)
          return localRec.entityId
        }
      }
    }
    return undefined
  }

  private inferLocalPlayer(): number | undefined {
    if (this.localPlayerId != null) return this.localPlayerId
    // Human player has a non-zero GameAccountId; Bob's Tavern is [hi=0 lo=0].
    for (const player of this.players.values()) {
      if (player.accountLo !== '0' || player.accountHi !== '0') {
        this.localPlayerId = player.playerId
        return this.localPlayerId
      }
    }
    // Fallback: whichever controller owns non-Bob hero or hand cards with known CardID.
    for (const entity of this.entities.values()) {
      if (entity.tags.get('ZONE') === 'HAND' && entity.cardId) {
        const ctrl = intTag(entity, 'CONTROLLER')
        if (ctrl != null) {
          this.localPlayerId = ctrl
          return ctrl
        }
      }
    }
    return undefined
  }

  isBattlegroundsGame(): boolean {
    if (!this.inGame) return false
    const game = this.entities.get(this.gameEntityId)
    if (game?.tags.has('BOARD_VISUAL_STATE')) return true
    for (const entity of this.entities.values()) {
      if (entity.tags.has('PLAYER_TECH_LEVEL') || entity.tags.has('BACON_HERO_CAN_BE_DRAFTED')) return true
      if (entity.cardId && (/^(?:TB_BaconShop|BG\d|BGS_)/i.test(entity.cardId))) return true
    }
    return false
  }

  feedLine(rawLine: string): boolean {
    this.linesProcessed++
    const match = GAME_STATE.exec(rawLine)
    if (!match) return false
    const method = match[1]
    const body = match[2].trim()

    if (method === 'DebugPrintGame') {
      const pm = PLAYER_NAME.exec(body)
      if (pm) {
        const playerId = Number(pm[1])
        const name = pm[2].trim()
        const rec = this.players.get(playerId)
        if (rec) {
          rec.name = name
          this.playerByName.set(name, rec.entityId)
        }
      }
      return false
    }

    if (method === 'DebugPrintEntityChoices') {
      const ch = CHOICE_HEADER.exec(body)
      if (ch) {
        const choicePlayer = ch[2].trim()
        const localId = this.inferLocalPlayer()
        const localName = localId != null ? this.players.get(localId)?.name : undefined
        if (localName && choicePlayer && choicePlayer !== localName && !/^\d+$/.test(choicePlayer)) {
          this.readingChoice = false
          return false
        }
        this.activeChoice = { id: Number(ch[1]), entityIds: [] }
        this.readingChoice = true
        this.dirty = true
        return true
      }
      const ce = CHOICE_ENTITY.exec(body)
      if (ce && this.readingChoice && this.activeChoice) {
        const id = this.resolveEntityId(ce[2])
        if (id != null) {
          this.activeChoice.entityIds[Number(ce[1])] = id
          this.dirty = true
          return true
        }
      }
      return false
    }

    if (
      method === 'SendChoices'
      || method === 'DebugPrintEntitiesChosen'
      || method === 'DebugPrintSendChoices'
      || method === 'DebugPrintChoices'
    ) {
      const sc = SEND_CHOICE.exec(body)
      if (sc && this.activeChoice && Number(sc[1]) === this.activeChoice.id) {
        this.activeChoice = undefined
        this.readingChoice = false
        this.dirty = true
        return true
      }
      return false
    }

    // GameState.DebugPrintPower()
    this.readingChoice = false

    if (CREATE_GAME.test(body)) {
      this.reset()
      this.inGame = true
      this.dirty = true
      return true
    }

    const ge = GAME_ENTITY.exec(body)
    if (ge) {
      this.inGame = true
      this.gameEntityId = Number(ge[1])
      this.ensureEntity(this.gameEntityId, '', 'GameEntity')
      this.currentEntityId = this.gameEntityId
      return false
    }

    const pl = PLAYER_HEADER.exec(body)
    if (pl) {
      const entityId = Number(pl[1])
      const playerId = Number(pl[2])
      const accountHi = pl[3]
      const accountLo = pl[4]
      this.ensureEntity(entityId, '', `Player ${playerId}`)
      this.players.set(playerId, { playerId, entityId, name: '', accountHi, accountLo })
      if (accountLo !== '0' || accountHi !== '0') this.localPlayerId = playerId
      this.currentEntityId = entityId
      return false
    }

    const fc = FULL_ENTITY_CREATING.exec(body)
    if (fc) {
      const id = Number(fc[1])
      this.ensureEntity(id, fc[2])
      this.currentEntityId = id
      this.dirty = true
      return true
    }

    const fu = FULL_ENTITY_UPDATING.exec(body)
    if (fu) {
      const ref = parseEntityRef(fu[1])
      if (ref.id != null) {
        this.ensureEntity(ref.id, fu[2] || ref.cardId || '', ref.name ?? '')
        this.currentEntityId = ref.id
        this.dirty = true
        return true
      }
      this.currentEntityId = undefined
      return false
    }

    const se = SHOW_ENTITY.exec(body)
    if (se) {
      const ref = parseEntityRef(se[1])
      if (ref.id != null) {
        this.ensureEntity(ref.id, se[2] || ref.cardId || '', ref.name ?? '')
        this.currentEntityId = ref.id
        this.dirty = true
        return true
      }
      this.currentEntityId = undefined
      return false
    }

    const he = HIDE_ENTITY.exec(body)
    if (he) {
      this.currentEntityId = undefined
      const id = this.resolveEntityId(he[1])
      if (id != null) {
        this.ensureEntity(id).tags.set(he[2], cleanTagValue(he[3]))
        this.dirty = true
        return true
      }
      return false
    }

    const tc = TAG_CHANGE.exec(body)
    if (tc) {
      this.currentEntityId = undefined
      const id = this.resolveEntityId(tc[1])
      const tag = tc[2]
      const value = cleanTagValue(tc[3])
      if (id != null) {
        this.ensureEntity(id).tags.set(tag, value)
        // Clear pending choice once player transitions phase, advances turn, or finishes the match.
        if (id === this.gameEntityId && (tag === 'BOARD_VISUAL_STATE' || tag === 'STATE' || tag === 'TURN')) {
          if (tag === 'TURN' || value === '1' || value === '2' || value === 'COMPLETE') this.activeChoice = undefined
        }
        this.dirty = true
        return true
      }
      return false
    }

    const tl = TAG_LINE.exec(body)
    if (tl && this.currentEntityId != null) {
      const entity = this.entities.get(this.currentEntityId)
      if (entity) {
        entity.tags.set(tl[1], cleanTagValue(tl[2]))
        this.dirty = true
        return true
      }
      return false
    }

    if (body.startsWith('BLOCK_START') || body.startsWith('BLOCK_END')) {
      this.currentEntityId = undefined
    }
    return false
  }

  feedChunk(text: string): boolean {
    let changed = false
    for (const line of text.split(/\r?\n/)) {
      if (line && this.feedLine(line)) changed = true
    }
    return changed
  }

  snapshot(frame: SourceFrame): PowerLogReading | undefined {
    if (!this.isBattlegroundsGame()) return undefined
    const localPlayerId = this.inferLocalPlayer()
    if (localPlayerId == null) return undefined

    const game = this.entities.get(this.gameEntityId)
    const localPlayerRecord = this.players.get(localPlayerId)
    const localPlayerEntity = localPlayerRecord ? this.entities.get(localPlayerRecord.entityId) : undefined

    const state = game?.tags.get('STATE')
    const visualState = intTag(game, 'BOARD_VISUAL_STATE')
    const rawTurn = intTag(game, 'TURN')
    const turn = rawTurn != null && rawTurn > 0 ? Math.max(1, Math.ceil(rawTurn / 2)) : null

    const choiceEntities = (this.activeChoice?.entityIds ?? [])
      .map(id => this.entities.get(id))
      .filter((e): e is Entity => Boolean(e))

    let phase: 'recruit' | 'combat' | 'choice' | 'end'
    if (state === 'COMPLETE') phase = 'end'
    else if (choiceEntities.length > 0) phase = 'choice'
    else if (visualState === 2) phase = 'combat'
    else phase = 'recruit'

    // Local hero & enemy hero
    const localHeroId = intTag(localPlayerEntity, 'HERO_ENTITY')
    const localHero = localHeroId != null
      ? this.entities.get(localHeroId)
      : [...this.entities.values()].find(e =>
          e.tags.get('CARDTYPE') === 'HERO' && e.tags.get('ZONE') === 'PLAY' && intTag(e, 'CONTROLLER') === localPlayerId,
        )

    const enemyHero = [...this.entities.values()].find(e =>
      e.tags.get('CARDTYPE') === 'HERO'
      && e.tags.get('ZONE') === 'PLAY'
      && intTag(e, 'CONTROLLER') !== localPlayerId
      && !BOB_CARD_RE.test(e.cardId),
    )

    const heroHp = localHero ? Math.max(0, (intTag(localHero, 'HEALTH') ?? 0) - (intTag(localHero, 'DAMAGE') ?? 0)) : null
    const heroArmor = localHero ? (intTag(localHero, 'ARMOR') ?? 0) : null
    const opponentHp = phase === 'combat' && enemyHero
      ? Math.max(0, (intTag(enemyHero, 'HEALTH') ?? 0) - (intTag(enemyHero, 'DAMAGE') ?? 0))
      : null

    const resources = intTag(localPlayerEntity, 'RESOURCES')
    const tempResources = intTag(localPlayerEntity, 'TEMP_RESOURCES') ?? 0
    const usedResources = intTag(localPlayerEntity, 'RESOURCES_USED') ?? 0
    const gold = resources != null ? Math.max(0, resources + tempResources - usedResources) : null

    const tier = intTag(localPlayerEntity, 'PLAYER_TECH_LEVEL')
      ?? intTag(localHero, 'PLAYER_TECH_LEVEL')
      ?? null

    // Upgrade & Refresh buttons (exact costs from entities in PLAY)
    let levelCost: number | null = null
    let refreshCost: number | null = null
    let heroPower: Entity | undefined
    const trinkets: string[] = []
    const quests: string[] = []
    const anomalies: string[] = []
    const warbandEntities: Entity[] = []
    const shopEntities: Entity[] = []
    const opponentEntities: Entity[] = []
    const handEntities: Entity[] = []
    const rivalHeroes: Entity[] = []

    for (const entity of this.entities.values()) {
      const zone = entity.tags.get('ZONE')
      const cardType = entity.tags.get('CARDTYPE')
      const ctrl = intTag(entity, 'CONTROLLER')

      if (zone === 'PLAY' && cardType === 'BATTLEGROUND_ANOMALY') {
        const name = cardName(entity)
        if (name) anomalies.push(name)
        continue
      }

      if (ctrl === localPlayerId) {
        if (zone === 'PLAY') {
          if (cardType === 'MINION') warbandEntities.push(entity)
          else if (cardType === 'HERO_POWER') heroPower = entity
          else if (cardType === 'BATTLEGROUND_TRINKET') {
            const name = cardName(entity)
            if (name) trinkets.push(name)
          } else if (cardType === 'BATTLEGROUND_QUEST_REWARD') {
            const name = cardName(entity)
            if (name) quests.push(name)
          } else if (TECH_UP_RE.test(entity.cardId) || TECH_UP_RE.test(entity.entityName)) {
            const c = intTag(entity, 'COST')
            if (c != null) levelCost = c
          } else if (REFRESH_RE.test(entity.cardId) || REFRESH_RE.test(entity.entityName)) {
            const c = intTag(entity, 'COST')
            if (c != null) refreshCost = c
          }
        } else if (zone === 'HAND') {
          if (cardType !== 'ENCHANTMENT') handEntities.push(entity)
        }
      } else if (ctrl != null) {
        if (zone === 'PLAY') {
          if (cardType === 'MINION') {
            if (phase === 'combat') opponentEntities.push(entity)
            else shopEntities.push(entity)
          } else if ((cardType === 'SPELL' || cardType === 'BATTLEGROUND_SPELL') && phase !== 'combat' && !SHOP_BUTTON_RE.test(entity.cardId)) {
            shopEntities.push(entity)
          } else if (TECH_UP_RE.test(entity.cardId) && levelCost == null) {
            const c = intTag(entity, 'COST')
            if (c != null) levelCost = c
          } else if (REFRESH_RE.test(entity.cardId) && refreshCost == null) {
            const c = intTag(entity, 'COST')
            if (c != null) refreshCost = c
          }
        }
        // Lobby rivals (heroes with a leaderboard place, excluding Bob and self)
        if (cardType === 'HERO' && entity.id !== localHero?.id && !BOB_CARD_RE.test(entity.cardId)) {
          const place = intTag(entity, 'PLAYER_LEADERBOARD_PLACE')
          const health = intTag(entity, 'HEALTH') ?? 0
          const dmg = intTag(entity, 'DAMAGE') ?? 0
          if (place != null && place >= 1 && place <= 8 && health - dmg > 0 && zone !== 'GRAVEYARD') {
            rivalHeroes.push(entity)
          }
        }
      }
    }

    const byPos = (a: Entity, b: Entity) => (intTag(a, 'ZONE_POSITION') ?? 99) - (intTag(b, 'ZONE_POSITION') ?? 99)
    warbandEntities.sort(byPos)
    shopEntities.sort(byPos)
    opponentEntities.sort(byPos)
    handEntities.sort(byPos)
    rivalHeroes.sort((a, b) => (intTag(a, 'PLAYER_LEADERBOARD_PLACE') ?? 9) - (intTag(b, 'PLAYER_LEADERBOARD_PLACE') ?? 9))

    const players = rivalHeroes.length > 0 ? Math.min(8, rivalHeroes.length + (heroHp != null && heroHp > 0 ? 1 : 0)) : null

    const rows: Record<string, readonly (string | null)[]> = {}
    if (warbandEntities.length > 0) {
      rows.warband = warbandEntities.slice(0, 7).map(e => cleanSlot(formatMinionEntity(e)))
    }
    if (phase === 'recruit' && shopEntities.length > 0) {
      rows.shop = shopEntities.slice(0, 7).map(e => cleanSlot(formatSpellOrHandEntity(e)))
    }
    if (phase === 'combat' && opponentEntities.length > 0) {
      rows.opponent = opponentEntities.slice(0, 7).map(e => cleanSlot(formatMinionEntity(e)))
    }
    if ((phase === 'recruit' || phase === 'choice') && handEntities.length > 0) {
      rows.hand = handEntities.slice(0, 10).map(e => cleanSlot(formatSpellOrHandEntity(e)))
    }
    if (phase === 'choice' && choiceEntities.length > 0) {
      rows.choices = choiceEntities.slice(0, 6).map(e => cleanSlot(formatSpellOrHandEntity(e)))
    }
    if ((phase === 'recruit' || phase === 'choice') && rivalHeroes.length > 0) {
      const tiers = rivalHeroes.slice(0, 7).map(h => {
        const t = intTag(h, 'PLAYER_TECH_LEVEL')
        return t != null && t >= 1 && t <= 7 ? String(t) : null
      })
      if (tiers.some(t => t !== null)) rows.lobby = tiers
    }

    const facts: Record<string, Fact | null> = {
      phase,
      turn: boundedInt(turn, 1, 999),
      gold: boundedInt(gold, 0, 999),
      tier: boundedInt(tier, 1, 7),
      levelCost: boundedInt(levelCost, 0, 99),
      hp: boundedInt(heroHp, 0, 9999),
      armor: boundedInt(heroArmor, 0, 9999),
      players: boundedInt(players, 1, 8),
      opponentHp: boundedInt(opponentHp, 0, 9999),
      refreshCost: boundedInt(refreshCost, 0, 99),
    }

    const hasSignal = facts.hp != null || facts.gold != null || facts.tier != null
      || warbandEntities.length > 0 || shopEntities.length > 0
      || opponentEntities.length > 0 || choiceEntities.length > 0
      || phase === 'end'
    if (!hasSignal) return undefined

    const extraBits: string[] = []
    if (localHero) {
      const hName = cardName(localHero)
      if (hName) extraBits.push(`Hero: ${hName}`)
    }
    if (heroPower) {
      const hpName = cardName(heroPower)
      const hpCost = intTag(heroPower, 'COST')
      if (hpName) extraBits.push(`Hero Power: ${hpName}${hpCost != null ? ` (${hpCost}g)` : ''}`)
    }
    if (trinkets.length) extraBits.push(`Trinkets: ${trinkets.join(', ')}`)
    if (quests.length) extraBits.push(`Quest: ${quests.join(', ')}`)
    if (anomalies.length) extraBits.push(`Anomaly: ${anomalies.join(', ')}`)

    return {
      candidate: { ...frame, facts, rows },
      extraContext: extraBits.join(' · '),
      inBattlegrounds: true,
    }
  }
}
