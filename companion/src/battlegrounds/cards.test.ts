import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cardCatalog, cardSet, classicBoard, lookupCard, lookupChoice, lookupShop } from './cards.ts'
import { dragonCards, earlierChoices, extraCards, launchCards, poolCards, questCards } from './catalog.ts'

test('the archive, launch and pinned pool cover all printed effects, including Golden minions', () => {
  for (const [version, entries] of [['classic', launchCards], ['dragons', dragonCards],
    ['quests', questCards], ['standard', [...poolCards, ...extraCards]]] as const) {
    for (const [id, name, , , , , price, , , goldenId] of entries) {
      const card = lookupCard(name, version)
      assert.equal(card?.id, id)
      assert.equal(lookupCard(id, version), card)
      assert.equal(card?.partial, false, name)
      assert.doesNotMatch(card!.effect, /[{}|<>]/)
      if (price < 0) {
        const gold = lookupCard(goldenId || 'Golden ' + name, version)
        assert.equal(gold?.partial, false, name)
        assert.equal(gold?.golden, true, name)
        assert.doesNotMatch(gold!.effect, /[{}|<>]/)
      }
    }
  }
})

test('shared art cannot by itself select Season 2, even on a buffed Dragon board', () => {
  const warband = ['Golden Evolving Chromawing 38/20', 'Nether Drake 7/9', 'Whelp Smuggler 2/5']
  const opponent = ['Cave Hydra 7/9']
  assert.equal(cardSet({ warband, opponent }), 'standard')
  warband.push('Atramedes 10/12')
  assert.equal(cardSet({ warband }), 'standard')
  assert.equal(cardSet({ warband, opponent }), 'quests')
  assert.equal(cardSet({ opponent: warband, warband: opponent }), 'quests')
  assert.equal(cardSet({ warband, opponent: [...opponent, 'Titus Rivendare'] }), 'standard')
  assert.equal(cardSet({ warband, opponent, shop: ['Nether Drake'] }), 'standard')
  assert.match(lookupCard('Nether Drake', 'quests')!.effect, /\+1 Attack/)
  assert.match(lookupCard('Nether Drake')!.effect, /\+2\/\+1/)
  assert.equal(lookupCard('Golden Bristleback Knight', 'quests')?.health, 16)
  assert.equal(lookupCard('Golden Bristleback Knight')?.health, 18)
})

test('Holy Mackerel needs a second reviewed name and consistent flags to select the early Dragons effects', () => {
  const fish = 'Holy Mackerel 8/4'
  const kalecgos = 'Kalecgos, Arcane Aspect 2/8'
  assert.equal(cardSet({ shop: [fish, fish] }), 'standard')
  assert.equal(cardSet({ shop: [kalecgos] }), 'standard')
  assert.equal(cardSet({ shop: [fish, kalecgos + ' [tier 5]'] }), 'standard')
  assert.equal(cardSet({ shop: [fish, kalecgos], warband: ['Titus Rivendare'] }), 'standard')
  assert.equal(cardSet({ shop: [fish, kalecgos + ' [tier 6]'] }), 'dragons')
  assert.equal(lookupCard('BGS_068')?.tribe, 'Murloc')
  assert.deepEqual(lookupCard('BGS_068')?.tags, [])
  assert.equal(lookupCard('TB_BaconUps_118', 'dragons')?.golden, true)
  assert.match(lookupCard('BGS_041', 'dragons')!.effect, /Playing a Battlecry.*\+1\/\+1/)
  assert.match(lookupCard('BGS_041')!.effect, /\+3\/\+3/)
})

test('a shop needs a distinctive tier and both visible stats to select the older print', () => {
  const name = 'Sellemental'
  const current = lookupCard(name)
  assert.match(lookupShop(name, ['tier 1'], 2, 2)!.effect, /2\/2 Elemental/)
  assert.equal(lookupShop(name, ['tier 1'], 2), current)
  assert.equal(lookupShop(name, ['tier 1'], 3, 3), current)
  for (const tags of [[], ['tier 1','tier 2'], ['tier 2'], ['tier 3']])
    assert.equal(lookupShop(name, tags, 2, 2), current)
})

test('two distinct shop tiers can date a board without borrowing buffs, hand tags, or duplicate offers', () => {
  const wolf = 'Goldrinn, the Great Wolf 4/4 [deathrattle,tier 5]'
  const hero = 'Selfless Hero 2/? [tier 1]'
  const third = 'Dire Wolf Alpha 2/2 [tier 1]'
  const shop = [wolf, hero, third]
  assert.equal(classicBoard({ shop }), true)
  assert.equal(classicBoard({ shop: [wolf, hero] }), false)
  assert.equal(classicBoard({ shop: [wolf, wolf, third], hand: [hero] }), false)
  assert.equal(classicBoard({ shop: [wolf, third], warband: [hero] }), false)
  assert.equal(classicBoard({ shop, warband: ['Sewer Rat'] }), false)
  assert.equal(classicBoard({ shop: [...shop, 'Voidlord 3/9 [tier 5]'] }), false)
  assert.equal(classicBoard({ shop: [...shop, 'Voidlord 3/9 [tier 6,tier 5]'] }), false)
  assert.equal(classicBoard({ shop: [wolf.replace('tier 5', 'tier 6'), hero, third] }), false)
  assert.equal(classicBoard({ shop: [wolf.replace('4/4', '77/44'), hero, third] }), true)
})

