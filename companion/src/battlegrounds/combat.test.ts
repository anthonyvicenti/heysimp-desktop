import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boardInsight } from './analysis.ts'
import { lookupCard } from './cards.ts'
import { firstSummon, modelsDeath, project } from './combat.ts'
import { analyzeBoard, cardNotes, combatStrength } from './coach.ts'

function compare(warband: string[], opponent: string[], expected: 'strong' | 'weak' | 'even') {
  const label = warband.join(', ') + ' versus ' + opponent.join(', ')
  const reverse = { strong: 'weak', weak: 'strong', even: 'even' }
  assert.equal(combatStrength({ warband, opponent }), expected, label)
  assert.equal(combatStrength({ warband: opponent, opponent: warband }), reverse[expected], label)
}

test('a hit in progress cannot justify leveling and still gives both sides’ readable totals', () => {
  const rows = { warband: ['? 3/? [taking damage]', 'Rockpool Hunter 3/4', '? 2/? [taking damage]'],
    opponent: ['? 4/0 [taking damage]', 'Dire Wolf Alpha 2/2', '? 3/3', 'Rat Pack 2/2', '? 5/5', '? 2/? [taking damage]'] }
  const line = analyzeBoard({ facts: { phase: 'combat' }, rows })!
  assert.match(line, /hit is still resolving.*1 of your 3.*3\/4.*4 of their 6.*12\/12.*Rockpool Hunter.*Rat Pack/)
  assert.doesNotMatch(line, /ahead|close|winner/)
  for (const health of [null, 1]) {
    const enemy = health ? '? 2/1 [taking damage]' : '? 2/? [taking damage]'
    const active = { warband: ['Zapp Slywick 20/15'], opponent: [enemy] }
    assert.equal(combatStrength(active, 'recruit'), undefined)
    assert.doesNotMatch(cardNotes(active, 'combat').join(' '), /head-on|estimate includes/)
  }
})

test('Holy Mackerel needs another friendly shield to break and cannot shield itself from the triggering hit', () => {
  compare(['? 1/1 [divine shield]', 'Holy Mackerel 8/1'], ['? 5/12'], 'strong')
  compare(['? 1/1 [divine shield]', '? 8/1'], ['? 5/12'], 'weak')
  compare(['Holy Mackerel 8/4 [divine shield]'], ['? 5/17'], 'weak')
  // Ghoul swings first and dies to the Taunt. Its wave breaks a shield
  // and must kill the 1-Health Mackerel before it can receive a shield.
  const enemy = ['Unstable Ghoul 1/1', '? 2/6', '? 0/1', '? 0/1']
  const allies = ['? 1/1 [taunt]', '? 0/1 [divine shield]']
  compare([...allies, 'Holy Mackerel 8/1'], enemy, 'weak')
  compare([...allies, 'Holy Mackerel 8/2'], enemy, 'strong')
  compare(['? 1/1 [divine shield,taunt]', 'Holy Mackerel 8/2'], ['Cave Hydra 2/6', '? 0/1', '? 0/1'], 'weak')
})

test('swapping equally wide boards reverses the same trials even with random targets and summons', () => {
  for (const [warband, opponent] of [
    [['Kaboom Bot 9/2', 'Voidlord 13/8', '? 8/5'], ['Voidlord 3/13', 'Voidlord 6/6', 'Voidlord 8/5']],
    [['Golden Crystalweaver 10/8', 'Shifter Zerus 1/1', 'Gentle Megasaur 14/13'],
      ['Gentle Megasaur 5/4', 'Siegebreaker 10/13 [taunt]', 'Dire Wolf Alpha 2/2']],
  ]) {
    const result = combatStrength({ warband, opponent })
    assert.ok(result)
    compare(warband, opponent, result)
  }
})

test('skipped turns cost no attack and reaching the trial bound never implies a tie', () => {
  compare(['Alleycat 1/1'], ['Cubling 0/49 [taunt]'], 'strong')
  compare(['? 0/1'], ['? 0/999999'], 'even')
  const rows = { warband: ['? 1/999999'], opponent: ['? 1/999999'] }
  assert.equal(combatStrength(rows), undefined)
  assert.match(analyzeBoard({ rows, facts: { phase: 'combat' } })!, /unresolved/)
})

