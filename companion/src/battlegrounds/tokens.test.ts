import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lookupCard } from './cards.ts'
import { summonedToken } from './tokens.ts'

function summon(name: string, attack = 17, version: 'classic' | 'standard' = 'standard') {
  const card = lookupCard(name, version)
  assert.ok(card, name)
  return summonedToken(card, attack)
}

test('fixed Deathrattles preserve counts and use the printed normal or Golden token bodies', () => {
  for (const [source, body, count] of [
    ['Voidlord', 'Voidwalker', 3],
    ['Harvest Golem', 'Damaged Golem', 1],
    ['Replicating Menace', 'Microbot', 3],
    ['Mechano-Egg', 'Robosaur', 1],
    ['Sewer Rat', 'Half-Shell', 1],
    ['Savannah Highmane', 'Hyena', 2],
    ['Kindly Grandmother', 'Big Bad Wolf', 1],
    ['Ring Matron', 'Fiery Imp', 2],
    ['Cord Puller', 'Microbot', 1],
    ['Mechorse', 'Mechapony', 1],
    ['Imprisoner', 'Imp', 1],
    ['Annoy-o-Troupe', 'Annoy-o-Tron', 3],
  ] as const) {
    for (const prefix of ['', 'Golden ']) {
      const { attack, health, tribe, tags } = lookupCard(prefix + body)!
      assert.deepEqual(summon(prefix + source), {
        count, attack, health, tribe,
        ...(tags.includes('taunt') && { taunt: true }),
        ...(tags.includes('divine shield') && { shield: true }),
      }, prefix + source)
    }
  }
})

test('classic prints retain their token types and normalize names and Golden IDs', () => {
  assert.deepEqual(summon('TB_BaconUps_059', 2, 'classic'),
    { count: 3, attack: 2, health: 6, tribe: 'Demon', taunt: true })
  assert.deepEqual(summon('Golden Mechano‑Egg', 0, 'classic'),
    { count: 1, attack: 16, health: 16, tribe: 'Mech' })
  assert.equal(summon('Mechano-Egg', 0)?.tribe, 'Mech/Beast')
  assert.equal(summon('Mecharoo', 1, 'classic')?.tribe, 'Mech')
  assert.equal(summon('Mecharoo')?.tribe, 'Mech/Beast')
  assert.equal(summon('Golden Mecharoo')?.tribe, 'Mech')
  assert.deepEqual(summon('Infested Wolf', 3, 'classic'), { count: 2, attack: 1, health: 1, tribe: 'Beast' })
  assert.deepEqual(summon('Golden Sated Threshadon', 8, 'classic'), { count: 3, attack: 2, health: 2, tribe: 'Murloc' })
})

test('Rat Pack uses its current Attack before space limits and never invents a count', () => {
  assert.deepEqual(summon('Rat Pack', 5), { count: 5, attack: 1, health: 1, tribe: 'Beast' })
  assert.deepEqual(summon('Golden Rat Pack', 19, 'classic'), { count: 19, attack: 2, health: 2, tribe: 'Beast' })
  for (const attack of [0, -2, NaN, Infinity, 1.5]) assert.equal(summon('Rat Pack', attack), undefined)
})

test('some Golden upgrades produce more bodies with unchanged stats and keywords', () => {
  for (const [name, count] of [
    ['Void Earl', 4], ['Icky Imp', 4], ['Piggyback Imp', 2], ['Manasaber', 4],
    ['Harmless Bonehead', 4], ['Cadaver Caretaker', 6], ['Timewarped Amalgadon', 4],
  ] as const) {
    const normal = summon(name)
    assert.equal(normal?.count, count / 2)
    assert.deepEqual(summon('Golden ' + name), { ...normal, count })
  }
  assert.deepEqual(summon('Golden Manasaber'), { count: 4, attack: 0, health: 1, tribe: 'Beast', taunt: true })
  assert.deepEqual(summon('Golden Void Earl'), { count: 4, attack: 1, health: 3, tribe: 'Demon', taunt: true })
  assert.deepEqual(summon('Golden Timewarped Amalgadon'), { count: 4, attack: 1, health: 1, tribe: '' })
})

test('unknown Golden prints, extra triggers, scaling, opponent and random summons are left out', () => {
  assert.deepEqual(summon('Foul Egg'), { count: 1, attack: 3, health: 3, tribe: 'Undead/Beast' })
  assert.deepEqual(summon('Infected Peasant'), { count: 1, attack: 2, health: 2, tribe: 'Undead' })
  for (const name of [
    'Golden Foul Egg', 'Golden Infected Peasant', 'Handless Forsaken', 'Scallywag', 'Sewer Lord',
    'Sneed’s Old Shredder', 'Timewarped Icky Imp', 'The Beast', 'Omega Buster', 'Kaboom Bot',
    'Mechanized Gift Horse', 'Alleycat', 'Bassgill', 'Eternal Summoner', 'Octosari, Wrap God',
  ]) assert.equal(summon(name), undefined, name)
  assert.equal(summonedToken({ ...lookupCard('Voidlord')!, partial: true }, 7), undefined)
})
