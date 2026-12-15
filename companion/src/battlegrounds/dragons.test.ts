import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyzeBoard, cardNotes, combatStrength } from './coach.ts'

// Independently transcribed Season 2 formations. Images stay outside the tree.
const facts = { phase: 'combat' }
const dragons = [
  'Atramedes 10/12', 'Golden Evolving Chromawing 38/20', 'Golden Nether Drake 14/22',
  'Tarecgosa 8/7', 'Nether Drake 7/9', 'Nether Drake 4/7', 'Whelp Smuggler 2/5',
]
const shields = [
  'Foe Reaper 4000 10/13', 'Bristleback Knight 10/13 [divine shield]', 'Tough Tusk 8/6 [divine shield]',
  'Golden Thorncaller 8/6 [deathrattle]', 'Golden Prophet of the Boar 6/6', 'Alleycat 4/2', 'Alleycat 3/3',
]

test('the lead, shield break and each side’s own interactions fit in one caption in either orientation', () => {
  const rows = { warband: dragons, opponent: shields }
  const caption = analyzeBoard({ facts, rows })!
  assert.match(caption, /You look ahead.*83\/82 vs their 49\/49.*break two shields/)
  assert.match(caption, /Your side.*3 Nether Drakes.*\+4\/\+3.*Their side.*Thorncaller.*Tough Tusk/)
  assert.ok(caption.length <= 300)
  const reversed = analyzeBoard({ facts, rows: { warband: shields, opponent: dragons } })!
  assert.match(reversed, /They look ahead.*Their Atramedes.*Your side.*Thorncaller.*Their side.*\+4\/\+3/)
  const notes = cardNotes(rows, 'combat')
  assert.match(notes[0], /Season 2/)
  assert.match(notes.join(' '), /6 Dragons.*Chromawing \+12 Attack/)
  assert.match(analyzeBoard({ facts, rows }, 'What does my third card do?')!, /each friendly Dragon gains \+2 Attack/)
})

test('Golden Drakes count once apiece for each Smuggler and a pair of Spawns can grow an opposing cleave', () => {
  const rows = {
    warband: ['Atramedes 18/18', 'Golden Evolving Chromawing 58/27', 'Golden Tarecgosa 24/19',
      'Golden Nether Drake 22/28', 'Golden Nether Drake 19/22', 'Whelp Smuggler 2/5', 'Whelp Smuggler 2/5'],
    opponent: ["Spawn of N'Zoth 2/2 [deathrattle]", "Spawn of N'Zoth 3/2 [taunt,deathrattle]",
      'Cave Hydra 7/9', 'Golden Pupbot 16/12 [divine shield]', 'Tavern Tipper 6/10', 'Rat Pack 7/7 [deathrattle]'],
  }
  const caption = analyzeBoard({ facts, rows })!
  assert.match(caption, /145\/124 vs their 41\/42.*kill both Spawns.*\+4\/\+4.*Cave Hydra \+2\/\+2/)
  const shielded = { ...rows, opponent: rows.opponent.with(0, "Spawn of N'Zoth 2/2 [divine shield]") }
  assert.doesNotMatch(analyzeBoard({ facts, rows: shielded })!, /kill both Spawns/)
  const split = { warband: rows.warband.slice(0, 5), opponent: rows.warband.slice(5) }
  assert.doesNotMatch(cardNotes(split, 'combat').join(' '), /give each Dragon \+4\/\+4/)
})

test('a blurred Dragon cannot hand the first attack and a false lead to the other side', () => {
  const warband = dragons.with(2, 'Golden Nether Drake ?/22')
  for (const rows of [{ warband, opponent: shields }, { warband: shields, opponent: warband }]) {
    const caption = analyzeBoard({ facts, rows })!
    assert.match(caption, /One slot unclear.*slot 3 stats/)
    assert.doesNotMatch(caption, /look ahead|looks close/i)
    assert.equal(combatStrength(rows, 'recruit'), undefined)
  }
})