test('Kaboom Bot resolves separate four-damage hits and stops at the last target', () => {
  compare(['Kaboom Bot 2/2'], ['? 2/6'], 'even')
  compare(['Kaboom Bot 2/2'], ['? 2/7'], 'weak')
  compare(['Golden Kaboom Bot 4/4'], ['? 4/12'], 'even')
  compare(['Golden Kaboom Bot 4/4'], ['? 4/13'], 'weak')
  compare(['Golden Kaboom Bot 0/4'], ['? 4/4 [divine shield]'], 'even')
  compare(['Golden Kaboom Bot 4/4'], ['? 4/4'], 'even')
  compare(['Kaboom Bot 2/2', 'Titus Rivendare 0/1'], ['? 2/10'], 'strong')
  compare(['Kaboom Bot 2/2', 'Golden Titus Rivendare 0/1'], ['? 2/14'], 'strong')
  for (const engine of ['Moira Bronzebeard', 'Timewarped Deios']) {
    compare(['Kaboom Bot 2/2', engine + ' 0/1'], ['? 2/10'], 'strong')
    compare(['Kaboom Bot 2/2', 'Golden ' + engine + ' 0/1'], ['? 2/14'], 'strong')
    const notes = cardNotes({ opponent: ['Kaboom Bot 2/2', engine + ' 0/1'] }, 'combat')
    assert.ok(notes.some(s => s.includes(engine + ' repeats Kaboom Bot')))
  }
  compare(['Kaboom Bot 2/2', 'Baron Rivendare 0/1', 'Baron Rivendare 0/1'], ['? 2/11'], 'weak')
})

test('a dying minion frees one slot and only the summons that fit can attack', () => {
  compare(['Voidlord 3/9'], ['? 9/5'], 'strong')
  compare(['Voidlord 3/9'], ['? 9/6'], 'even')
  compare(['Voidlord 3/9'], ['? 9/7'], 'weak')
  compare(['Golden Voidlord 6/18'], ['? 18/10'], 'strong')
  compare(['Golden Voidlord 6/18'], ['? 18/12'], 'even')
  const six = ['Voidlord 3/9', ...Array<string>(5).fill('? 0/1')]
  compare(six, ['? 9/5'], 'strong')
  compare([...six, '? 0/1'], ['? 9/5'], 'weak')
  compare(['Rat Pack 999990/1'], ['? 99/999997'], 'even')
  compare(['Rat Pack 999990/1'], ['? 99/999998'], 'weak')
})

test('printed Mech and Beast summons can turn a loss into a win on either side', () => {
  compare(['? 0/5'], ['? 5/8'], 'weak')
  compare(['Mechano-Egg 0/5'], ['? 5/8'], 'strong')
  compare(['Harvest Golem 2/3', '? 6/3'], ['? 5/10'], 'even')
  compare(['Harvest Golem 2/3', 'Cobalt Guardian 6/3'], ['? 5/10'], 'strong')
  compare(['Harvest Golem 2/3', 'Deflect-o-Bot 6/3'], ['? 5/12'], 'strong')
  compare(['Sewer Rat 3/2', '? 2/2'], ['? 3/8'], 'weak')
  compare(['Sewer Rat 3/2', 'Scavenging Hyena 2/2'], ['? 3/8'], 'strong')
  compare(['Sewer Rat 3/2', 'Mama Bear 0/1'], ['? 9/11'], 'strong')
  const rows = { warband: ['Mechano-Egg 0/5'], opponent: ['? 5/8'] }
  const answer = analyzeBoard({ rows, facts: { phase: 'combat' } })!
  assert.match(answer, /You look ahead.*Mechano-Egg.*8\/8/)
  assert.doesNotMatch(answer, /head-on and survive/)
})

test('Security Rover and Imp Gang Boss summon on actual damage including a final hit, never on a blocked hit', () => {
  for (const [name, attack, total] of [
    ['Security Rover 2/6', 6, 4], ['Golden Security Rover 4/12', 12, 8],
    ['Imp Gang Boss 2/4', 4, 3], ['Golden Imp Gang Boss 4/8', 8, 6],
  ] as const) {
    compare([name], ['? ' + attack + '/' + total], 'even')
    compare([name], ['? ' + attack + '/' + (total + 1)], 'weak')
  }
  compare(['Security Rover 2/6'], ['? 3/8'], 'even')
  compare(['Imp Gang Boss 2/4'], ['? 2/6'], 'even')
  compare(['Security Rover 2/6 [divine shield]'], ['? 6/8'], 'weak')
  compare(['Imp Gang Boss 2/4 [divine shield]'], ['? 4/6'], 'weak')
  compare(['Imp Gang Boss 2/4'], ['Kaboom Bot 0/1'], 'strong')
})

