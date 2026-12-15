import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyzeBoard, cardNotes, combatStrength, slotCard } from './coach.ts'

// Visible positions in the supplied early Battlegrounds combat. The image
// reader itself is tested separately so recognition and strategy can regress
// independently.
const combat = {
  facts: { phase: 'combat', players: 3, hp: 13, opponentHp: 1 },
  rows: {
    opponent: [
      'Golden Cobalt Guardian 18/6 [divine shield]', "Sneed's Old Shredder 6/8 [taunt,deathrattle]",
      "Sneed's Old Shredder 6/8 [taunt,deathrattle]", 'Golden Kaboom Bot 4/4 [deathrattle]', 'Golden Micro Machine 40/5',
      'Golden Metaltooth Leaper 7/7',
    ],
    warband: [
      'Voidlord 9/13 [taunt,deathrattle]', 'Zapp Slywick 7/10', 'Golden Siegebreaker 14/20 [taunt]',
      'Annihilan Battlemaster 9/32', "Mal'Ganis 13/9", 'Golden Wrath Weaver 42/42', "Mal'Ganis 13/9",
    ],
  },
}

test('the larger bottom board looks ahead, with both sets of interactions kept independent', () => {
  const line = analyzeBoard(combat)!
  assert.match(line, /You look ahead.*107\/135.*81\/38/)
  assert.match(line, /Your side.*Demons.*Their side.*Cobalt Guardian/)
  assert.match(line, /Your Zapp.*bypass Taunt.*Golden Kaboom Bot at 4 Attack.*Voidlord \+6\/\+4/)
  assert.match(analyzeBoard(combat, 'Who is ahead?')!, /42\/42.*40\/5/)
  assert.doesNotMatch(line, /%|guaranteed|lethal/)
  assert.ok(line.length <= 300)
  assert.equal(combatStrength(combat.rows), 'strong')
  const reversed = { warband: combat.rows.opponent, opponent: combat.rows.warband }
  assert.equal(combatStrength(reversed), 'weak')
  assert.match(analyzeBoard({ ...combat, rows: reversed })!, /They look ahead.*Your side.*Cobalt Guardian.*Their side.*Demons/)
  assert.equal(analyzeBoard(combat), line)
})

test('panel labels all thirteen slots, with independent board links and a conditional matchup', () => {
  const notes = cardNotes(combat.rows, 'combat')
  assert.match(notes[0], /classic.*patch/)
  assert.equal(notes.filter(n => /^(Your warband|Opponent) \d · /.test(n)).length, 13)
  assert.match(notes.find(n => n.startsWith('Your warband —'))!, /If Voidlord dies first.*1 of its 3 Taunts fits.*In Recruit.*Wrath Weaver.*won’t grow/)
  assert.match(notes.find(n => n.startsWith('Opponent —'))!, /Sneed’s.*Mech.*2 Taunts protect 40\/5 Micro Machine.*turn start.*Leaper.*Recruit/)
  assert.ok(notes.some(n => /Opponent 4 · Golden Kaboom Bot.*twice/.test(n)))
  assert.ok(notes.some(n => /Matchup.*Zapp.*Kaboom Bot.*two random 4-damage hits/.test(n)))
  assert.ok(notes.some(n => /Matchup.*42\/42.*40\/5/.test(n)))
  const six = combat.rows.warband.slice(0, 6)
  assert.match(cardNotes({ warband: six }, 'combat').join(' '), /2 of its 3 Taunts fit/)
  assert.doesNotMatch(cardNotes({ warband: six.slice(0, 5) }, 'combat').join(' '), /only \d of its 3 Taunts/)
  const flipped = { warband: combat.rows.opponent, opponent: combat.rows.warband }
  assert.match(cardNotes(flipped, 'combat').join(' '), /Their Zapp Slywick.*Golden Kaboom Bot/)
  for (const rival of ['? 4/5', null, 'Kaboom Bot ?/5']) {
    const rows = { ...combat.rows, opponent: [...combat.rows.opponent.slice(0, 5), rival] }
    assert.doesNotMatch(cardNotes(rows, 'combat').join(' '), /Matchup — Your Zapp/)
  }
})

