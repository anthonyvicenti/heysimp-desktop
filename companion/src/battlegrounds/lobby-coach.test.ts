import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Facts, Rows } from '../contracts/modules.ts'
import { analyzeBoard } from './coach.ts'

const facts: Facts = {
  phase: 'recruit', tier: 3, levelCost: 5, gold: 5, players: 8, hp: 20, armor: 0, strength: 'strong',
}
const rows: Rows = {
  warband: ['Brann Bronzebeard'], shop: ['Razorfen Geomancer'], lobby: ['4','4','4','5','4','4','3'],
}

function advice(changes: Facts = {}, visible: Rows = {}) {
  const line = analyzeBoard({ facts: { ...facts, ...changes }, rows: { ...rows, ...visible } })!
  assert.ok(line && line.length <= 300)
  return line
}

test('a complete lobby counts only living rivals and rounds the actual fraction', () => {
  assert.match(advice(), /^Level to Tier 4 now for 5 gold.*6 of 7 opponents \(86%\).*strong last combat.*0 gold left.*Freeze Razorfen/)
  assert.match(advice({ players: 4 }, { lobby: ['4','7','3'] }), /2 of 3 opponents \(67%\)/)
  assert.match(advice({ players: null }), /6 of 7 opponents \(86%\)/)
  assert.match(advice({}, { lobby: Array(7).fill('4') }), /7 of 7 opponents \(100%\)/)
  assert.match(advice({}, { lobby: Array(7).fill('3') }), /^Buy .*0 of 7 opponents \(0%\)/)
})

test('partial tiers need a provable majority for a full-turn upgrade and never get a lobby percentage', () => {
  const partial = advice({}, { lobby: ['4',null,'5','4',null,'6'] })
  assert.match(partial, /^Level to Tier 4.*4 of 4 visible opponents.*3 tiers unknown/)
  assert.doesNotMatch(partial, /%/)
  for (const players of [8, null]) {
    const thin = advice({ players }, { lobby: ['4',null,'5'] })
    assert.match(thin, /^Buy Razorfen.*2 of 2 visible opponents/)
    assert.doesNotMatch(thin, /%|Level to|2 of 7/)
    const hidden = advice({ players }, { lobby: ['4','5'], shop: [] })
    assert.match(hidden, /Hold your 5 gold.*Stay at Tier 3/)
    assert.doesNotMatch(hidden, /Level to|%/)
  }
  assert.doesNotMatch(advice({ players: 4 }, { lobby: ['4','4',null] }), /Level to|%/)
  assert.doesNotMatch(advice({ players: 5 }, { lobby: ['4','4','3','3'] }), /Level to/)
  assert.doesNotMatch(advice({ players: 2 }, { lobby: ['4'] }), /Level to/)
})

test('invalid or impossible evidence cannot justify a level or a percentage', () => {
  for (const players of [0, 1, 2, 7, 8.5, 9, '8']) {
    assert.doesNotMatch(advice({ players }), /Level to|%|opponent/)
  }
  for (const lobby of [[], Array(8).fill('4'), Array(7).fill(null), ['4','5','6','7','8'], ['4','4','4','4','0'],
    ['4','4','4','4','?'], ['4','4','4','4','Tier 4']]) {
    assert.doesNotMatch(advice({}, { lobby }), /Level to|%|opponent/)
  }
  for (const tier of [0, -1, 1.5, 8, null]) assert.doesNotMatch(advice({ tier }), /Level to|%|opponent/)
  for (const tier of [6, 7]) assert.doesNotMatch(advice({ tier, levelCost: 0 }), /Level to/)
})

test('weak combat, low effective health or missing combat evidence favor an immediate buy', () => {
  const cases: Facts[] = [{ strength: 'weak' }, { strength: null }, { strength: 'even' },
    { hp: 5, armor: 5 }, { hp: 8, armor: null }]
  for (const changes of cases) {
    const line = advice(changes)
    assert.match(line, /^Buy Razorfen.*Stay at Tier 3.*leave 0 gold.*2 gold left.*6 of 7 opponents \(86%\)/)
    assert.doesNotMatch(line, /Level to/)
  }
  assert.match(advice({ hp: 5, armor: 6 }), /^Level to Tier 4/)
  assert.match(advice({ strength: 'weak', levelCost: 0 }), /^Level to Tier 4 now for 0 gold.*Buy Razorfen/)
})

test('a blocked upgrade shows the shortage against starting gold and spends only an affordable amount', () => {
  assert.match(advice({ levelCost: 7 }), /^Buy Razorfen.*Tier 4 costs 7 gold. With 5, you’re 2 short.*2 gold left.*86%/)
  for (const levelCost of [null, -1, 2.5, 100]) {
    const line = advice({ levelCost })
    assert.match(line, /^Buy Razorfen.*Tier 4 price is unclear/)
    assert.doesNotMatch(line, /Level to/)
  }
  assert.match(advice({ gold: null }), /can’t read your gold.*Tier 4 costs 5 gold.*86%/)
})

test('the level plus buy plan respects the exact price and gives the final balance', () => {
  assert.match(advice({ gold: 9 }), /^Level to Tier 4.*4 gold left.*Buy Razorfen.*3 gold.*1 gold after buying/)
  assert.match(advice({ gold: 7 }, { shop: ['Cut-rate Crewman'] }), /2 gold left.*Buy Cut-rate Crewman for 2 gold.*0 gold after buying/)
  assert.match(advice({ gold: 7 }, { shop: ["Defender's Rites [3 gold]"] }), /2 gold left/)
  assert.doesNotMatch(advice({ gold: 7 }, { shop: ["Defender's Rites [3 gold]"] }), /Buy Defender/)
  assert.match(advice({ gold: 7, buyCost: 2 }, { lobby: ['4'] }), /^Level to Tier 4.*Buy Razorfen.*2 gold.*0 gold after buying/)
})

test('tier pressure preserves the triple budget and applies a held coin only after casting', () => {
  const triple = { warband: ['Sewer Rat'], hand: ['Sewer Rat'], shop: ['Sewer Rat'] }
  assert.match(advice({}, triple), /^Buy Sewer Rat.*triple.*Stay at Tier 3/)
  assert.match(advice({ gold: 8 }, triple), /^Level to Tier 4.*Buy Sewer Rat.*triple.*0 gold after buying/)
  const hand = ['Gold Coin']
  assert.match(advice({ gold: 4 }, { hand }), /^Cast Gold Coin.*4 to 5 gold.*Level to Tier 4.*86%.*0 gold left/)
  assert.doesNotMatch(advice({ gold: 4 }, { hand, lobby: ['4','4'] }), /Cast Gold Coin|Level to/)
  assert.match(advice({ gold: 2, levelCost: 2, hp: 4 }, { hand }), /Cast Gold Coin.*2 to 3 gold.*Buy Razorfen/)
  assert.match(advice({}, { hand: ['Triple Reward [tier 2]'] }), /^Play Triple Reward/)
})

test('a long printed effect cannot hide the purchase, cost, or lobby evidence', () => {
  const line = advice({ gold: 7, hp: 4 }, { shop: ['Piloted Whirl-O-Tron'] })
  assert.match(line, /^Buy Piloted Whirl-O-Tron for 3 gold.*4 HP.*4 gold left.*6 of 7 opponents \(86%\)/)
})
