import type { ActivitySnapshot, ModulePlan } from '../contracts/modules.ts'
import { analyzeBoard, combatStrength, cardNotes, slotCard, standings } from './coach.ts'

// Only the matching recipe gets this reader. Its code and reference data
// belong to the host. Importing a module never installs executable code.
export function supportsBoard(plan: ModulePlan) {
  const { fields, rows } = plan.access
  return plan.qualifiedId === 'example.studio.battlegrounds' &&
    plan.document.recipe.reader.kind === 'visual' &&
    ['warband', 'opponent', 'choices', 'shop', 'hand', 'lobby'].every(id => rows.includes(id)) &&
    ['phase', 'players', 'hp', 'opponentHp', 'armor', 'gold', 'tier', 'levelCost', 'refreshCost', 'buyCost',
      'strength', 'turn'].every(id => fields.includes(id))
}

function rivalTiers({ rows, facts }: ActivitySnapshot) {
  const playerCount = typeof facts.players === 'number' ? facts.players : undefined
  const lobby = rows.lobby
  if (!lobby?.length || lobby.length > 7 || playerCount && lobby.length >= playerCount ||
    lobby.some(t => t !== null && !/^[1-7]$/.test(t))) return
  const known = lobby.filter(t => t !== null)
  if (!known.length) return
  const ranks = [...new Set(known)].sort().map(t => {
    const count = known.filter(v => v === t).length
    return 'Tier ' + t + (count > 1 ? ' × ' + count : '')
  })
  const missing = (playerCount ? playerCount - 1 : lobby.length) - known.length
  const summary = standings(typeof facts.tier === 'number' ? facts.tier : undefined, facts.players, lobby)
  return 'Rival tiers seen · ' + ranks.join(', ') + '.'
    + (summary ? ' ' + summary.text : missing ? ' ' + missing + (missing === 1 ? ' tier unknown.' : ' tiers unknown.') : '')
}

// A window can stay selected between matches, and a still review can jump
// straight to a different lobby. A rising survivor count or a turn moving
// backwards breaks continuity even if no end screen was visible.
function currentMatch(snapshot: ActivitySnapshot, recent: readonly ActivitySnapshot[]) {
  let { players, turn } = snapshot.facts
  let start = recent.length
  while (start > 0) {
    const prior = recent[start - 1].facts
    if (prior.phase === 'end'
      || typeof players === 'number' && typeof prior.players === 'number' && prior.players < players
      || typeof turn === 'number' && typeof prior.turn === 'number' && prior.turn > turn) break
    players = prior.players ?? players
    turn = prior.turn ?? turn
    start--
  }
  return recent.slice(start)
}

/** The host supplies only earlier approved observations in this run, oldest first. */
export function boardInsight(snapshot: ActivitySnapshot, recent: readonly ActivitySnapshot[]) {
  const { rows, facts } = snapshot
  const earlier = currentMatch(snapshot, recent)
  // Use the opening combat formation, not the buffed survivors. Don't carry
  // an old comparison across an intervening combat or a new match.
  const last = earlier.findLastIndex(s => s.facts.phase === 'combat')
  const first = earlier.slice(0, last + 1).findLastIndex(s => s.facts.phase !== 'combat') + 1
  const start = last >= 0 ? earlier[first] : undefined
  const previous = earlier.findLastIndex(s => s.rows.warband && s.facts.phase === 'recruit')
  const before = earlier[previous]
  // A start-of-turn Discover may hide the entire board. Carry the preceding
  // Recruit across one fight only if its opener corroborates every identity.
  // Use the unbuffed Recruit stats even when the combat figures changed.
  const crossed = previous < first && last >= 0
  const priorBoard = before?.rows.warband
  const confirmed = !crossed || (
    !earlier.slice(previous + 1, first).some(s => s.facts.phase === 'combat') &&
    priorBoard?.length && priorBoard.length === start?.rows.warband?.length &&
    priorBoard.every((slot, index) => {
      const card = slotCard(slot, false)
      return card && card === slotCard(start.rows.warband![index], false)
    })
  )
  const sameTurn = facts.turn == null || before?.facts.turn == null ||
    Number(facts.turn) === Number(before.facts.turn) + Number(crossed)
  const observation = { rows, facts }
  if (facts.phase === 'recruit' && facts.strength == null && start &&
      (facts.turn == null || start.facts.turn == null || Number(facts.turn) === Number(start.facts.turn) + 1)) {
    const strength = combatStrength(start.rows, 'recruit')
    if (strength) observation.facts = { ...facts, strength }
  }
  const prior = confirmed && sameTurn ? priorBoard : undefined
  const tiers = rivalTiers(snapshot)
  const profile = facts.phase === 'recruit' && !rows.shop && !rows.warband && !rows.hand
    && facts.gold == null && facts.levelCost == null && (tiers || facts.tier != null)
  const explain = (question?: string) => {
    // A normal sidebar doesn't expose all Tavern tiers. A player can supply
    // them for one question without changing the reading or later advice.
    const levels = question && facts.phase === 'recruit' &&
      /\b(?:rival|opponent|lobby) tiers?\s*[:=]?\s*([\d?, ]+)/i.exec(question)
    if (levels && /[\d,]/.test(levels[1])) {
      const entries = levels[1].trim().replace(/(\d)\?$/, '$1').split(/\s*,\s*/)
      if (entries.some(t => !/^[1-7?]$/.test(t)) || entries.length > 7 ||
          typeof facts.players === 'number' && entries.length >= facts.players)
        return 'Enter one Tavern tier per living rival, separated by commas. Use ? for unknown tiers.'
      const lobby = entries.map(t => t === '?' ? null : t)
      const players = facts.players ?? (entries.length === 7 ? 8 : null)
      const answer = analyzeBoard({
        facts: { ...observation.facts, players }, rows: { ...rows, lobby },
      }, 'Should I level?')
      if (answer) return answer + ' Using the rival tiers you supplied.'
    }
    if (question && /\bhow many (?:other )?(?:players|opponents|rivals) (?:are )?(?:left|alive|remain)/i.test(question)) {
      if (typeof facts.players !== 'number') return 'I can’t verify how many players are still in.'
      const total = facts.players
      return total === 1 ? 'Only you remain.' : total + ' players remain, including you. You have ' + (total - 1)
        + (total === 2 ? ' living opponent.' : ' living opponents.')
    }
    if (question && /\b(?:rivals?|opponents?|lobby|others?|everyone else)\b/i.test(question) &&
      /\b(?:tiers?|levels?|higher|above|upgraded)\b/i.test(question) &&
      !/\b(?:should|can|do|shall) (?:we|I)\b/i.test(question)) {
      return tiers ?? 'I can’t see rival Tavern tiers. The numbers next to portraits show placement. '
        + 'For leveling advice in Recruit, enter “Rival tiers” followed by the levels separated by commas.'
    }
    if (profile && (!question || /\b(level|upgrade|tier|gold|buy|shop|what now)\b/i.test(question)))
      return [facts.tier != null && 'You’re on Tavern Tier ' + facts.tier + '.', tiers,
        'Show the full board to compare your gold and upgrade price.'].filter(Boolean).join(' ')
    return analyzeBoard(observation, question, prior)
  }
  return {
    headline: explain(),
    notes: [...(tiers ? [tiers] : []), ...cardNotes(rows, facts.phase, prior)],
    answer: explain,
  }
}