test('a Guard Bot needs room before deaths clear, draws attacks and can recharge a friendly Mech', () => {
  const rover = 'Security Rover 2/6'
  const five = [rover, 'Khadgar 0/1', '? 0/1', '? 0/1', '? 0/1']
  compare(five, ['? 6/6'], 'strong')
  compare([...five, '? 0/1'], ['? 6/6'], 'weak')
  compare([...five, '? 0/1', '? 0/1'], ['? 6/3'], 'weak')
  compare([rover, 'Baron Rivendare 0/1'], ['? 6/6'], 'weak')
  // The guard has Taunt so the 10/2 can never be attacked ahead of it.
  compare([rover, '? 10/2'], ['? 6/9'], 'even')
  compare([rover, '? 6/3'], ['? 6/12'], 'weak')
  compare([rover, 'Cobalt Guardian 6/3'], ['? 6/12'], 'even')
  compare([rover, 'Deflect-o-Bot 6/3'], ['? 6/12'], 'strong')
  // The new Imp gets +2/+2, making it large enough to finish Zapp.
  compare(['Imp Gang Boss 4/6', "Mal'Ganis 9/7"], ['Zapp Slywick 7/7'], 'strong')
})

test('the damage that summons a minion cannot also hit it, but the next wave can', () => {
  compare(['Security Rover 2/6 [taunt]', '? 0/1'], ['Cave Hydra 6/2', '? 0/1', '? 0/1'], 'strong')
  compare(['Unstable Ghoul 1/1', 'Imp Gang Boss 2/1'], ['? 1/2'], 'strong')
  compare(['Imp Gang Boss 2/1'], ['Unstable Ghoul 1/2'], 'even')
})

test('Atramedes blasts only on attack, before retaliation, for a fixed 3 on the target and its neighbors', () => {
  const dragon = 'Atramedes 3/6', spare = '? 0/1'
  compare([dragon, spare, spare], ['? 100/3 [taunt]', '? 1/6'], 'strong')
  compare(['? 6/6', spare], [dragon], 'strong')
  const wide = [dragon, spare, spare, spare]
  compare(wide, ['? 1/3', '? 6/6 [taunt]', '? 1/3'], 'strong')
  compare(wide, ['? 6/6 [taunt]', '? 1/3', '? 1/3'], 'weak')
  compare(['Atramedes 50/6', spare, spare], ['? 6/53 [taunt]', '? 1/4'], 'weak')
  // Two distinct waves let the first consume a shield before the second hits.
  const golden = 'Golden Atramedes 6/12'
  compare([golden, spare, spare], ['? 12/12 [taunt]', '? 1/3 [divine shield]'], 'strong')
  compare([golden, spare], ['? 12/9 [divine shield]'], 'strong')
  compare([golden, spare], ['? 12/10 [divine shield]'], 'weak')
  const rows = { warband: [dragon, spare], opponent: ['? 100/4'] }
  assert.doesNotMatch(cardNotes(rows, 'combat').join(' '), /head-on and survive/)
})

test('Bristleback Knight refreshes only after real damage it survives', () => {
  const knight = 'Bristleback Knight 2/3'
  compare([knight], ['? 2/4'], 'strong')
  compare([knight], ['? 2/6'], 'even')
  compare([knight], ['? 1/9'], 'weak')
  compare([knight], ['? 3/3'], 'weak')
  compare([knight + ' [divine shield]'], ['? 2/8'], 'even')
  // The blast refreshes the Knight's shield before the physical hit.
  compare(['Atramedes 3/6', '? 0/1'], ['Bristleback Knight 6/6'], 'weak')
  compare(['Atramedes 3/6', '? 0/1'], ['? 6/6'], 'strong')
})

