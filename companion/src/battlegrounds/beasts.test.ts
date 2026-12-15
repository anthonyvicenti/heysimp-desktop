import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Facts, Rows } from '../contracts/modules.ts'
import { analyzeBoard, cardNotes } from './coach.ts'

// The public two-player endgame. The shop flags date these particular
// prints. The second 10/10 Bear has an ordinary portrait.
const wolf = 'Goldrinn, the Great Wolf'
const facts = { phase: 'recruit', players: 2, gold: 2, tier: 6, hp: 18 }
const warband: (string | null)[] = [
  wolf + ' 10/4 [deathrattle]', 'Golden Kindly Grandmother 12/9 [taunt,deathrattle]', 'Baron Rivendare 1/7',
  'Golden Khadgar 4/4', 'Mama Bear 5/5', 'Mama Bear 10/10',
]
const shop: (string | null)[] = [
  'Psych-o-Tron 3/4 [divine shield,taunt]', 'Voidlord 3/9 [taunt,deathrattle,tier 6]', 'Selfless Hero 2/? [tier 1]',
  'Annoy-o-Module 2/4 [divine shield,taunt,tier 4]', 'Dire Wolf Alpha 2/2 [tier 1]', wolf + ' 4/4 [deathrattle,tier 5]',
]
const rows = { shop, hand: [wolf], warband }

function advise(visible: Rows = {}, changes: Facts = {}, question?: string) {
  const text = analyzeBoard({ facts: { ...facts, ...changes }, rows: { ...rows, ...visible } }, question)!
  assert.ok(text && text.length <= (question ? 2000 : 300))
  return text
}

test('the final two can trade excess copies of a summon for the missing gold', () => {
  const text = advise()
  assert.match(text.split('.')[0], /^Sell Golden Khadgar in slot 4 for 1 gold, buy Goldrinn for 3 gold.*triple far left/)
  assert.ok(text.indexOf('.') <= 104)
  assert.match(text, /Discover next.*Keep both Mama Bears.*refill to 6.*Baron.*2 slots.*Grandmother dies first/)
  assert.match(text, /If time is short, freeze instead.*held Goldrinn/)
  assert.doesNotMatch(text, /seconds|12s|Sell Mama Bear/)
  const swapped = warband.with(3, warband[4]).with(4, warband[3])
  assert.match(advise({ warband: swapped }), /^Sell Golden Khadgar in slot 5/)
  const details = advise({}, {}, 'Should I sell slot 4?')
  assert.match(details, /Golden Goldrinn.*2 gold plus 1.*5 minions.*Discover minion.*6.*Khadgar could still add/)
  assert.match(details, /Golden Goldrinn.*\+8\/\+8.*twice/)
})

test('coins and affordable prices preempt a sale and a full hand blocks buying', () => {
  assert.match(advise({}, { gold: 3 }), /^Buy Goldrinn.*triple.*Play Golden Goldrinn.*0 gold left/)
  assert.match(advise({}, { buyCost: 2 }), /^Buy Goldrinn.*for 2 gold/)
  assert.match(advise({ hand: [wolf, 'Gold Coin'] }), /^Cast Gold Coin.*2 to 3 gold.*Buy Goldrinn/)
  assert.match(advise({ hand: [wolf, 'Triple Reward'] }), /^Play Triple Reward/)
  const full = advise({ hand: [wolf, ...Array(9).fill(null)] })
  assert.match(full, /hand is full/)
  assert.doesNotMatch(full, /Sell|Buy/)
  const blocked: Facts[] = [{ players: 3 }, { players: null }, { tier: 5 }, { tier: null }, { gold: 1 }, { buyCost: 4 }]
  for (const changes of blocked) assert.match(advise({}, changes), /^Freeze Goldrinn/)
  assert.doesNotMatch(advise({}, { gold: null }), /Sell|Buy/)
})