test('friendly summon, Reborn and shield interactions stay on the correct side', () => {
  const warband = ['Sewer Rat', 'Bird Buddy', 'Deadstomper']
  const opponent = ['Jelly Belly', 'Scarlet Skull', 'Bolvar, Fireblood', '? 8/8 [divine shield]']
  const notes = cardNotes({ warband, opponent }, 'combat')
  const ours = notes.find(n => n.startsWith('Your warband —'))!
  const theirs = notes.find(n => n.startsWith('Opponent —'))!
  assert.match(ours, /Sewer Rat.*Bird Buddy.*Avenge.*Deadstomper/)
  assert.doesNotMatch(ours, /Jelly Belly|Bolvar/)
  assert.match(theirs, /Reborn.*Jelly Belly.*Bolvar.*shield/)
  assert.doesNotMatch(theirs, /Sewer Rat|Bird Buddy/)
})

test('the combat estimate respects visible shields, venom, targeting, and stalemates', () => {
  const opponent = ['? 100/100']
  assert.equal(combatStrength({ opponent, warband: ['? 1/1 [divine shield,venomous]'] }), 'strong')
  assert.equal(combatStrength({ opponent, warband: ['? 1/1 [venomous]'] }), 'even')
  assert.equal(combatStrength({ opponent, warband: ['? 1/1'] }), 'weak')
  assert.equal(combatStrength({ opponent: ['? 0/8'], warband: ['? 0/9'] }), 'even')
  const opposing = ['? 20/2', '? 0/1 [taunt]', '? 20/2']
  assert.equal(combatStrength({ opponent: opposing, warband: ['? 3/4 [cleave]', '? 1/6', '? 1/6', '? 1/6'] }), 'strong')
})

test('missing stats never turn into zeroes, printed values, or strength used to advise leveling', () => {
  const partial = { ...combat, rows: { ...combat.rows, warband: combat.rows.warband.with(0, 'Voidlord ?/13') } }
  assert.equal(combatStrength(partial.rows), undefined)
  assert.match(analyzeBoard(partial)!, /One slot unclear.*98\/122/)
  assert.match(analyzeBoard(partial, 'What does my slot one do?')!, /Voidlord.*\?\/13/i)
  const blurry = { facts: combat.facts, rows: { opponent: [null], warband: ['? 1/?'] } }
  assert.match(analyzeBoard(blurry)!, /can’t call/)
  assert.match(analyzeBoard(blurry, 'Their slot 1?')!, /unreadable/i)
})

test('questions about a board can inspect duplicate, golden and numbered cards or explain each side', () => {
  assert.match(analyzeBoard(combat, 'What does opponent slot four do?')!, /Golden Kaboom Bot/i)
  assert.match(analyzeBoard(combat, 'What does their fourth minion do?')!, /random enemy minion twice/i)
  assert.match(analyzeBoard(combat, 'How much health do their heroes have?')!, /13 HP.*1 HP/i)
  assert.match(analyzeBoard(combat, 'What does Zapp Slywick do?')!, /Zapp.*7\/10/i)
  assert.match(analyzeBoard(combat, 'What does each card do?')!, /5\. Mal'Ganis.*7\. Mal'Ganis.*Their side.*Kaboom Bot/i)
  assert.match(analyzeBoard(combat, 'How do both boards work together?')!, /Your side.*Demons.*Their side.*Cobalt Guardian/)
  assert.match(analyzeBoard(combat, 'Who looks like they are winning?')!, /You look ahead/)
  assert.match(analyzeBoard(combat, 'What is in enemy slot 7?')!, /can’t see/)
  assert.equal(analyzeBoard(combat, 'What was my personal goal?'), undefined)
  assert.equal(analyzeBoard({ facts: { phase: 'end' } }), undefined)
})

test('a friendly Deathrattle justifies Titus without borrowing a trigger from the enemy', () => {
  const rows = { warband: ['Titus Rivendare 1/7'], opponent: ['Sewer Rat 3/2'] }
  const state = { facts: combat.facts, rows }
  assert.doesNotMatch(analyzeBoard(state)!, /Titus Rivendare repeats/)
  const friendly = { ...state, rows: { ...rows, warband: [...rows.warband, 'Sewer Rat 3/2'] } }
  assert.match(analyzeBoard(friendly)!, /Titus Rivendare repeats Sewer Rat/)
})

const choice = {
  facts: { phase: 'choice' },
  rows: { choices: ['Bonker', 'Titus Rivendare', 'Drakkari Enchanter'], warband: ['Sewer Rat'] },
}

test('the same three Discover options give different picks as the warband changes', () => {
  assert.match(analyzeBoard(choice)!, /Take option 2 .*Titus.*Deathrattle.*Bonker.*Drakkari/)
  const changed = { ...choice, rows: { ...choice.rows, warband: ['Lullabot'] } }
  assert.match(analyzeBoard(changed)!, /Take option 3 .*Drakkari.*end-of-turn/)
  const hidden = { ...choice, rows: { choices: choice.rows.choices } }
  assert.match(analyzeBoard(hidden, 'Which should I pick?', ['Sewer Rat'])!, /option 2.*last visible warband/)
  assert.match(analyzeBoard(hidden)!, /build fit is unknown/)
  assert.doesNotMatch(analyzeBoard(changed, undefined, ['Sewer Rat'])!, /last visible warband/)
})

