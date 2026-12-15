import type { Candidate, ReaderSpec, Rows, SourceFrame } from '../contracts/modules.ts'
import { cardSet, classicBoard, questPrints } from './cards.ts'
import { recruitSeconds } from './countdown.ts'
import { readHand } from './hand.ts'
import { lobbyReader } from './lobby.ts'
import { profileMatch } from './profile-match.ts'
import { profileTier } from './profile.ts'
import { identifyMinion, matchPortrait } from './portrait.ts'
import { readStats, readChoiceStats, readSpellCost, type Bitmap, type StatSlot } from './stats.ts'
import { identifySpell } from './spell.ts'
import { choiceCenters, soloSidebar, tierBadge } from './layout.ts'
import { shopTier } from './shop-tier.ts'
import { readTavern } from './tavern.ts'

const combat = [
  '0001100000000000000000000000000000000',
  '0010110000000000000000110000000000000',
  '0110100011100011111110011110011100110',
  '0110000110110110110110010110000100110',
  '0110000110010010110110010010110100110',
  '0011110110010010110110010010110100110',
  '0001100011100110110110011100111100110',
]

// Use a second landmark when the enemy HP gem is obscured. Never infer a
// combat just because there are two rows (the shop also has two rows).
function combatLabel({ width, height, data }: Bitmap) {
  const scale = height / 823
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -6; dx <= 6; dx++) {
      let matches = 0
      for (let j = 0; j < combat.length; j++) {
        const y = Math.round((370 + dy + j * 2) * scale)
        for (let i = 0; i < combat[j].length; i++) {
          const x = Math.round(width / 2 + (414 + dx + i * 2) * scale)
          const p = (y * width + x) * 4
          const white = Math.min(data[p], data[p + 1], data[p + 2]) > 148
          if (white === (combat[j][i] === '1')) matches++
        }
      }
      if (matches > 211) return true
    }
  }
  return false
}

export function formatSlot(name: string | null, attack?: number | null, health?: number | null, badges: string[] = []) {
  const golden = badges.includes('golden') ? 'Golden ' : ''
  const tags = badges.filter(tag => tag !== 'golden')
  const stats = attack != null || health != null ? ' ' + (attack ?? '?') + '/' + (health ?? '?') : ''
  if (!name && !stats && !badges.length) return null
  return golden + (name ?? '?') + stats + (tags.length ? ' [' + tags.join(',') + ']' : '')
}

/** Detect a flat Windows title bar at the top of a windowed-mode capture (20..64 px). */
export function stripTitleBar(image: Bitmap): Bitmap | undefined {
  const { width, height, data } = image
  if (height < 480 || width < 1.2 * height || data.length !== width * height * 4) return
  const maxBar = Math.min(64, Math.floor(height * 0.08))
  const x0 = Math.floor(width * 0.25)
  const x1 = Math.floor(width * 0.75)
  const step = Math.max(1, Math.floor((x1 - x0) / 48))
  const rowStats = (y: number) => {
    let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0
    for (let x = x0; x < x1; x += step) {
      const p = (y * width + x) * 4
      const b = data[p], g = data[p + 1], r = data[p + 2]
      if (r < minR) minR = r
      if (r > maxR) maxR = r
      if (g < minG) minG = g
      if (g > maxG) maxG = g
      if (b < minB) minB = b
      if (b > maxB) maxB = b
    }
    const spread = Math.max(maxR - minR, maxG - minG, maxB - minB)
    return { spread, r: (minR + maxR) / 2, g: (minG + maxG) / 2, b: (minB + maxB) / 2 }
  }
  const base = rowStats(4)
  if (base.spread > 14) return
  let bar = 0
  for (let y = 1; y < maxBar; y++) {
    const row = rowStats(y)
    const same = row.spread <= 14
      && Math.abs(row.r - base.r) <= 14
      && Math.abs(row.g - base.g) <= 14
      && Math.abs(row.b - base.b) <= 14
    if (same) bar = y + 1
    else if (bar >= 20) break
    else if (y > 6) return
  }
  if (bar < 20 || bar >= maxBar) return
  // Verify the client area right below the bar actually looks like game pixels, not another flat strip.
  let varied = false
  for (let y = bar + 2; y < Math.min(height - 1, bar + 18); y += 3) {
    if (rowStats(y).spread > 20) { varied = true; break }
  }
  if (!varied) return
  const nextHeight = height - bar
  if (nextHeight < 420 || width < 1.2 * nextHeight) return
  return { width, height: nextHeight, data: data.subarray(bar * width * 4) }
}

