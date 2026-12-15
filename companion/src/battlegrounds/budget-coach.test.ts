import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Facts, Rows } from '../contracts/modules.ts'
import { analyzeBoard, cardNotes } from './coach.ts'

function advise(rows: Rows, facts: Facts = {}) {
  const line = analyzeBoard({ rows, facts: { phase: 'recruit', hp: 1, armor: 0, gold: 3, ...facts } })!
  assert.ok(line && line.length <= 300)
  return line
}

const warband = ['Wrath Weaver']
const demon = 'Imp Gang Boss'
const alternative = 'Righteous Protector'

test('a lethal Weaver trigger changes the buy, hand play and Discover pick independently', () => {
  const choices = [demon, alternative]
  assert.match(advise({ warband, shop: choices }), /^Buy Righteous Protector/)
  assert.match(advise({ warband, hand: [demon] }), /^Hold Imp Gang Boss.*deals 1.*lethal/)
  assert.match(advise({ warband, hand: choices }), /^Play Righteous Protector/)
  assert.match(advise({ warband, choices }, { phase: 'choice' }), /^Take option 2 .*Righteous Protector.*lethal/)
  assert.match(advise({ warband, choices: [demon, null] }, { phase: 'choice' }), /option 1.*hold it.*lethal/)
  assert.match(cardNotes({ warband, shop: choices }, 'recruit').join(' '), /Shop 1.*Wrath Weaver.*deals 1/)
})

test('self-damage uses active triggers, printed Battlecries and effective health', () => {
  const shop = [demon]
  assert.match(advise({ warband, shop }, { armor: 1 }), /^Buy Imp Gang Boss.*deals 1/)
  assert.match(advise({ warband, shop }, { armor: null }), /^Skip Imp Gang Boss.*lethal/)
  assert.match(advise({ warband, shop }, { hp: null }), /^Skip Imp Gang Boss.*Check your HP/)
  assert.match(advise({ warband: [...warband, null, ...warband], shop }, { hp: 2 }), /deals 2.*lethal/)
  assert.match(advise({ warband: ['Golden Wrath Weaver'], shop }, { hp: 2 }), /deals 2.*lethal/)
  const classic = ['Golden Wrath Weaver', 'Siegebreaker']
  assert.match(advise({ warband: classic, shop }, { hp: 2 }), /^Buy Imp Gang Boss.*deals 1/)
  const brann = [...warband, 'Brann Bronzebeard']
  assert.match(advise({ warband: brann, shop: ['Vulgar Homunculus'] }, { hp: 5 }), /deals 5.*lethal/)
  assert.match(advise({ warband: brann, hand: ['Keyboard Igniter'] }, { hp: 5 }), /deals 5.*lethal/)
  assert.match(advise({ warband, shop: ['Backstage Security'] }, { hp: 2 }), /deals 2.*lethal/)
  assert.match(advise({ warband, hand: ['Nightmare Amalgam'] }), /^Hold.*lethal/)
})

test('protection must be active and a held Weaver cannot be prescribed as a lethal setup', () => {
  for (const guard of ["Mal'Ganis", 'Soul Rewinder', 'Archimonde']) {
    assert.match(advise({ warband: [...warband, guard], hand: [demon] }), /^Play Imp Gang Boss/)
    assert.doesNotMatch(advise({ warband, hand: [guard], shop: [demon] }), /Buy Imp Gang Boss/)
  }
  const note = cardNotes({ warband: [], hand: warband, shop: [demon] }, 'recruit').join(' ')
  assert.doesNotMatch(note, /play Wrath Weaver first/)
})

test('a repeated Battlecry changes both hero damage and the cost of leveling', () => {
  for (const engine of ['Moira Bronzebeard', 'Timewarped Deios']) {
    const board = [engine]
    assert.match(advise({ warband: board, shop: ['Vulgar Homunculus'] }, { hp: 4 }), /Skip.*deals 4.*lethal/)
    assert.match(advise({ warband: ['Golden ' + engine], hand: ['Vulgar Homunculus'] }, { hp: 6 }), /Hold.*deals 6.*lethal/)
    const line = advise({ warband: board, hand: ['Deck Swabbie'], lobby: ['5','4','4'] }, { ...strong, gold: 4 })
    assert.ok(line.includes(engine))
    assert.match(line, /from 5 to 3.*Level to Tier 4.*1 gold left/)
  }
})

const strong = { hp: 24, tier: 3, levelCost: 5, players: 4, gold: 7, strength: 'strong' }
const rat = 'Sewer Rat'
const shop = [rat, rat]
const triple = { warband: [rat], hand: [rat, 'Gold Coin'], shop: [rat], lobby: ['4', '4', '4'] }