test('an actual Discover trio works with the player’s Mechs, never with other exclusive options', () => {
  const choices = ['Metaltooth Leaper 3/3', 'Shielded Minibot 2/2', 'Scavenging Hyena 2/2']
  const state = { facts: choice.facts, rows: { choices } }
  assert.match(analyzeBoard(state)!, /Shielded Minibot.*Divine Shield.*build fit is unknown/)
  const q = 'How do these choices work together?'
  assert.doesNotMatch(analyzeBoard(state, q)!, /to 1 friendly Mech/)
  assert.match(analyzeBoard(state, q, ['Harvest Golem', 'Micro Machine'])!, /option 1.*\+2 Attack to 2 friendly Mechs/)
  assert.match(analyzeBoard(state, q, ['Sewer Rat'])!, /option 3.*Hyena grows/)
  assert.equal(slotCard('Golden Kaboom Bot ?/4 [deathrattle]', true)?.golden, true)
  assert.equal(slotCard('Golden Touch', false)?.golden, false)
  assert.equal(slotCard('? 4/4', false), undefined)
})

test('the pick preserves unreadable slot positions and explains when it lacks a choice', () => {
  const rows = { choices: [null, 'Cord Puller', null], warband: ['Deflect-o-Bot'] }
  assert.match(analyzeBoard({ ...choice, rows })!, /readable choices.*option 2.*restore Deflect-o-Bot/)
  assert.match(analyzeBoard({ ...choice, rows: { choices: [null, '?'] } })!, /can’t read the choices/)
  assert.ok(analyzeBoard({ ...choice, rows: { choices: Array(16).fill('Golden Titus Rivendare') } })!.length <= 300)
})

test('notes explain every readable candidate against the visible or last known build', () => {
  const choices = ['Metaltooth Leaper 3/3', 'Shielded Minibot 2/2', null, 'Scavenging Hyena 2/2']
  const warband = ['Harvest Golem', 'Micro Machine']
  const hidden = cardNotes({ choices }, 'choice')
  assert.match(hidden[0], /Offline.*patch/)
  assert.match(hidden[1], /Build fit is unknown/)
  assert.doesNotMatch(hidden.join(' '), /Fit —|other Mech partner/)
  const prior = cardNotes({ choices }, 'choice', warband)
  assert.match(prior[1], /last visible warband/)
  assert.match(prior.join(' '), /Last warband 1.*Choices 1.*\+2 Attack to 2 friendly Mechs.*Choices 2.*2 other Mechs.*Choices 4.*no friendly Beast/i)
  const current = cardNotes({ choices, warband: ['Sewer Rat'] }, 'choice', warband).join(' ')
  assert.match(current, /Choices 1.*no friendly Mech.*Choices 4.*Hyena grows/i)
  assert.doesNotMatch(current, /Last warband|2 other Mechs/)
  const rows = { warband, shop: ['Lullabot', 'Scourfin', 'Tavern Dish Banana'], hand: ['Bonker'] }
  assert.match(cardNotes(rows, 'recruit').join(' '), /Shop 1.*magnetizes onto Harvest Golem.*Shop 2.*buff a minion in your hand.*Shop 3.*1 gold.*Hand 1 · Bonker/i)
  assert.deepEqual(cardNotes({}, 'recruit'), [])
})

const recruit = {
  facts: { phase: 'recruit', players: 8, tier: 3, gold: 8, levelCost: 5, hp: 23, armor: 0, strength: 'strong' },
  rows: { warband: ['Brann Bronzebeard'], shop: ['Razorfen Geomancer'], lobby: ['4','4','4','5','4','4','3'] },
}

test('level with a strong board behind six opponents and spend exactly the remaining gold', () => {
  assert.match(analyzeBoard(recruit)!, /Level to Tier 4.*5 gold.*6 of 7 opponents.*strong.*3 gold left.*Buy Razorfen.*Brann/)
  const partial = { ...recruit, rows: { ...recruit.rows, lobby: ['5', '4', null] } }
  assert.match(analyzeBoard(partial)!, /2 of 2 visible opponents/)
  assert.doesNotMatch(analyzeBoard(partial)!, /2 of 7|100%/)
  const bad = { ...recruit, facts: { ...recruit.facts, players: 2 } }
  assert.doesNotMatch(analyzeBoard(bad)!, /opponents/)
})