export function readBoard(frame: SourceFrame, image: Bitmap, spec?: ReaderSpec, notices = lobbyReader()): Candidate | undefined {
  const direct = readBoardDirect(frame, image, spec, notices)
  if (direct) return direct
  const cropped = stripTitleBar(image)
  if (!cropped) return
  return readBoardDirect(frame, cropped, spec, notices)
}

function readBoardDirect(frame: SourceFrame, image: Bitmap, spec?: ReaderSpec, notices = lobbyReader()): Candidate | undefined {
  const { width, height, data } = image
  if (height < 420 || width < 1.2 * height || data.length !== width * height * 4) {
    notices.clear()
    return
  }
  const enabled = (key: string, phase: string) => !spec || spec.rows?.some(r => r.id === key && (!r.when || r.when === phase))
  const sidebar = soloSidebar(image)
  if (sidebar) {
    const panel = profileTier(image, sidebar.centers)
    if (panel) {
      const index = profileMatch(image, sidebar.centers, panel.y)
      const allowed = enabled('lobby', 'recruit')
      if (index == null || !sidebar.living.includes(index) || index !== sidebar.self && !allowed) {
        notices.clear()
        return
      }
      // The frame obscures both rows. A profile's cards, streak, tier and
      // damage log must never turn into a shop, our gold or minion stats.
      const lobby = notices.read(frame, image, allowed ? sidebar : undefined, { index, tier: panel.tier })
      const tier = index === sidebar.self ? panel.tier : null
      return { ...frame, facts: { phase: 'recruit', players: sidebar.players, tier }, rows: lobby ? { lobby } : {} }
    }
  }
  const centers = choiceCenters(image)
  // The opponent's hero-power cost can be close to Refresh. On a
  // confirmed Combat screen it must not change either row's spacing.
  const combatSign = !centers && combatLabel(image)
  const stats = readStats(image, centers ? 'choice' : combatSign ? 'combat' : 'board')
  const { upper, lower, hp, opponentHp, gold } = stats
  const common = { hp: hp ?? null, armor: stats.armor ?? null, gold: gold ?? null, players: sidebar?.players ?? null }
  // Older installed editions restrict hand and lobby to Recruit. A new host
  // must respect that declaration until the module update is reviewed.
  function tavernRows(phase: 'recruit' | 'choice'): Rows {
    const hand = enabled('hand', phase) ? readHand(image) : undefined
    const lobby = notices.read(frame, image, enabled('lobby', phase) ? sidebar : undefined)
    return { ...(hand && { hand }), ...(lobby && { lobby }) }
  }
  if (centers) {
    const offsets = [-.005, 0, .005].flatMap(dx => [-.01, 0, .01].map(dy => [dx * height, dy * height]))
    const choices = centers.map(x => {
      const badge = tierBadge(image, x - height * .101, height * .324, height * .045)
      const { attack, health } = readChoiceStats(image, x)
      if (attack == null && health == null) return null
      const match = matchPortrait(image, x, .403 * height, [.218 * height], offsets, badge)
      const name = match.score > .73 && match.margin > .10 ? match.name : null
      return formatSlot(name, attack, health)
    })
    return { ...frame, facts: { ...common, phase: 'choice' }, rows: { choices, ...tavernRows('choice') } }
  }
  const label = (slot: StatSlot, verified?: ReadonlySet<string>) => {
    const name = slot.tags?.includes('taking damage') ? null : identifyMinion(image, slot, false, verified)
    return formatSlot(name, slot.attack, slot.health, slot.tags)
  }
  // A hit or summon can obscure one formation. Keep the settled side only
  // with both hero health numbers and the Combat label. Omission means
  // unreadable, while [] would assert that the enemy has no minions left.
  const heroes = opponentHp != null && hp != null
  const combatVisible = upper.length && lower.length ? heroes || combatSign
    : heroes && combatSign
      && (upper.length ? upper : lower).some(slot => slot.attack != null && slot.health)
  if (combatVisible) {
    notices.clear()
    let rows: Rows = {
      ...(lower.length && { warband: lower.map(s => label(s)) }),
      ...(upper.length && { opponent: upper.map(s => label(s)) }),
    }
    // Timewarped and original prints may share exactly the same portrait.
    // Retry only those unresolved slots on independently dated boards.
    if (rows.warband && rows.opponent && cardSet(rows) === 'quests') {
      const retry = (slots: StatSlot[], row: Rows[string]) => row.map((name, i) =>
        name && /^(Golden )?\? /.test(name) ? label(slots[i], questPrints) : name)
      rows = { warband: retry(lower, rows.warband), opponent: retry(upper, rows.opponent) }
    }
    return {
      ...frame, facts: { ...common, phase: 'combat', opponentHp: opponentHp ?? null },
      rows,
    }
  }
  const tavern = readTavern(image, stats)
  if (!tavern) {
    notices.clear()
    return
  }
  // The clock is an optional observation added in edition 1.3.0. An older
  // installation keeps its original access and remains usable as-is.
  const seconds = !spec || spec.fields.secondsLeft?.type === 'integer' ? recruitSeconds(image, stats.prices) : undefined
  const printed = new Set<string>()
  const shop = upper.map(slot => {
    if (slot.attack != null || slot.health != null) {
      const badge = tierBadge(image, slot.x, slot.y - .069 * height, .027 * height)
      const tier = shopTier(image, slot)
      const name = identifyMinion(image, slot, badge || tier != null)
      if (tier && name) printed.add(name)
      const tags = tier && name ? [...(slot.tags ?? []), 'tier ' + tier] : slot.tags
      return formatSlot(name, slot.attack, slot.health, tags)
    }
    // A statless slot might be a covered minion. Verify its price coin,
    // Tavern flag and artwork before treating it as a spell.
    const cost = readSpellCost(image, slot)
    const spell = identifySpell(image, slot, cost)
    return spell ? formatSlot(spell, null, null, [cost + ' gold']) : null
  })
  let rows: Rows = {
    ...tavernRows('recruit'),
    ...(lower.length && { warband: lower.map(s => label(s)) }),
    ...(shop.length && { shop }),
  }
  // Never use the projected pair/triple to guess an identity. The initial
  // reading must establish an early card pool on its own. Resolve a shared
  // portrait only against that frame's independently verified shop prints.
  if (printed.size && classicBoard(rows)) {
    if (rows.warband?.some(u => u?.includes('?'))) {
      const warband = rows.warband.map((u, i) => u && /^(Golden )?\? /.test(u) ? label(lower[i], printed) : u)
      rows = { ...rows, warband }
    }
    if (rows.hand?.includes(null)) {
      const hand = readHand(image, printed)
      if (hand) rows = { ...rows, hand }
    }
  }
  return {
    ...frame, facts: {
      ...common, phase: 'recruit', tier: tavern.tier ?? null, gold: tavern.gold ?? common.gold,
      levelCost: tavern.levelCost ?? null, refreshCost: tavern.refreshCost ?? null,
      ...(seconds != null && { secondsLeft: seconds }),
    },
    rows,
  }
}
