import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Facts, Rows } from '../contracts/modules.ts'
import { analyzeBoard, cardNotes } from './coach.ts'

function recruit(rows: Rows, facts: Facts = {}, question?: string) {
  return analyzeBoard({ facts: { phase: 'recruit', gold: 0, ...facts }, rows }, question)!
}

const full = ['Deflect-o-Bot', null, null, null, null, null, null]

test('Triple Reward precedes any spending and reads its own printed tier', () => {
  const facts = { gold: 6, levelCost: 4, tier: 3, strength: 'strong' }
  const rows = { hand: [null, 'Triple Reward [tier 2]', 'Gold Coin'], shop: ['Lullabot'] }
  const headline = recruit(rows, facts)
  assert.match(headline, /^Play Triple Reward.*0 gold.*Discover a Tier 2 minion.*6 gold.*Tier 4 costs 4 gold.*leaving 2/)
  assert.doesNotMatch(headline, /Buy |Cast Gold Coin|Level to/)
  assert.ok(headline.length <= 300)
  assert.match(cardNotes(rows, 'recruit').join(' '), /Hand 2 · Triple Reward.*Tier 2.*0 gold/)
  assert.match(recruit(rows, facts, 'What does my Triple Reward do?'), /Hand 2.*Triple Reward.*Tier 2/)
  assert.match(recruit(rows, facts, 'What is in my hand?'), /Slot 1.*unreadable.*2\. Triple Reward.*3\. Gold Coin/)
  const obscured = { hand: ['Triple Reward'], warband: full }
  assert.match(recruit(obscured, { gold: null }), /^Play Triple Reward.*gold is unclear.*seven minions/)
  assert.doesNotMatch(recruit(obscured, facts, 'Hand slot 1?'), /Tier \d/)
})

test('hand-only rewards and coins cannot become shop cards, Tavern spells or inferred tiers', () => {
  const shop = ['Triple Reward', 'Gold Coin']
  const warband = ['Living Azerite']
  assert.doesNotMatch(recruit({ shop, warband }, { gold: 9 }), /Buy |Gold Coin|Triple Reward/)
  assert.doesNotMatch(cardNotes({ hand: shop, warband }, 'recruit').join(' '), /triggers Living Azerite/)
  for (const tag of ['[tier 9]', '[tier 2,3 gold]', '[2 gold]']) {
    const rows = { hand: ['Triple Reward ' + tag, 'Gold Coin ' + tag] }
    assert.doesNotMatch(recruit(rows), /Triple Reward|Gold Coin/)
    assert.deepEqual(cardNotes(rows, 'recruit'), [])
  }
})

