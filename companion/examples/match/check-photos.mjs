// Optional local regression against published screenshots. See README for
// the five original sources. No files are downloaded or stored here.
import assert from 'node:assert/strict'
import { analyzeBoard } from '../../src/battlegrounds/coach.ts'
import { reviewPictures } from './review.mjs'

const pictures = process.argv.slice(2)
if (pictures.length !== 5)
  throw Error('Expected five pictures in order. See “Check published screenshots” in README.md.')

const combat = [
  [
    ['Voidlord 9/13', 'Zapp Slywick 7/10', 'Golden Siegebreaker 14/20', 'Annihilan Battlemaster 9/32',
      "Mal'Ganis 13/9", 'Golden Wrath Weaver 42/42', "Mal'Ganis 13/9"],
    ['Golden Cobalt Guardian 18/6', "Sneed's Old Shredder 6/8", "Sneed's Old Shredder 6/8",
      'Golden Kaboom Bot 4/4', 'Golden Micro Machine 40/5', 'Golden Metaltooth Leaper 7/7'],
    [13, 1, 3], [[1, 3], [2, 3]], [[], [1]], /107\/135 vs their 81\/38.*Your side.*Demons.*Their side.*shield/,
  ],
  [
    ['Atramedes 10/12', 'Golden Evolving Chromawing 38/20', 'Golden Nether Drake 14/22', 'Tarecgosa 8/7',
      'Nether Drake 7/9', 'Nether Drake 4/7', 'Whelp Smuggler 2/5'],
    ['Foe Reaper 4000 10/13', 'Bristleback Knight 10/13', 'Tough Tusk 8/6', 'Golden Thorncaller 8/6',
      'Golden Prophet of the Boar 6/6', 'Alleycat 4/2', 'Alleycat 3/3'],
    [36, 18, 8], [[], []], [[], [2, 3]], /83\/82 vs their 49\/49.*Your side.*\+4\/\+3.*Their side.*Tough Tusk/,
  ],
  [
    ['Atramedes 18/18', 'Golden Evolving Chromawing 58/27', 'Golden Tarecgosa 24/19',
      'Golden Nether Drake 22/28', 'Golden Nether Drake 19/22', 'Whelp Smuggler 2/5', 'Whelp Smuggler 2/5'],
    ["Spawn of N'Zoth 2/2", "Spawn of N'Zoth 3/2", 'Cave Hydra 7/9', 'Golden Pupbot 16/12',
      'Tavern Tipper 6/10', 'Rat Pack 7/7'],
    [36, 40, 7], [[], [2]], [[], [4]], /145\/124 vs their 41\/42.*Your side.*\+4\/\+4.*Their side.*Cave Hydra/,
  ],
]
const printed = row => row.map(text => text?.split(' [')[0])
const timings = []
for (const [index, file] of pictures.entries()) {
  // Separate reviews keep prior formations out of an unrelated Discover.
  for await (const { caption, milliseconds, rows, facts, notes } of reviewPictures([file])) {
    assert.ok(caption, 'Missing caption for picture ' + (index + 1))
    assert.ok(milliseconds < 10000, 'Picture exceeded the ten-second target')
    if (index < combat.length) {
      const [ours, theirs, heroes, taunts, shields, reason] = combat[index]
      assert.equal(facts.phase, 'combat')
      assert.deepEqual(printed(rows.warband), ours)
      assert.deepEqual(printed(rows.opponent), theirs)
      assert.deepEqual([facts.hp, facts.opponentHp, facts.players], heroes)
      const positions = tag => [rows.warband, rows.opponent].map(row =>
        row.flatMap((slot, i) => slot.includes(tag) ? [i + 1] : []))
      assert.deepEqual(positions('taunt'), taunts)
      assert.deepEqual(positions('divine shield'), shields)
      assert.match(caption, /^You look ahead/)
      assert.match(caption, reason)
      assert.equal(notes.filter(n => /^(Your warband|Opponent) \d+ ·/.test(n)).length, ours.length + theirs.length)
      // All three photographs happen to favor the lower player. Feed the
      // same observations back from the other seat to guard against bias.
      const reversed = analyzeBoard({
        facts: { ...facts, hp: facts.opponentHp, opponentHp: facts.hp },
        rows: { warband: rows.opponent, opponent: rows.warband },
      })
      assert.match(reversed, /^They look ahead/)
    } else if (index === 3) {
      assert.equal(facts.phase, 'choice')
      assert.deepEqual(rows.choices, ['Felemental 3/1', 'Scourfin 3/3', 'Diremuck Forager 4/3'])
      assert.deepEqual(rows.hand, ['Sewer Rat'])
      assert.match(caption, /option 2.*Scourfin.*Sewer Rat/)
    } else {
      assert.equal(facts.phase, 'recruit')
      assert.equal(printed(rows.warband)[5], 'Golden Polarizing Beatboxer 1003/1018')
      assert.equal(rows.shop[6], 'Fleeting Vigor [1 gold]')
      assert.equal(facts.gold, null, 'A raised hand overlaps the leading digit')
      assert.doesNotMatch(caption, /27 gold|26 gold|^Buy /)
    }
    console.log(facts.phase, milliseconds + ' ms', caption)
    timings.push(milliseconds)
  }
}
assert.equal(timings.length, pictures.length)
console.log('Median', timings.sort((a, b) => a - b)[2] + ' ms, slowest', timings.at(-1) + ' ms')
