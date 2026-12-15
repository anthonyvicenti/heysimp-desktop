import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ActivitySnapshot } from '../contracts/modules.ts'
import { boardInsight } from './analysis.ts'

const combat: ActivitySnapshot = {
  snapshotId: 'a', revision: 1, facts: { phase: 'combat', turn: 6 },
  rows: { warband: ['? 40/30'], opponent: ['? 3/5'] },
}
const recruit: ActivitySnapshot = {
  snapshotId: 'b', revision: 2, facts: { phase: 'recruit', turn: 7, tier: 3, gold: 5, levelCost: 5, hp: 23 },
  rows: { warband: ['Sewer Rat 3/2'], shop: ['Bonker 2/7'] },
}

test('one readable side can explain its own cards without implying an empty opposing board or a lead', () => {
  const warband = ['? 22/12', 'Glim Guardian 24/6', 'Party Elemental 29/15', 'Living Azerite 15/8', '? 28/16']
  const partial = { ...combat, facts: { ...combat.facts, hp: 30, armor: 14, opponentHp: 9 }, rows: { warband } }
  const info = boardInsight(partial, [])
  assert.match(info.headline!, /Their row is unclear.*5 readable minions total 118\/57/)
  assert.doesNotMatch(info.answer('Who’s winning?')!, /ahead|close|only your side/i)
  assert.match(info.answer('What does my fourth card do?')!, /Living Azerite.*Tavern spell/)
  assert.match(info.answer('How much health does my hero have?')!, /30 HP and 14 armor.*9 HP/)
  assert.match(boardInsight({ ...partial, rows: { opponent: warband } }, []).headline!, /Your row is unclear.*Their 5/)
  assert.match(boardInsight({ ...partial, rows: { warband, opponent: [] } }, []).headline!, /Only your side/)
  assert.doesNotMatch(boardInsight(recruit, [partial]).answer('Level? Rival tiers 5,5,5,5,5,5,5')!, /strong|Level to/)
})

test('Tavern tiers supplied by the player are scoped to one question and checked against living opponents', () => {
  const insight = boardInsight(recruit, [combat])
  assert.doesNotMatch(insight.headline!, /opponents|Level to/)
  const question = 'Should I level? Rival tiers 4,4,4,5,4,4,3.'
  assert.match(insight.answer(question)!, /Level to Tier 4.*6 of 7 opponents.*strong.*0 gold.*supplied/)
  assert.doesNotMatch(insight.answer('Should I level?')!, /opponents|Level to/)
  assert.match(insight.answer('Level? Rival tiers 4,4,?,?')!, /2 of 2 visible opponents/)
  assert.match(insight.answer('Level? Rival tiers 8,8,9')!, /living rival/)
  const onlyThree = boardInsight({ ...recruit, facts: { ...recruit.facts, players: 3 } }, [combat])
  assert.match(onlyThree.answer(question)!, /living rival/)
  const ended = { ...combat, facts: { phase: 'end' } }
  assert.doesNotMatch(boardInsight(recruit, [combat, ended]).answer(question)!, /strong|Level to/)
  assert.doesNotMatch(boardInsight(recruit, [{ ...combat, facts: { phase: 'combat', turn: 4 } }])
    .answer(question)!, /strong|Level to/)
})

test('a choice uses the current turn’s last visible friendly board, never the last combat or earlier game', () => {
  const choice = { snapshotId: 'c', revision: 3, facts: { phase: 'choice', turn: 7 },
    rows: { choices: ['Bonker', 'Titus Rivendare', 'Drakkari Enchanter'] } }
  assert.match(boardInsight(choice, [recruit]).headline!, /Titus.*last visible warband/)
  assert.match(boardInsight(choice, [recruit, combat]).headline!, /build fit is unknown/)
  assert.match(boardInsight({ ...choice, facts: { ...choice.facts, turn: 8 } }, [recruit]).headline!, /build fit is unknown/)
})

test('a new lobby without an end screen cannot inherit a lead or the previous build', () => {
  const next = { ...recruit, facts: { ...recruit.facts, players: 8 } }
  const question = 'Should I level? Rival tiers 4,4,4,5,4,4,3.'
  const old = { ...combat, facts: { ...combat.facts, players: 3 } }
  assert.doesNotMatch(boardInsight(next, [old]).answer(question)!, /strong|Level to/)
  assert.match(boardInsight(next, [{ ...old, facts: { ...old.facts, players: 8 } }]).answer(question)!,
    /Level to Tier 4.*6 of 7 opponents \(86%\).*strong/)

  const choice = { snapshotId: 'c', revision: 3, facts: { phase: 'choice', players: 8 },
    rows: { choices: ['Bonker', 'Titus Rivendare', 'Drakkari Enchanter'] } }
  const profile = { ...choice, facts: { phase: 'recruit' }, rows: {} }
  const last = { ...recruit, facts: { ...recruit.facts, players: 3 } }
  assert.match(boardInsight(choice, [last, profile]).headline!, /build fit is unknown/)
  assert.match(boardInsight({ ...choice, facts: { phase: 'choice', turn: 2 } }, [recruit]).headline!,
    /build fit is unknown/)
})

test('explicit lobby questions separate visible tier evidence, placement and total players', () => {
  const insight = boardInsight({ ...recruit, facts: { ...recruit.facts, players: 8 },
    rows: { ...recruit.rows, lobby: [null, null, '4', '4', '3', null, null] } }, [combat])
  assert.match(insight.answer('What are the rival tiers?')!, /Tier 3, Tier 4 × 2.*2 of 3 visible.*4 tiers unknown/)
  assert.doesNotMatch(insight.answer('How many opponents are above my level?')!, /%|Level to/)
  assert.match(insight.answer('How many players are left?')!, /8 players remain.*7 living opponents/)
  assert.match(insight.answer('Should I level? Rival tiers 4,4,4,5,4,4,3?')!, /Level to Tier 4.*6 of 7 opponents \(86%\)/)
  assert.doesNotMatch(insight.answer('Should I level?')!, /Level to Tier 4|86%/)
  assert.match(boardInsight(recruit, []).answer('Rival tiers?')!, /placement/)
  assert.match(boardInsight(recruit, []).answer('How many players remain?')!, /can’t verify/)
})

test('a profile alone never makes the rival tier our own or triggers a purchase on hidden cards', () => {
  const profile = { ...recruit, facts: { phase: 'recruit', players: 8 },
    rows: { lobby: [null, null, null, null, '2', null, null] } }
  const insight = boardInsight(profile, [combat, recruit])
  assert.match(insight.headline!, /Rival tiers seen.*Tier 2.*6 tiers unknown.*gold and upgrade price/)
  assert.doesNotMatch(insight.answer('Should I level?')!, /You’re on|Level to|Buy |Freeze |%/)
  const own = boardInsight({ ...profile, rows: {}, facts: { ...profile.facts, tier: 4 } }, [])
  assert.match(own.headline!, /You’re on Tavern Tier 4/)
  assert.doesNotMatch(own.headline!, /Rival tiers/)
  const choice = boardInsight({ ...profile, rows: { ...profile.rows, choices: ['Sewer Rat', 'Bonker'] },
    facts: { ...profile.facts, phase: 'choice' } }, [])
  assert.match(choice.headline!, /option/)
  assert.match(choice.notes.join(' '), /Rival tiers seen.*Tier 2/)
})
