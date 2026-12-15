import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Facts, Rows } from '../contracts/modules.ts'
import { analyzeBoard, cardNotes } from './coach.ts'

function advise(rows: Rows, secondsLeft: Facts[string], changes: Facts = {}, question?: string) {
  const facts = { phase: 'recruit', gold: 3, tier: 3, secondsLeft, ...changes }
  const line = analyzeBoard({ facts, rows }, question)!
  assert.ok(line && line.length <= (question ? 2000 : 300))
  return line
}

test('late play recommends one affordable card and suppresses a paid refresh, sale or second purchase', () => {
  const rows = { warband: [null, '? 3/4', '? 2/3', '? 2/2', '? 2/4'], hand: [],
    shop: ['Shielded Minibot 2/2 [divine shield,tier 2]', 'Cobalt Guardian 6/3 [tier 3]',
      'Murloc Warleader 3/3 [tier 2]', 'Old Murk-Eye 6/4 [tier 2]'] }
  assert.match(advise(rows, 4), /^Buy Shielded Minibot for 3 gold and play it with 4s showing.*0 gold left/)
  assert.doesNotMatch(advise(rows, 4, { gold: 2 }), /Buy|Sell|Refresh for/)
  assert.doesNotMatch(advise({ ...rows, hand: Array(10).fill(null) }, 4), /Buy/)
  assert.doesNotMatch(advise(rows, 0), /Buy|Sell|Play|Freeze|Level/)
  for (const seconds of [null, -1, '4', 4.1, 1000]) assert.doesNotMatch(advise(rows, seconds), /showing/)
  assert.match(advise(rows, 4, {}, 'How much time is left?'), /4 seconds at capture/)
  assert.match(advise(rows, null, {}, 'What does the timer say?'), /can’t read/)
})

test('short clocks protect an existing pair even if the merge is affordable', () => {
  const rows = { warband: ['Bonker 4/7', 'Razorfen Geomancer 2/1'], hand: ['Bonker'], shop: ['Bonker 4/7'] }
  const duel = { gold: 2, tier: 6, players: 2 }
  assert.match(advise(rows, 12, duel), /Sell Razorfen Geomancer.*Buy Bonker/)
  for (const gold of [2, 3, 6]) {
    const short = advise(rows, 5, { ...duel, gold })
    assert.match(short, /^Freeze Bonker.*5s.*pulls.*replay/)
    assert.doesNotMatch(short, /Sell|Buy Bonker|Discover/)
  }
  const two = { warband: ['Bonker 4/7'], hand: ['Gold Coin'], shop: ['Bonker 4/7', 'Bonker 4/7'] }
  assert.match(advise(two, 4, { gold: 5 }), /^Freeze Bonker/)
  assert.match(advise({ hand: ['Triple Reward'] }, 4), /Hold Triple Reward.*time to Discover/)
})

test('a short clock still respects evidence of strength, remaining HP and the cost to level', () => {
  const rows = { warband: ['Sewer Rat 3/2'], lobby: ['4', '4', '4'], shop: ['Alleycat'] }
  const pressure = { levelCost: 3, strength: 'strong', players: 4, hp: 28 }
  const line = advise(rows, 4, pressure)
  assert.match(line, /^Level to Tier 4 for 3 gold with 4s showing.*3 of 3.*100%.*strong.*0 gold left/)
  for (const change of [{ strength: 'weak' }, { levelCost: 4 }, { hp: 5 }])
    assert.doesNotMatch(advise(rows, 4, { ...pressure, ...change }), /Level to/)
})

test('a visible Battlecry can justify freezing with no gold when Crowd Favorite is already down', () => {
  const rows = { warband: ['Crowd Favorite 8/8'], hand: [], shop: ['Murloc Tidehunter 2/1'] }
  assert.match(advise(rows, 4, { gold: 0 }), /Freeze Murloc Tidehunter.*Next turn.*Crowd Favorite \+1\/\+1/)
  assert.doesNotMatch(advise({ ...rows, warband: ['? 8/8'] }, 4, { gold: 0 }), /Crowd Favorite|two bodies now/)
})

test('zero gold and an empty hand favor free positioning before a freeze for a later turn', () => {
  const rows = {
    warband: ['Replicating Menace 6/1 [deathrattle]', 'Cobalt Scalebane 5/5 [divine shield]',
      'Unstable Ghoul 1/3 [taunt,deathrattle]', 'Wrath Weaver 1/1'],
    shop: ['Holy Mackerel 8/4', 'Holy Mackerel 8/4', 'Infested Wolf 3/3 [deathrattle,tier 3]',
      'Kalecgos, Arcane Aspect 2/8', 'Imp Gang Boss 2/? [tier 3]', 'Rat Pack 2/2 [deathrattle,tier 2]'],
    hand: [],
  }
  const zero = { gold: 0, tier: 6, hp: 8 }
  const suggestion = advise(rows, 60, zero)
  assert.match(suggestion, /^Move Cobalt Scalebane far left.*Ghoul.*Microbots.*Freeze both Holy Mackerels.*survive.*6 gold/)
  assert.doesNotMatch(suggestion, /spend|triple|Buy /)
  assert.match(advise(rows, 60, zero, 'What order should I use?'), /far left.*enemy’s first hit.*Wrath Weaver/)
  const notes = cardNotes(rows, 'recruit')
  assert.equal(notes.filter(line => /^Shop [12] .*Holy Mackerel.*Cobalt Scalebane/.test(line)).length, 2)
  assert.match(notes.find(line => line.startsWith('Shop 4'))!, /\+1\/\+1.*only visible Dragon.*Battlecry/)
  assert.doesNotMatch(advise({ ...rows, hand: [null] }, 60, zero), /Move Cobalt/)
  assert.doesNotMatch(advise({ ...rows, warband: ['Cobalt Scalebane 5/5'] }, 60, zero), /Freeze both/)
  const split = { warband: ['Holy Mackerel 8/4'], opponent: ['Cobalt Scalebane 5/5 [divine shield]'] }
  assert.doesNotMatch(cardNotes(split, 'combat').join(' '), /losing its shield gives/)
})