test('a held coin can pay the combined upgrade and triple without double-counting gold', () => {
  const line = advise(triple, strong)
  assert.match(line, /^Cast Gold Coin.*7 to 8 gold.*Tier 4 for 5 gold, leaving 3.*Buy Sewer Rat for 3 gold.*triple.*0 gold after buying.*3 of 3/)
  assert.equal(analyzeBoard({ rows: triple, facts: { phase: 'recruit', ...strong } }, 'How much gold?'), 'You have 7 gold.')
  assert.match(advise(triple, { ...strong, gold: 8 }), /^Level to Tier 4.*Buy Sewer Rat.*0 gold after buying/)
  for (const facts of [{ ...strong, gold: 6 }, { ...strong, hp: 5 }, { ...strong, strength: 'weak' }]) {
    const stay = advise(triple, facts)
    assert.match(stay, /^Buy Sewer Rat.*triple.*Stay/)
    assert.doesNotMatch(stay, /Cast Gold Coin|Level to/)
  }
  assert.doesNotMatch(advise(triple, { ...strong, gold: null }), /Cast|Level to|Buy/)
})

test('Tavern Coin is one gold only after casting from hand and can bridge a real purchase', () => {
  const rows = { warband: shop, shop: [rat], hand: ['Tavern Coin'] }
  assert.match(advise(rows, { gold: 2 }), /^Cast Tavern Coin.*2 to 3 gold.*Buy Sewer Rat.*0 gold left/)
  assert.match(advise({ ...rows, hand: ['Tavern Coin', 'Gold Coin'] }, { gold: 1 }), /Tavern Coin and Gold Coin.*1 to 3 gold/)
  assert.match(advise({ ...rows, hand: [], shop: [rat, 'Tavern Coin'] }, { gold: 2 }), /^Freeze Sewer Rat/)
  assert.doesNotMatch(advise(rows), /Cast Tavern Coin/)
  assert.doesNotMatch(advise(rows, { gold: 1 }), /Cast Tavern Coin/)
  assert.match(advise({ ...rows, hand: Array(9).fill(null).concat('Tavern Coin') }, { gold: 2 }), /^Cast Tavern Coin.*Buy Sewer Rat/)
})

test('a Tavern Coin can trigger Dream Inquisitor while a normal Gold Coin does not', () => {
  const rows = { warband: [...shop, 'Dream Inquisitor'], shop: [rat], hand: ['Tavern Coin'] }
  assert.doesNotMatch(advise(rows, { gold: 2 }), /Cast Tavern Coin|Buy Sewer Rat/)
  assert.match(advise({ ...rows, hand: ['Tavern Coin', 'Gold Coin'] }, { gold: 2 }), /^Cast Gold Coin.*Buy Sewer Rat/)
  assert.match(advise(rows, { hp: 2, gold: 2 }), /^Cast Tavern Coin.*deals 1.*Buy Sewer Rat/)
  const two = { ...rows, hand: ['Tavern Coin', 'Tavern Coin'] }
  assert.doesNotMatch(advise(two, { hp: 2, gold: 1 }), /Cast .*Tavern Coin/)
})

test('one owned copy plus two affordable shop copies protects the entire triple budget', () => {
  const rows = { ...triple, shop, hand: [] }
  const now = advise(rows, { ...strong, gold: 6 })
  assert.match(now, /^Buy two copies of Sewer Rat for 6 gold total.*triple.*Stay at Tier 3.*0 gold left/)
  assert.match(advise(rows, { ...strong, gold: 11 }), /^Level to Tier 4.*Buy two copies.*6 gold.*0 gold after buying/)
  assert.match(advise(rows, { gold: 4, buyCost: 2 }), /Buy two copies.*4 gold total.*0 gold left/)
  assert.match(advise({ warband: ['Cut-rate Crewman'], shop: ['Cut-rate Crewman', 'Cut-rate Crewman'] }, { gold: 4 }),
    /Buy two copies of Cut-rate Crewman for 4 gold total/)
  for (const owned of [[], ['Golden Sewer Rat'], [null]]) {
    assert.doesNotMatch(advise({ warband: owned, shop }, { gold: 6 }), /two copies|triple/)
  }
  for (const other of [null, '? 2/2', 'Golden Sewer Rat']) {
    assert.doesNotMatch(advise({ ...rows, shop: [rat, other] }, { gold: 6 }), /two copies|triple/)
  }
  assert.doesNotMatch(advise(rows, { gold: 5 }), /two copies|triple/)
})

test('the double purchase reserves two hand slots before merging and checks board space after', () => {
  const full = Array(7).fill(null)
  const held = { warband: full, hand: [rat], shop }
  assert.match(advise(held, { gold: 6 }), /Buy two copies.*triple.*Hold the Golden copy/)
  const deployed = { warband: full.with(3, rat), hand: [], shop }
  assert.match(advise(deployed, { gold: 6 }), /Buy two copies.*triple/)
  assert.doesNotMatch(advise(deployed, { gold: 6 }), /Hold the Golden copy/)
  const nine = Array(8).fill(null).concat('Tavern Coin')
  assert.doesNotMatch(advise({ ...deployed, hand: nine }, { gold: 6 }), /Buy two copies/)
  assert.match(advise({ ...deployed, hand: nine }, { gold: 5 }), /^Cast Tavern Coin.*Buy two copies.*0 gold left/)
  assert.match(advise({ ...deployed, hand: nine }, { ...strong, gold: 10 }),
    /^Cast Tavern Coin.*10 to 11 gold.*Tier 4.*Buy two copies.*0 gold after buying/)
  assert.doesNotMatch(advise({ ...deployed, hand: [...nine, null] }, { gold: 5 }), /Buy two copies/)
})