test('a hidden warband leaves a visible hand match without evidence of a third copy', () => {
  const partial = (gold: number | null, hand = [wolf]) =>
    analyzeBoard({ facts: { ...facts, gold }, rows: { hand, shop } })!
  const advice = partial(2)
  assert.match(advice, /^Freeze Goldrinn.*2 of 3 gold.*in hand.*pair, or a triple if another regular copy/)
  assert.doesNotMatch(advice, /Sell|Dire Wolf|open slots|for the triple/)
  assert.match(partial(null), /^Goldrinn.*costs 3 gold.*can’t read your gold/)
  assert.doesNotMatch(partial(2, ['Golden ' + wolf]), /makes a pair/)
  assert.doesNotMatch(partial(3), /Freeze/)
  assert.match(partial(2, [wolf, wolf]), /^Freeze Goldrinn.*for the triple/)
})

test('unknown slots, extra summon sources, buffs and live pairs protect the setup', () => {
  const protectedBoards: Rows[] = [
    { hand: [wolf, null] }, { shop: shop.with(0, null) },
    { warband: warband.with(2, null) }, { warband: warband.with(3, 'Golden Khadgar ?/4') },
    { warband: warband.with(3, 'Golden Khadgar 4/4 [divine shield]') },
    { warband: warband.with(3, 'Golden Khadgar 25/25') },
    { warband: warband.with(1, 'Dire Wolf Alpha 3/5') },
    { warband: warband.with(2, 'Khadgar 2/2') },
    { warband: warband.with(5, 'Savannah Highmane 6/5 [deathrattle]') },
    { warband: warband.slice(0, 5) },
  ]
  for (const visible of protectedBoards) assert.match(advise(visible), /^Freeze Goldrinn/)
  assert.match(advise({ shop: shop.with(0, 'Mama Bear 5/5') }), /^Freeze .*triple/)
  assert.doesNotMatch(advise({ hand: ['Golden ' + wolf] }), /Sell|triple/)
  const full = advise({ warband: [...warband, 'Dire Wolf Alpha 2/2'] })
  assert.doesNotMatch(full, /play the held Goldrinn/)
})

test('the friendly triggers include only relevant partners, including on individual offers', () => {
  const notes = cardNotes(rows, 'recruit')
  const summary = notes.find(n => n.startsWith('Your warband —'))!
  assert.match(summary, /Baron.*Goldrinn.*\+8\/\+8.*2 Mama Bears.*Wolf.*\+10\/\+10.*Golden Khadgar triples.*2 of 6 fit/)
  assert.match(notes.find(n => n.startsWith('Shop 5'))!, /Fit.*2 Mama Bears give Dire Wolf Alpha \+10\/\+10/)
  assert.doesNotMatch(notes.filter(n => /^Shop [1-4]/.test(n)).join(' '), /Goldrinn|Mama Bear|Khadgar/)
  assert.match(advise({}, {}, 'What does Goldrinn do?'), /Beasts \+4\/\+4.*Baron.*\+8\/\+8/)
  assert.match(advise({}, {}, 'What does Khadgar do?'), /2 of 6 fit/)
  assert.doesNotMatch(advise({}, {}, 'What does shop slot 6 do?'), /tier 5/i)
  const independent = cardNotes({ warband: ['Mama Bear', 'Khadgar'], opponent: ['Kindly Grandmother'] }, 'combat')
  assert.doesNotMatch(independent.join(' '), /each Wolf|triples Kindly Grandmother|doubles Kindly Grandmother/)
})

test('a spent Battlecry is a safer sale while a protected or unreadable copy is not', () => {
  const small = ['Razorfen Geomancer 2/1', 'Bonker 4/7']
  const available = { warband: small, hand: ['Bonker'], shop: ['Bonker 4/7'] }
  assert.match(advise(available), /^Sell Razorfen Geomancer.*1 gold.*Buy Bonker for 3.*triple/)
  for (const extra of ['Razorfen Geomancer 2/1', 'Young Murk-Eye 8/5', null]) {
    assert.doesNotMatch(advise({ ...available, warband: [...small, extra] }), /Sell/)
  }
})