test('the old Golden Knight gets four strikes and one refresh, the later print two of each', () => {
  const body = { attack: 0, health: 1, tags: [] }
  const guard = { attack: 0, health: 30, tags: ['taunt'] }
  const dragon = { card: lookupCard('Atramedes'), attack: 3, health: 3, tags: [] }
  for (const version of ['quests', 'standard'] as const) {
    const card = lookupCard('Golden Bristleback Knight', version)
    // Identical visible stats, only the printed version differs. Four
    // attacks can finish the Dragon before it gets to use its blast.
    const lead = { card, attack: 10, health: 3, tags: ['taunt'] }
    assert.equal(project([lead, body, body], [guard, dragon]), version === 'quests' ? 'strong' : 'weak')
    const shield = { card, attack: 2, health: 3, tags: ['divine shield'] }
    assert.equal(project([shield], [{ attack: 1, health: 10, tags: [] }]), version === 'quests' ? 'even' : 'strong')
  }
})

test('the shielded Quilboar fight swings on the opening Dragon and two dying Spawns can help the Hydra', () => {
  const dragons = ['Atramedes 10/12', 'Golden Evolving Chromawing 38/20', 'Golden Nether Drake 14/22',
    'Tarecgosa 8/7', 'Nether Drake 7/9', 'Nether Drake 4/7', 'Whelp Smuggler 2/5']
  const rivals = ['Foe Reaper 4000 10/13', 'Bristleback Knight 10/13 [divine shield]', 'Tough Tusk 8/6 [divine shield]',
    'Golden Thorncaller 8/6 [deathrattle]', 'Golden Prophet of the Boar 6/6', 'Alleycat 4/2', 'Alleycat 3/3']
  compare(dragons, rivals, 'strong')
  compare(['? 10/12', ...dragons.slice(1)], rivals, 'even')
  const next = ['Atramedes 18/18', 'Golden Evolving Chromawing 58/27', 'Golden Tarecgosa 24/19',
    'Golden Nether Drake 22/28', 'Golden Nether Drake 19/22', 'Whelp Smuggler 2/5', 'Whelp Smuggler 2/5']
  const beasts = ["Spawn of N'Zoth 2/2", "Spawn of N'Zoth 3/2 [taunt]", 'Cave Hydra 7/9',
    'Golden Pupbot 16/12 [divine shield,deathrattle]', 'Tavern Tipper 6/10', 'Rat Pack 7/7']
  compare(next, beasts, 'strong')
  assert.equal(combatStrength({ warband: next, opponent: beasts }, 'recruit'), undefined)
  // On a smaller board, two Deathrattles leave a 9/8 Hydra after the
  // splash. A single Deathrattle would leave only 8/7.
  const small = ['Atramedes 7/9 [taunt]', '? 0/1', '? 0/1', '? 0/1']
  compare(small, beasts.slice(0, 3), 'weak')
  compare(small, ['? 2/2', ...beasts.slice(1, 3)], 'strong')
})

test('Khadgar multiplies summons but never damage, and Baron multiplies the underlying Deathrattle', () => {
  const minion = (name: string) => ({ card: lookupCard(name, 'classic')!, tags: [] })
  const allies = ['Baron Rivendare', 'Golden Khadgar', 'Mama Bear', 'Mama Bear', 'Goldrinn, the Great Wolf'].map(minion)
  const source = minion('Golden Kindly Grandmother')
  assert.deepEqual(firstSummon(source, allies), { count: 6, room: 2, attack: 16, health: 14, taunt: false })
  assert.equal(firstSummon(source, allies.filter(u => u.card.name !== 'Khadgar'))?.count, 2)
  compare(['Harvest Golem 2/3', 'Khadgar 0/1'], ['? 3/6'], 'strong')
  compare(['Harvest Golem 2/3', 'Golden Khadgar 0/1'], ['? 3/8'], 'strong')
  compare(['Kaboom Bot 2/2', 'Golden Khadgar 0/1'], ['? 2/7'], 'weak')
})