test('weak combat, low life, and unpayable upgrades change the move', () => {
  for (const overrides of [{ strength: 'weak' }, { hp: 3, gold: 5 }, { levelCost: 9 }]) {
    const line = analyzeBoard({ ...recruit, facts: { ...recruit.facts, ...overrides } })!
    assert.match(line, /^Buy Razorfen/)
    assert.doesNotMatch(line, /Level to/)
  }
  const missing = { ...recruit, facts: { ...recruit.facts, gold: null } }
  assert.match(analyzeBoard(missing)!, /can’t read your gold/)
})

test('triples account for hand, golden copies, the upgrade budget, and freezing', () => {
  const facts = { ...recruit.facts, gold: 5 }
  const rows = { warband: ['Sewer Rat'], hand: ['Sewer Rat'], shop: ['Sewer Rat'] }
  assert.match(analyzeBoard({ facts, rows })!, /Buy Sewer Rat.*triple/)
  assert.match(analyzeBoard({ facts: { ...facts, gold: 2 }, rows })!, /Freeze Sewer Rat.*1 gold short/)
  assert.doesNotMatch(analyzeBoard({ facts, rows: { ...rows, hand: ['Golden Sewer Rat'] } })!, /triple/)
})

test('a full board allows a Magnetic attachment, while paid spells use their own currency', () => {
  const facts = { ...recruit.facts, strength: 'weak', gold: 3 }
  const warband = ['Deflect-o-Bot', null, null, null, null, null, null]
  const status = (shop: string[]) => analyzeBoard({ facts, rows: { warband, shop } })!
  assert.match(status(['Sewer Rat']), /seven slots are full/)
  assert.match(status(['Sewer Rat', 'Lullabot']), /Buy Lullabot.*magnetizes onto Deflect-o-Bot/)
  assert.match(status(['Tavern Dish Banana']), /Buy Tavern Dish Banana for 1 gold.*2 gold left/)
  assert.doesNotMatch(status(['Hasty Excavation']), /Buy Hasty Excavation/)
})

test('the turn, actual prices and a protected pair constrain economic advice', () => {
  const open = { phase: 'recruit', gold: 4, turn: 2, tier: 1, levelCost: 4 }
  assert.match(analyzeBoard({ facts: open, rows: { warband: ['Razorfen Geomancer'] } })!, /Level to Tier 2.*turn two/)
  const facts = { phase: 'recruit', gold: 2, tier: 4 }
  assert.match(analyzeBoard({ facts, rows: { shop: ['Cut-rate Crewman'] } })!, /for 2 gold/)
  const rows = { warband: ['Razorfen Geomancer 2/1'], shop: ['Bonker 4/7'] }
  assert.match(analyzeBoard({ facts, rows })!, /Sell Razorfen.*1 gold.*Buy Bonker.*0 gold left/)
  assert.doesNotMatch(analyzeBoard({ facts, rows: { ...rows, hand: ['Razorfen Geomancer'] } })!, /Sell/)
  assert.match(analyzeBoard({ facts: { ...facts, buyCost: 1 }, rows })!, /Buy Bonker for 1 gold.*1 gold left/)
  const full = { warband: Array(7).fill(null), shop: ['Bonker'] }
  assert.match(analyzeBoard({ facts: { ...facts, gold: 3, refreshCost: 0 }, rows: full })!, /Refresh for 0 gold/)
  assert.doesNotMatch(analyzeBoard({ facts: { ...facts, gold: 3, refreshCost: 1 }, rows: full })!, /Refresh/)
})

test('the first buy values two bodies and warns about damage to the hero', () => {
  const facts = { phase: 'recruit', tier: 1, turn: 1, hp: 40, gold: 3 }
  const risky = 'Vulgar Homunculus'
  for (const token of ['Alleycat', 'Murloc Tidehunter']) {
    const rows = { shop: [risky, token], warband: [] }
    const line = analyzeBoard({ facts, rows })!
    assert.ok(line.startsWith('Buy ' + token))
    assert.match(line, /two bodies.*sell for 1 gold.*Homunculus.*deal 2 to your hero/)
    const crowded = { ...rows, warband: Array(6).fill(null) }
    assert.doesNotMatch(analyzeBoard({ facts, rows: crowded })!, /two bodies/)
  }
  const rows = { shop: [risky] }
  assert.match(analyzeBoard({ facts, rows })!, /Buy Vulgar.*deals 2 to your hero/)
  assert.match(analyzeBoard({ facts: { ...facts, hp: 2 }, rows })!, /Skip Vulgar.*lethal/)
  const repeated = { warband: ['Brann Bronzebeard'], shop: [risky, risky] }
  assert.match(analyzeBoard({ facts: { ...facts, hp: 4 }, rows: repeated })!, /Skip Vulgar.*deals 4/)
})