test('a held coin bridges the actual visible price without changing the observed counter', () => {
  const rows = { warband: ['Razorfen Geomancer 2/1'], hand: ['Gold Coin'], shop: ['Bonker 4/7'] }
  const suggestion = recruit(rows, { gold: 2 })
  assert.match(suggestion, /^Cast Gold Coin.*2 to 3 gold.*Buy Bonker for 3 gold.*0 gold left/)
  assert.doesNotMatch(suggestion, /Sell/)
  assert.equal(recruit(rows, { gold: 2 }, 'How much gold do I have?'), 'You have 2 gold.')
  assert.match(recruit(rows, {}, 'What does the Gold Coin do?'), /0 gold.*gain 1 gold/)
  assert.match(recruit({ ...rows, shop: ['Cut-rate Crewman'] }, { gold: 1 }), /1 to 2 gold.*Buy Cut-rate Crewman for 2/)
  const spell = { ...rows, shop: ['Defender’s Rites [3 gold]'], hand: ['Gold Coin', 'Gold Coin'] }
  assert.match(recruit(spell, { gold: 1 }), /Cast 2 Gold Coins.*1 to 3 gold.*Buy Defender's Rites/)
  assert.match(recruit(spell, { gold: 2 }), /Cast Gold Coin from hand.*2 to 3 gold/)
  assert.match(recruit({ ...rows, shop: [] }), /^Keep Gold Coin/)
  for (const gold of [0, 1, 3, null]) assert.doesNotMatch(recruit(rows, { gold }), /Cast Gold Coin/)
  assert.doesNotMatch(recruit({ ...rows, warband: full }, { gold: 2 }), /Cast Gold Coin|Buy Bonker/)
})

test('cash in a held coin for a justified level or a triple instead of freezing it', () => {
  const rows = { hand: ['Gold Coin'], warband: ['Bonker'], lobby: ['4', '4', '3'] }
  const facts = { tier: 3, players: 4, strength: 'strong', levelCost: 4, gold: 3 }
  assert.match(recruit(rows, facts), /Cast Gold Coin.*3 to 4 gold.*Level to Tier 4.*2 of 3 opponents/)
  assert.doesNotMatch(recruit(rows, { ...facts, strength: 'weak' }), /Cast Gold Coin|Level to/)
  const triple = { ...rows, hand: ['Bonker', 'Gold Coin'], shop: ['Bonker'] }
  assert.match(recruit(triple, { gold: 2 }), /Cast Gold Coin.*Buy Bonker.*triple/)
})

test('already-owned spells and minions have no repurchase cost, including Health purchases', () => {
  const rows = { hand: ["Defender's Rites [3 gold]"], shop: ["Defender's Rites [3 gold]"], warband: full }
  assert.match(recruit(rows), /Cast Defender's Rites from hand for 0 gold/)
  const notes = cardNotes(rows, 'recruit').join(' ')
  assert.match(notes, /Shop 1.*3 gold.*Hand 1.*0 gold/)
  assert.doesNotMatch(recruit(rows, {}, 'What does my hand slot 1 do?'), /3 gold|uses 2 gold/)
  const health = { hand: ['Hasty Excavation'], shop: ['Bonker'], warband: [] }
  assert.match(recruit(health, { gold: 2 }), /Cast Hasty Excavation.*2 to 3 gold.*Buy Bonker/)
  assert.doesNotMatch(recruit(health, {}, 'What does my hand slot 1 do?'), /Spend 3|uses 3/i)
  assert.match(recruit({ hand: ['Leeching Felhound'], warband: [] }), /Play Leeching Felhound.*0 gold.*no further Health/)
})

test('a full board accepts a held Magnetic card, but reserves an ordinary minion', () => {
  const rows = { hand: ['Bonker', 'Lullabot'], shop: ['Ironhide Direhorn'], warband: full }
  assert.match(recruit(rows), /Magnetize Lullabot.*Deflect-o-Bot.*0 gold/)
  assert.match(recruit({ hand: ['Bonker'], warband: full }), /Keep Bonker.*slot opens/)
  assert.doesNotMatch(recruit({ hand: ['Lullabot'], warband: full.slice(1).concat(null) }), /Magnetize|Play /)
  assert.match(recruit({ hand: ['Bonker'] }), /can’t verify an open board slot/)
  assert.match(recruit({ hand: ['Bonker'], warband: [] }), /Play Bonker from hand/)
  const question = 'What should I play from my hand?'
  assert.match(recruit({ hand: [null, '? 4/4'] }, {}, question), /can’t identify/)
  assert.match(recruit({ hand: [] }, {}, question), /empty/)
})

test('resolve a raised reward first, then keep the shield engine alive to see the Microbots', () => {
  const warband = ['Golden Cobalt Guardian 21/13 [divine shield]', 'Security Rover 3/7',
    null, null, null, 'Lightfang Enforcer 2/2']
  const hand = ['Replicating Menace', 'Triple Reward [tier 5]']
  const shop = ['Shielded Minibot 3/3 [divine shield]', 'Nightmare Amalgam 4/5']
  const advice = recruit({ warband, hand, shop }, { tier: 4, gold: 7, levelCost: 6 })
  assert.match(advice, /^Play Triple Reward.*Tier 5 minion.*7 gold.*6 gold, leaving 1/)
  assert.match(advice, /After Discover.*Replicating Menace on Security Rover.*Microbots.*Golden Cobalt Guardian/)
  assert.doesNotMatch(advice, /Buy |Level to/)
  assert.ok(advice.length <= 300)
  const notes = cardNotes({ warband, hand, shop }, 'recruit').join(' ')
  assert.match(notes, /Lightfang Enforcer.*\+2\/\+2 each/)
  assert.match(notes, /Hand 1.*Magnetizes onto Security Rover.*restore Golden Cobalt Guardian/)
  const after = recruit({ warband, hand: [hand[0]] }, {}, 'What should I play from hand?')
  assert.match(after, /Magnetize Replicating Menace.*Security Rover.*0 gold.*Microbots.*shield/)
  assert.doesNotMatch(recruit({ warband: full, hand: [hand[0]] }), /restore/)
  assert.match(recruit({ warband: ['Deflect-o-Bot', 'Lullabot', 'Annoy-o-Tron 1/2 [taunt]'], hand: [hand[0]] }),
    /onto Annoy-o-Tron.*restore Deflect-o-Bot/)
})

test('Magnetic uses the printed tribes and avoids converting a Golden target a second time', () => {
  const cases = [['Prosthetic Hand', 'Eternal Knight'], ['Technical Element', 'Living Azerite'],
    ['Magtheridon Prime', 'Imp Gang Boss']]
  for (const [magnet, partner] of cases) {
    const warband = [partner, ...full.slice(1)]
    assert.match(recruit({ warband, hand: [magnet] }), new RegExp('Magnetize ' + magnet + '.*onto ' + partner))
    assert.doesNotMatch(recruit({ warband, hand: ['Lullabot'] }), /Magnetize/)
  }
  const warband = ['Golden Lullabot', 'Security Rover', ...full.slice(2)]
  assert.match(recruit({ warband, hand: ['Probius'] }), /onto Security Rover/)
  assert.doesNotMatch(recruit({ warband: [warband[0], ...full.slice(1)], hand: ['Probius'] }), /Magnetize/)
})

test('an obscured board can still show a shop partner for a held minion without claiming an active effect', () => {
  const hand = ['Gold Coin', 'Gold Coin', 'Living Azerite', null, 'Golden Glim Guardian 25/8']
  const shop = ['Whelp Smuggler', 'King Bagurgle', "Defender's Rites [3 gold]"]
  const advice = recruit({ hand, shop }, { gold: null })
  assert.match(advice, /can’t read your gold.*Whelp Smuggler.*two slots open.*Golden Glim Guardian first.*adds 1 Health/)
  assert.doesNotMatch(advice, /Buy |Cast Gold Coin|King Bagurgle/)
  const notes = cardNotes({ hand, shop }, 'recruit').join(' ')
  assert.match(notes, /Shop 3 .*one slot open, play Living Azerite first.*triggers Living Azerite/)
  const crowded = cardNotes({ hand, shop, warband: full.slice(1) }, 'recruit').join(' ')
  assert.doesNotMatch(crowded, /two slots open/)
  assert.match(crowded, /play Living Azerite first/)
  assert.doesNotMatch(recruit({ hand, shop: ['King Bagurgle'] }, { gold: null }), /Best visible fit/)
})

test('a hand minion can avert a sale or stay held for a visible Forager', () => {
  const rows = { warband: ['Razorfen Geomancer 2/1'], hand: ['Bonker'], shop: ['Bonker 4/7'] }
  const advice = recruit(rows, { gold: 2 })
  assert.match(advice, /Play Bonker from hand.*2 gold available/)
  assert.doesNotMatch(advice, /Sell|Buy/)
  assert.doesNotMatch(recruit({ ...rows, hand: [null] }, { gold: 2 }), /Sell/)
  assert.match(recruit({ warband: ['Diremuck Forager'], hand: ['Scourfin'] }), /Keep Scourfin.*Diremuck Forager/)
  assert.match(recruit({ warband: ['Wrath Weaver'], hand: ['Vulgar Homunculus'] }, { hp: 3 }), /Hold.*lethal/)
})

test('a full hand prevents buying, a full board still permits a triple into hand', () => {
  const rows = { warband: full, hand: ['Sewer Rat', 'Sewer Rat'], shop: ['Tavern Dish Banana', 'Sewer Rat'] }
  assert.match(recruit(rows, { gold: 3 }), /Buy Sewer Rat.*triple.*Hold the Golden copy/)
  assert.match(recruit(rows, { gold: 2 }), /Freeze Sewer Rat/)
  const crowded = { ...rows, hand: Array(10).fill(null) }
  assert.match(recruit(crowded, { gold: 5 }), /hand is full/)
  assert.doesNotMatch(recruit(crowded, { gold: 5 }), /Buy /)
})

test('an empty hand and one spare gold justify refreshing only a fully read shop without a match', () => {
  const facts = { tier: 2, gold: 1, levelCost: 6, refreshCost: 1, hp: 38 }
  const warband = ['Unstable Ghoul 1/3 [taunt,deathrattle]', 'Wrath Weaver 1/1']
  const shop = ['Kindly Grandmother 1/1 [deathrattle]', 'Alleycat 1/1',
    'Harvest Golem 2/3 [deathrattle]', 'Harvest Golem 2/3 [deathrattle]']
  const rows = { warband, shop, hand: [] }
  assert.match(recruit(rows, facts), /^Refresh for 1 gold.*hand is empty.*Demon.*Wrath Weaver.*0 gold left.*Tier 3 costs 6/)
  assert.match(recruit({ ...rows, shop: [...shop, 'Unstable Ghoul'] }, facts), /Freeze Unstable Ghoul.*pair/)
  assert.doesNotMatch(recruit({ ...rows, shop: [...shop, null] }, facts), /Refresh for|Check your hand/)
  assert.doesNotMatch(recruit({ warband, shop }, facts), /hand is empty|Refresh for/)
  assert.match(recruit(rows, { ...facts, gold: 0 }), /End the turn.*hand is empty/)
  assert.match(recruit(rows, { ...facts, refreshCost: 0 }), /Refresh for 0 gold.*1 gold left/)
})

test('a gold-only change keeps the visible opening shop even when the lower row is unclear', () => {
  const rows = { hand: [], shop: ['Vulgar Homunculus', 'Alleycat', 'Voidwalker'] }
  const facts = { tier: 1, refreshCost: 1, levelCost: 5, hp: 40 }
  assert.match(recruit(rows, { ...facts, gold: 3 }), /Buy Alleycat for 3 gold/)
  const less = recruit(rows, { ...facts, gold: 2 })
  assert.match(less, /2 gold available.*cheapest safe offer costs 3 gold.*Freeze Alleycat.*two slots.*Tier 2 costs 5/)
  assert.doesNotMatch(less, /Show the shop|Buy |Sell |Refresh for/)
  assert.doesNotMatch(recruit({ ...rows, shop: [null, 'Alleycat'] }, { ...facts, gold: 2 }), /cheapest|Freeze/)
})

test('Sellemental buys a body now and keeps a future sale available on an unclear opening board', () => {
  const facts = { tier: 1, gold: 3, refreshCost: 1, levelCost: 5, hp: 30, armor: 7 }
  const shop = ['Razorfen Geomancer 3/? [tier 1]', 'Wrath Weaver ?/4 [tier 1]',
    'Sellemental 2/2 [tier 1]', 'Recruit a Trainee [2 gold]']
  const rows = { hand: [], shop }
  for (const state of [rows, { ...rows, warband: [] }, { ...rows, warband: [null] }]) {
    const advice = recruit(state, facts)
    assert.match(advice, /^Buy Sellemental for 3 gold.*open slot.*2\/2.*Sell later for 1 gold.*hand space.*replacement Elemental/)
    assert.match(advice, /Tier 2 costs 5 gold.*0 gold left/)
    assert.doesNotMatch(advice, /two bodies|1 gold left|sell now/i)
    assert.ok(advice.length <= 300)
  }
  const notes = cardNotes(rows, 'recruit')
  assert.match(notes.join(' '), /Build fit is unknown.*Shop 3 · Sellemental.*Fit.*open slot.*Sell later for 1 gold/)
  assert.doesNotMatch(recruit(rows, { ...facts, gold: 2 }), /Buy Sellemental|Sell later/)
})

test('Sellemental needs one free slot and selling is optional when copies could merge', () => {
  const facts = { tier: 2, gold: 3 }
  const single = 'Sellemental 3/3 [tier 2]'
  const rows = { shop: [single], hand: [] }
  const options = { ...rows, shop: [single, 'Alleycat'] }
  assert.match(recruit({ ...options, warband: [] }, facts), /^Buy Alleycat.*two bodies/)
  assert.match(recruit({ ...options, warband: full.slice(1) }, facts), /^Buy Sellemental.*open slot.*3\/3.*Sell later/)
  assert.doesNotMatch(recruit({ ...rows, warband: full }, facts), /Buy Sellemental|Sell later/)
  assert.doesNotMatch(recruit({ ...rows, hand: Array<null>(10).fill(null) }, facts), /Buy Sellemental|Sell later/)
  const pair = recruit({ ...rows, warband: [single] }, facts)
  const triple = recruit({ ...rows, warband: [single, single] }, facts)
  assert.match(pair, /makes a pair/)
  assert.match(triple, /completes a triple/)
  assert.doesNotMatch(pair + triple, /Sell later/)
})

test('a sole Dragon makes the required Kalecgos play order clear', () => {
  const notes = cardNotes({ warband: ['Cobalt Scalebane 5/5'], shop: ['Kalecgos, Arcane Aspect 2/8'] }, 'recruit')
  assert.match(notes.join(' '), /Cobalt Scalebane is your only visible Dragon\. Play a Battlecry minion after Kalecgos/)
})

test('token producers need two open slots, including when the first six identities are unknown', () => {
  for (const token of ['Alleycat', 'Murloc Tidehunter']) {
    const hand = [token]
    assert.match(recruit({ hand, warband: full.slice(2) }), /Play .*Battlecry summons/)
    assert.match(recruit({ hand, warband: full.slice(1) }), /Hold .*token won’t fit/)
    assert.match(recruit({ shop: hand, warband: full.slice(1) }, { gold: 3 }), /only one slot.*token won’t fit/)
    assert.doesNotMatch(recruit({ hand, warband: full }), /Play |summons/)
  }
})

test('Discover evaluates held copies and hand effects even with a hidden board', () => {
  const choose = (choices: string[], hand: (string | null)[]) => analyzeBoard({
    facts: { phase: 'choice' }, rows: { choices, hand },
  })!
  const choices = ['Ironhide Direhorn', 'Diremuck Forager']
  const hand = ['Scourfin']
  assert.match(choose(choices, hand), /option 2.*summon a Murloc.*Scourfin.*visible hand/)
  assert.match(cardNotes({ choices, hand }, 'choice').join(' '), /Choices 2.*Fit.*Scourfin/)
  assert.match(choose(choices, [null, 'Gold Coin']), /option 1.*build fit is unknown/)
  assert.match(choose(['Ironhide Direhorn', 'Scourfin'], ['Sewer Rat']), /option 2.*buff a minion.*Sewer Rat/)
  assert.match(choose(['Ironhide Direhorn', 'Sewer Rat'], ['Sewer Rat', 'Sewer Rat']), /option 2.*triple/)
  assert.doesNotMatch(choose(['Ironhide Direhorn', 'Sewer Rat'], ['Golden Sewer Rat', 'Sewer Rat']), /triple/)
})