test('classic Goldrinn buffs surviving friendly Beasts only, with a separate effect for each Baron trigger', () => {
  const name = 'Goldrinn, the Great Wolf'
  assert.equal(modelsDeath(lookupCard(name, 'classic')!), true)
  assert.equal(modelsDeath(lookupCard(name)!), false)
  // A retired marker identifies the old print. Its zero attack keeps the
  // first friendly swing on Goldrinn.
  const marker = 'Cobalt Guardian 0/1'
  compare([name + ' 4/4', 'Alleycat 1/1', marker], ['? 4/9'], 'strong')
  compare([name + ' 4/4', 'Alleycat 1/1', marker], ['? 5/10'], 'weak')
  compare([name + ' 4/4', 'Micro Machine 1/1', marker], ['? 4/9'], 'weak')
  compare(['Golden ' + name + ' 8/8', 'Alleycat 1/1', marker], ['? 8/17'], 'strong')
  compare([name + ' 4/4', 'Alleycat 1/1', marker, 'Baron Rivendare 0/1'], ['? 8/13'], 'strong')
})

test('auras already in the numbers disappear on death and apply once to new bodies', () => {
  compare(["Mal'Ganis 9/7", 'Voidwalker 3/5'], ['? 10/11'], 'weak')
  compare(["Mal'Ganis 9/7", 'Voidwalker 3/5'], ['? 10/10'], 'even')
  compare(['Siegebreaker 5/8', 'Voidwalker 2/3'], ['? 9/7'], 'weak')
  compare(['Golden Siegebreaker 10/16', 'Voidwalker 3/3'], ['? 16/11'], 'even')
  const rows = {
    warband: ['Voidlord 9/13', 'Golden Siegebreaker 14/20', "Mal'Ganis 13/9", "Mal'Ganis 13/9",
      '? 2/2', '? 4/4', '? 5/5'],
    opponent: ['Voidlord 3/9', 'Titus Rivendare 1/7'],
  }
  const notes = cardNotes(rows, 'combat')
  assert.match(notes.find(n => n.startsWith('Your warband —'))!, /only 1 of its 3 Taunts fits.*7\/7/)
  assert.match(notes.find(n => n.startsWith('Opponent —'))!, /6 1\/3 Taunts/)
})

test('chained deaths, retaliation, shield grants, team buffs and direct destruction resolve before the next attack', () => {
  compare(['Unstable Ghoul 1/3', 'Kaboom Bot 0/1'], ['? 5/6'], 'even')
  compare(['Unstable Ghoul 1/3', 'Kaboom Bot 0/1'], ['? 5/7'], 'weak')
  compare(['Golden Tunnel Blaster 6/8'], ['? 8/12'], 'even')
  compare(['Leeroy the Reckless 6/2'], ['? 100/100 [divine shield]'], 'even')
  compare(['Selfless Hero 2/1', '? 2/2'], ['? 5/4'], 'strong')
  compare(["Spawn of N'Zoth 2/1", '? 2/2'], ['? 2/5'], 'strong')
  compare(['? 10/6 [windfury]'], ['Mechano-Egg 0/5'], 'even')
  // Mechano-Egg has no attack and the Robosaur is the next target even though
  // no other enemy was alive when the first Windfury strike landed.
  compare(['? 10/9 [windfury]'], ['Mechano-Egg 0/5'], 'strong')
})

test('unsupported summons stay uncertain and cannot justify spending a turn on leveling', () => {
  const combat = { snapshotId: 'c', revision: 1, facts: { phase: 'combat', turn: 5 },
    rows: { warband: ['? 8/8'], opponent: ["Sneed's Old Shredder 6/8"] } }
  const recruit = { snapshotId: 'r', revision: 2,
    facts: { phase: 'recruit', turn: 6, hp: 26, tier: 3, gold: 5, levelCost: 5, players: 8 },
    rows: { shop: ['Sewer Rat 3/2'], lobby: ['4', '4', '4', '4', '4', '3', '3'] } }
  assert.equal(combatStrength(combat.rows), 'strong')
  assert.match(analyzeBoard(combat, 'Who is ahead?')!, /leaves out Deathrattles from their Sneed's/)
  assert.doesNotMatch(boardInsight(recruit, [combat]).headline!, /looked strong|Level to/)
  const known = { ...combat, rows: { warband: ['Mechano-Egg 0/5'], opponent: ['? 5/8'] } }
  assert.match(boardInsight(recruit, [known]).headline!, /Level to Tier 4.*5 of 7.*strong/)
  const unknown = { ...combat, rows: { warband: ['? 8/8'], opponent: ['? 6/8 [deathrattle]'] } }
  assert.doesNotMatch(boardInsight(recruit, [unknown]).headline!, /looked strong|Level to/)
})
