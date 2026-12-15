import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Facts, Rows } from '../contracts/modules.ts'
import { analyzeBoard } from './coach.ts'

function advise(rows: Rows, facts: Facts = {}, question?: string) {
  const text = analyzeBoard({ rows, facts: { phase: 'recruit', gold: 3, hp: 20, ...facts } }, question)!
  assert.ok(text && text.length <= 300)
  return text
}

const shop = ['Armor Stash']
const warband = ['Sewer Rat']

test('Armor Stash requires a visible armor gain before the coach recommends it', () => {
  for (const armor of [11, 5, null, -1]) {
    assert.match(advise({ warband, shop }, { armor }), /^Skip Armor Stash.*5/)
    assert.match(advise({ warband, hand: shop }, { armor }, 'What should I play from hand?'), /^Hold Armor Stash/)
  }
  assert.match(advise({ warband, shop }, { armor: 3 }), /^Buy Armor Stash for 3 gold.*from 3 to 5.*0 gold left/)
  assert.match(advise({ warband, shop: ['Armor Stash [2 gold]'] }, { armor: 0 }), /for 2 gold.*from 0 to 5.*1 gold left/)
  assert.match(advise({ warband, shop: [...shop, 'Bonker'] }, { armor: 9 }), /^Buy Bonker/)
})

test('a required tribe must be visible on the correct side before buying, casting or freezing', () => {
  const shop = ['Nimble Wingbeat']
  assert.match(advise({ shop, warband }), /^Skip Nimble Wingbeat.*Dragon/)
  assert.match(advise({ shop, warband: ['Living Azerite', null] }, { gold: 1 }), /^Skip Nimble Wingbeat/)
  assert.match(advise({ shop, warband: ['Nightmare Amalgam'] }), /^Buy Nimble Wingbeat.*Nightmare Amalgam.*Windfury/)
  assert.match(advise({ shop, warband: ['Glim Guardian 1/3', 'Kalecgos, Arcane Aspect 12/10'] }),
    /give Kalecgos, Arcane Aspect \+8 Health and Windfury/)
  assert.match(advise({ hand: shop, warband }), /^Hold Nimble Wingbeat/)
  assert.match(advise({ shop: ['Butchering'], warband }), /^Skip Butchering.*Undead/)
  assert.match(advise({ shop: ['Butchering'], warband: ['Scarlet Skull'] }), /destroy your only visible Undead/)
  assert.match(advise({ shop: ['Butchering'], warband: ['Scarlet Skull', 'Jelly Belly'] }), /^Buy Butchering.*Sacrifice/)
  assert.match(advise({ shop: ['Arcane Absorption'], warband: ['Sellemental'] }), /^Skip Arcane Absorption.*shop minion/)
})

test('shop Pirates and optional tribe bonuses have distinct requirements', () => {
  const shop = ["Marauder's Contract"]
  assert.match(advise({ shop, warband: ['Gift Pilferer'] }), /^Skip Marauder's Contract.*shop/)
  assert.match(advise({ shop: [...shop, 'Gift Pilferer'], warband }, { gold: 2 }), /only shop Pirate, Gift Pilferer/)
  assert.doesNotMatch(advise({ shop: [...shop, 'Gift Pilferer', null], warband }, { gold: 2 }), /only shop Pirate/)
  assert.match(advise({ shop: ['Mighty Dragonbreath'], warband }), /^Buy Mighty Dragonbreath/)
  assert.match(advise({ shop: ['Recruit a Trainee'], warband: [] }), /^Buy Recruit a Trainee/)
})

const facts = { tier: 3, players: 4, levelCost: 5, gold: 4, strength: 'strong' }
const swabbie = 'Deck Swabbie'
const brann = 'Brann Bronzebeard'
const rows = { warband: [brann], hand: [swabbie, 'Gold Coin'], lobby: ['4','4','4'] }

test('a held Deck Swabbie discounts leveling before a coin is spent', () => {
  const line = advise(rows, facts)
  assert.match(line, /^Play Deck Swabbie.*0 gold.*Brann.*from 5 to 3.*Level to Tier 4.*3 gold.*100%.*1 gold left/)
  assert.doesNotMatch(line, /Cast Gold Coin/)
  assert.match(advise({ ...rows, warband }, facts), /from 5 to 4 gold.*Level to Tier 4.*0 gold left/)
  assert.match(advise({ ...rows, warband: ['Golden Brann Bronzebeard'] }, facts), /from 5 to 2 gold.*2 gold left/)
  assert.match(advise({ ...rows, hand: ['Golden Deck Swabbie'] }, facts), /from 5 to 1 gold.*3 gold left/)
  assert.match(advise({ ...rows, hand: ['Gift Pilferer'] }, facts), /from 5 to 4 gold.*0 gold left/)
  assert.match(advise({ ...rows, hand: [swabbie, swabbie] }, facts), /2 copies of Deck Swabbie.*from 5 to 1 gold/)
  assert.match(advise({ ...rows, hand: ['Golden Deck Swabbie'] }, { ...facts, levelCost: 2 }), /from 2 to 0 gold.*4 gold left/)
})

test('a projected discount keeps the original observation intact and preserves triple and slot budgets', () => {
  const triple = { ...rows, warband: [brann, ...warband], hand: [...rows.hand, ...warband], shop: warband }
  const answer = advise(triple, { ...facts, gold: 5 })
  assert.match(answer, /^Play Deck Swabbie.*Cast Gold Coin.*5 to 6.*Tier 4 for 3.*Buy Sewer Rat for 3 gold.*triple.*0 gold after buying/)
  assert.equal(advise(triple, { ...facts, gold: 5 }, 'How much gold?'), 'You have 5 gold.')
  assert.deepEqual(triple.hand, [swabbie, 'Gold Coin', 'Sewer Rat'])
  const six = [brann, 'Sewer Rat', 'Bonker', 'Lullabot', 'Scourfin', 'Jelly Belly']
  const crowded = advise({ ...rows, hand: [swabbie, swabbie], warband: six, shop: ['Titus Rivendare'] }, { ...facts, gold: 6 })
  assert.match(crowded, /from 5 to 3 gold.*3 gold left/)
  assert.doesNotMatch(crowded, /2 copies|Buy Titus/)
  assert.doesNotMatch(advise({ ...rows, warband: [...six, null] }, facts), /upgrade drops|Play Deck Swabbie/)
})

test('spent Battlecries and active discounts never reduce the displayed cost again', () => {
  const deployed = { ...rows, warband: [brann, swabbie, 'Gift Pilferer'], hand: [] }
  assert.doesNotMatch(advise(deployed, facts), /Level to Tier 4|upgrade drops/)
  assert.doesNotMatch(advise({ ...rows, hand: [], shop: [swabbie] }, facts), /upgrade drops/)
  assert.doesNotMatch(advise({ hand: [swabbie] }, facts), /Play Deck Swabbie|upgrade drops/)
  assert.doesNotMatch(advise(rows, { ...facts, levelCost: null }), /upgrade drops|Level to/)
  assert.match(advise({ ...rows, warband: [brann, null] }, facts), /at most 3 gold.*Check the new price/)
  assert.match(advise({ ...rows, hand: [swabbie, 'Triple Reward [tier 4]'] }, facts), /^Play Triple Reward.*Tier 4 costs 5 gold/)
})
