import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lookupCard } from './cards.ts'
import { positioning } from './positioning.ts'

type Unit = Parameters<typeof positioning>[0][number]
function unit(name: string, attack: number, health: number, ...tags: string[]): Unit {
  const card = lookupCard(name)
  assert.ok(card)
  return { base: card.name, label: name, slot: 0, golden: card.golden, card, attack, health, tags }
}
const order = (...units: Unit[]) => units.map((u, i) => ({ ...u, slot: i + 1 }))
const menace = unit('Replicating Menace', 6, 1, 'deathrattle')
const cobalt = unit('Cobalt Scalebane', 5, 5, 'divine shield')
const ghoul = unit('Unstable Ghoul', 1, 3, 'taunt', 'deathrattle')
const weaver = unit('Wrath Weaver', 1, 1)

test('a shielded Scalebane can attack before the Ghoul clears shields and exposed Microbots', () => {
  const board = order(menace, cobalt, ghoul, weaver)
  const advice = positioning(board)!
  assert.match(advice.headline, /^Move Cobalt Scalebane far left.*Divine Shield.*Ghoul.*If Menace dies first.*wipe.*1\/1 Microbots/)
  assert.ok(advice.headline.length <= 175)
  assert.ok(advice.headline.indexOf('.') <= 104)
  assert.doesNotMatch(advice.headline, /gold|spend|buy|sell|refresh/i)
  assert.match(advice.notes.join(' '), /Taunt.*enemy.*before you attack.*1 damage.*Replicating Menace and Wrath Weaver.*1 Health/)
  assert.match(advice.notes.join(' '), /3 1\/1 Microbots enter after the hit/)
  assert.deepEqual(board, order(menace, cobalt, ghoul, weaver))
  assert.match(positioning(order(cobalt, menace, ghoul, weaver))!.headline, /^Keep Cobalt Scalebane far left/)
})

test('missing evidence, no visible shield and other triggers suppress a speculative move', () => {
  for (const board of [
    order(menace, cobalt), order(ghoul, weaver), order(ghoul, unit('Shielded Minibot', 2, 2)),
    order(ghoul, { ...cobalt, attack: 0 }), order(ghoul, { ...cobalt, health: undefined }),
    order(ghoul, cobalt, { ...weaver, card: undefined }), order(cobalt, ghoul, ghoul),
    order(cobalt, unit('Golden Unstable Ghoul', 2, 6)), order(cobalt, ghoul, unit('Baron Rivendare', 1, 7)),
    order(cobalt, ghoul, unit('Dire Wolf Alpha', 2, 2)), order(cobalt, ghoul, unit('Selfless Hero', 2, 1)),
    order(menace, cobalt, ghoul, unit('Cobalt Guardian', 6, 3)),
    order(menace, cobalt, ghoul, unit('Imp Gang Boss', 2, 4)),
    order({ ...menace, attack: 30 }, cobalt, ghoul),
    order(cobalt, ghoul, ...Array<Unit>(6).fill(weaver)),
  ]) assert.equal(positioning(board), undefined)
})

test('only exposed one-health allies die to the initial hit and space limits the delayed summons', () => {
  const board = order(menace, cobalt, ghoul, { ...weaver, health: 3 },
    unit('Rockpool Hunter', 2, 3), unit('Deck Swabbie', 2, 2), unit('Alleycat', 1, 2))
  const full = positioning(board)!.notes.join(' ')
  assert.match(full, /kills Replicating Menace at 1 Health.*up to 2 1\/1 Microbots/)
  assert.doesNotMatch(full, /Wrath Weaver|3 1\/1 Microbots/)
  const protectedMenace = positioning(order(cobalt, { ...menace, tags: ['divine shield'] }, ghoul, weaver))!
  assert.match(protectedMenace.notes.join(' '), /kills Wrath Weaver at 1 Health/)
  assert.doesNotMatch(protectedMenace.notes.join(' '), /kills Replicating Menace|enter after the hit/)
})

test('Golden Menace summons 2/2 bodies that one ordinary Ghoul hit cannot clear', () => {
  const golden = unit('Golden Replicating Menace', 6, 4)
  const advice = positioning(order(cobalt, ghoul, golden))!
  assert.doesNotMatch(advice.headline, /wipe|1\/1/)
  assert.match(advice.notes.join(' '), /2\/2 Microbots.*survive one hit/)
  const simple = positioning(order(ghoul, cobalt))!
  assert.doesNotMatch([simple.headline, ...simple.notes].join(' '), /Menace|Microbots|Wrath Weaver/)
})