test('the early card set needs corroboration and changes effects, stats and type independently', () => {
  const rows = {
    warband: ['Golden Wrath Weaver 42/42', 'Zapp Slywick 7/10', 'Golden Siegebreaker 14/20 [taunt]'],
    opponent: ['Golden Cobalt Guardian 18/6 [divine shield]', null],
  }
  assert.equal(classicBoard(rows), true)
  assert.equal(classicBoard({ warband: ['Cobalt Guardian'] }), false)
  const shop = ['Shielded Minibot 3/3 [divine shield]']
  assert.equal(classicBoard({ shop }), false)
  assert.equal(classicBoard({ shop, warband: ['Lightfang Enforcer 2/2'] }), true)
  assert.equal(classicBoard({ shop, warband: ['Lightfang Enforcer 2/2', 'Glim Guardian'] }), false)
  assert.equal(classicBoard({ ...rows, choices: ['Titus Rivendare'] }), false)
  assert.equal(lookupCard('Wrath Weaver', 'classic')?.tribe, '')
  assert.equal(lookupCard('Wrath Weaver')?.tribe, 'Demon')
  assert.equal(lookupCard('Zapp Slywick', 'classic')?.attack, 7)
  assert.match(lookupCard('Soul Juggler', 'classic')!.effect, /random/)
  assert.match(lookupCard('Soul Juggler')!.effect, /healthiest/)
  assert.equal(lookupCard('Titus Rivendare', 'classic'), undefined)
})

test('recognition tolerates typography and retains names, gold effects and explicit keywords', () => {
  assert.equal(lookupCard(' Mal’Ganis '), lookupCard('GVG_021'))
  assert.match(lookupCard('Golden Siegebreaker', 'classic')!.effect, /\+2 Attack/)
  assert.match(lookupCard('Golden Kaboom Bot')!.effect, /4 .*twice/)
  assert.match(lookupCard('TB_BaconUps_028')!.effect, /twice/)
  assert.equal(lookupCard('Golden Touch')?.kind, 'spell')
  assert.equal(lookupCard('Golden Touch')?.golden, false)
  assert.equal(lookupCard('Golden Monkey')?.golden, false)
  assert.equal(lookupCard('BG37_330_Gt')?.name, 'Monkey')
  assert.equal(lookupCard('BG37_330_Gt')?.golden, true)
  assert.match(lookupCard('Tabbycat')!.effect, /No printed ability/)
  assert.match(lookupCard('Battlecruiser')!.effect, /upgrades/)
  assert.equal(lookupCard('Golden Shiny Ring'), undefined)
  assert.ok(lookupCard('Deflect‑o‑Bot')?.tags.includes('divine shield'))
  assert.ok(!lookupCard('Cobalt Guardian')?.tags.includes('divine shield'))
  assert.ok(lookupCard('Sneed’s Old Shredder')?.tags.includes('summon'))
  assert.deepEqual(lookupCard('Kangor’s Apprentice')?.targets, ['Mech'])
  assert.deepEqual(lookupCard('Sanctify')?.targets, [])
  assert.deepEqual(lookupCard('Easterly Winds')?.targets, [])
})

test('the shop distinguishes Gold from Health and prices minions using Tavern rules', () => {
  assert.equal(lookupCard('Voidlord')?.cost, 3)
  assert.equal(lookupCard('Cut-rate Crewman')?.cost, 2)
  assert.equal(lookupCard('Tavern Dish Banana')?.cost, 1)
  assert.equal(lookupCard('Hasty Excavation')?.currency, 'health')
  assert.equal(lookupCard('Hasty Excavation')?.cost, 3)
})

test('the offline index is unambiguous and avoids inventing a match or archived rule', () => {
  for (const name of ['', '?', 'Cobalt Guard', 'Golden', 'constructor', '__proto__', 'MalGanis']) {
    assert.equal(lookupCard(name), undefined)
  }
  const cards = cardCatalog()
  assert.ok(cards.length > 1400)
  assert.equal(new Set(cards.map(card => card.name)).size, cards.length)
  for (const card of cards) {
    assert.equal(card, lookupCard(card.name))
    assert.doesNotMatch(card.effect, /[{}|<>]/)
    assert.equal(card.partial, false)
  }
})

test('Discover can use an older print with matching visible stats without changing other card reads', () => {
  for (const [, name, , , attack, health] of earlierChoices) {
    const variant = lookupChoice(name, attack, health)
    assert.equal(variant?.partial, false, name)
    assert.deepEqual([variant?.attack, variant?.health], [attack, health])
  }
  assert.match(lookupChoice('Felemental', 3, 1)!.effect, /\+1\/\+1/)
  assert.match(lookupChoice('Scourfin', 3, 3)!.effect, /\+5\/\+5/)
  assert.match(lookupChoice('Diremuck Forager', 4, 3)!.effect, /\+2\/\+2.*summoning/)
  assert.match(lookupChoice('Golden Scourfin', 6, 6)!.effect, /\+10\/\+10/)
  assert.equal(lookupChoice('Scourfin', 3), lookupCard('Scourfin'))
  assert.match(lookupCard('Scourfin')!.effect, /\+7\/\+7/)
  assert.equal(lookupChoice('Invented Card', 4, 3), undefined)
})