test('zero gold alone never justifies freezing a poor fit on a full board', () => {
  const facts = { phase: 'recruit', tier: 5, gold: 0 }
  const warband = [...combat.rows.opponent, 'Shielded Minibot 2/2']
  const rows = { shop: ['Ironhide Direhorn 7/7'], warband }
  assert.match(analyzeBoard({ facts, rows })!, /seven slots are full.*Skip Ironhide Direhorn.*unfrozen/)
  assert.doesNotMatch(analyzeBoard({ facts, rows: { ...rows, shop: [...rows.shop, null] } })!, /unfrozen/)
  const combo = { warband: ['Sewer Rat'], shop: ['Titus Rivendare'] }
  assert.match(analyzeBoard({ facts, rows: combo })!, /Freeze Titus.*Sewer Rat/)
})

test('named exceptions to standard prices and triple counts still apply', () => {
  const facts = { phase: 'recruit', gold: 2, buyCost: 3 }
  assert.match(analyzeBoard({ facts, rows: { shop: ['Cut-rate Crewman'] } })!, /Buy Cut-rate Crewman for 2 gold/)
  const rows = { hand: ['First Mate Pip'], shop: ['First Mate Pip'] }
  assert.match(analyzeBoard({ facts, rows })!, /Freeze First Mate Pip for the Golden pair/)
  assert.match(analyzeBoard({ facts: { ...facts, gold: 3 }, rows })!, /two copies make it Golden/)
})

test('a single valid displayed gold price overrides only gold spells in the shop', () => {
  const spell = 'Defender’s Rites'
  const facts = { phase: 'recruit', tier: 4, gold: 2 }
  const state = (name: string, badge: string, gold = 2) => ({
    facts: { ...facts, gold }, rows: { warband: ['Bonker'], shop: [name + ' [' + badge + ']'] },
  })
  const marked = state(spell, '3 gold')
  assert.match(analyzeBoard(marked)!, /costs 3 gold.*1 short/)
  assert.match(analyzeBoard(state(spell, '3 gold', 4))!, /Buy Defender's Rites for 3 gold.*1 gold left/)
  assert.match(cardNotes(marked.rows, 'recruit').join(' '), /Shop 1.*3 gold/)
  assert.match(analyzeBoard(state(spell, '0 gold', 0))!, /Buy Defender's Rites for 0 gold/)
  for (const bad of ['-1 gold', '01 gold', '0.5 gold', '100 gold', '3 gold, 0 gold', '3 gold please', '3 health'])
    assert.match(analyzeBoard(state(spell, bad))!, /Buy Defender's Rites for 2 gold/)
  assert.doesNotMatch(analyzeBoard(state('Hasty Excavation', '0 gold'))!, /Buy Hasty/)
  assert.doesNotMatch(analyzeBoard(state('Bonker', '0 gold'))!, /Buy Bonker/)
  const rows = { warband: ['Living Azerite'], shop: [spell + ' [3 gold]'] }
  assert.match(analyzeBoard({ facts, rows })!, /Freeze Defender's Rites.*Living Azerite.*2 of 3 gold/)
  assert.match(analyzeBoard({ facts: { ...recruit.facts, gold: 7 }, rows: { ...rows, lobby: recruit.rows.lobby } })!,
    /Level to Tier 4.*2 gold left.*Freeze Defender's Rites/)
})

test('named follow-ups use just the visible matching card and its actual partners', () => {
  assert.match(analyzeBoard(combat, 'What goes with Zapp Slywick?')!, /Your side.*lowest-Attack.*Golden Kaboom Bot/)
  assert.match(analyzeBoard(combat, 'What goes with their Cobalt Guardian?')!, /Their side.*Sneed’s.*Mech/)
  assert.match(analyzeBoard(choice, 'What goes with Titus Rivendare?')!, /Choices.*Titus.*Sewer Rat/)
  assert.match(analyzeBoard(choice, 'What pairs with Sewer Rat?')!, /Your side.*Choices 2.*Titus Rivendare/)
  assert.match(analyzeBoard({ ...choice, rows: { choices: choice.rows.choices } }, 'What does option 2 do?')!, /Titus.*Build fit is unknown/)
  assert.equal(analyzeBoard(combat, 'What goes with a green shirt?'), undefined)
})
