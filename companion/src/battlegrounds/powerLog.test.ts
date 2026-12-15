import assert from 'node:assert/strict'
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { compileModule } from '../packs/module.ts'
import { initialEvidence, observe } from '../activities/evidence.ts'
import { BattlegroundsPowerLogParser } from './powerLog.ts'
import {
  ensureHearthstoneClientConfig,
  ensureHearthstoneLogConfig,
  findLastCreateGameOffset,
  findLatestPowerLog,
  inspectHearthstoneLogConfig,
  watchPowerLog,
} from './powerLogWatcher.ts'

const plan = compileModule(readFileSync('examples/match/battlegrounds.heymod'))
const frame = (sequence: number, atMs = sequence * 1000) => ({
  runId: 'run-1',
  sourceId: 'powerlog',
  generation: 1,
  sequence,
  atMs,
})

const SAMPLE_BG_LOG = [
  'D 18:40:00.0000001 GameState.DebugPrintPower() - CREATE_GAME',
  'D 18:40:00.0000002 GameState.DebugPrintPower() -     GameEntity EntityID=1',
  'D 18:40:00.0000003 GameState.DebugPrintPower() -         tag=CARDTYPE value=GAME',
  'D 18:40:00.0000004 GameState.DebugPrintPower() -         tag=BOARD_VISUAL_STATE value=1',
  'D 18:40:00.0000005 GameState.DebugPrintPower() -         tag=TURN value=3',
  'D 18:40:00.0000006 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=144115198130930503 lo=99887766]',
  'D 18:40:00.0000007 GameState.DebugPrintPower() -         tag=CONTROLLER value=1',
  'D 18:40:00.0000008 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=64',
  'D 18:40:00.0000009 GameState.DebugPrintPower() -         tag=RESOURCES value=4',
  'D 18:40:00.0000010 GameState.DebugPrintPower() -         tag=RESOURCES_USED value=0',
  'D 18:40:00.0000011 GameState.DebugPrintPower() -         tag=PLAYER_TECH_LEVEL value=1',
  'D 18:40:00.0000012 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2 GameAccountId=[hi=0 lo=0]',
  'D 18:40:00.0000013 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
  'D 18:40:00.0000014 GameState.DebugPrintGame() - PlayerID=1, PlayerName=Potatoe#1234',
  'D 18:40:00.0000015 GameState.DebugPrintGame() - PlayerID=2, PlayerName=Bob\'s Tavern',
  // Local Hero + Hero Power + Trinket + Anomaly
  'D 18:40:00.0000016 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=64 CardID=TB_BaconShop_HERO_23',
  'D 18:40:00.0000017 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO',
  'D 18:40:00.0000018 GameState.DebugPrintPower() -     tag=ZONE value=PLAY',
  'D 18:40:00.0000019 GameState.DebugPrintPower() -     tag=CONTROLLER value=1',
  'D 18:40:00.0000020 GameState.DebugPrintPower() -     tag=HEALTH value=30',
  'D 18:40:00.0000021 GameState.DebugPrintPower() -     tag=ARMOR value=12',
  'D 18:40:00.0000022 GameState.DebugPrintPower() - FULL_ENTITY - Updating [entityName=Shudderwock id=64 zone=PLAY zonePos=0 cardId=TB_BaconShop_HERO_23 player=1] CardID=TB_BaconShop_HERO_23',
  'D 18:40:00.0000023 GameState.DebugPrintPower() - FULL_ENTITY - Updating [entityName=Snicker-snack id=65 zone=PLAY zonePos=0 cardId=BG_HERO_HP_1 player=1] CardID=BG_HERO_HP_1',
  'D 18:40:00.0000024 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO_POWER',
  'D 18:40:00.0000025 GameState.DebugPrintPower() -     tag=ZONE value=PLAY',
  'D 18:40:00.0000026 GameState.DebugPrintPower() -     tag=CONTROLLER value=1',
  'D 18:40:00.0000027 GameState.DebugPrintPower() -     tag=COST value=0',
  'D 18:40:00.0000028 GameState.DebugPrintPower() - FULL_ENTITY - Updating [entityName=Automaton Portrait id=66 zone=PLAY zonePos=0 cardId=BG30_MagicItem_999 player=1] CardID=BG30_MagicItem_999',
  'D 18:40:00.0000029 GameState.DebugPrintPower() -     tag=CARDTYPE value=BATTLEGROUND_TRINKET',
  'D 18:40:00.0000030 GameState.DebugPrintPower() -     tag=ZONE value=PLAY',
  'D 18:40:00.0000031 GameState.DebugPrintPower() -     tag=CONTROLLER value=1',
  // Upgrade & Reroll buttons
  'D 18:40:00.0000032 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=70 CardID=TB_BaconShopTechUp02_Button',
  'D 18:40:00.0000033 GameState.DebugPrintPower() -     tag=CARDTYPE value=BATTLEGROUND_SPELL',
  'D 18:40:00.0000034 GameState.DebugPrintPower() -     tag=ZONE value=PLAY',
  'D 18:40:00.0000035 GameState.DebugPrintPower() -     tag=CONTROLLER value=2',
  'D 18:40:00.0000036 GameState.DebugPrintPower() -     tag=COST value=4',
  'D 18:40:00.0000037 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=71 CardID=TB_BaconShop_8P_Reroll_Button',
  'D 18:40:00.0000038 GameState.DebugPrintPower() -     tag=CARDTYPE value=BATTLEGROUND_SPELL',
  'D 18:40:00.0000039 GameState.DebugPrintPower() -     tag=ZONE value=PLAY',
  'D 18:40:00.0000040 GameState.DebugPrintPower() -     tag=CONTROLLER value=2',
  'D 18:40:00.0000041 GameState.DebugPrintPower() -     tag=COST value=1',
  // Warband minion (local player)
  'D 18:40:00.0000042 GameState.DebugPrintPower() - FULL_ENTITY - Updating [entityName=Alleycat id=80 zone=PLAY zonePos=1 cardId=CFM_315 player=1] CardID=CFM_315',
  'D 18:40:00.0000043 GameState.DebugPrintPower() -     tag=CARDTYPE value=MINION',
  'D 18:40:00.0000044 GameState.DebugPrintPower() -     tag=ZONE value=PLAY',
  'D 18:40:00.0000045 GameState.DebugPrintPower() -     tag=ZONE_POSITION value=1',
  'D 18:40:00.0000046 GameState.DebugPrintPower() -     tag=CONTROLLER value=1',
  'D 18:40:00.0000047 GameState.DebugPrintPower() -     tag=ATK value=1',
  'D 18:40:00.0000048 GameState.DebugPrintPower() -     tag=HEALTH value=1',
  'D 18:40:00.0000049 GameState.DebugPrintPower() -     tag=TAUNT value=1',
  // Shop minions + Tavern Spell (Bob's Tavern)
  'D 18:40:00.0000050 GameState.DebugPrintPower() - FULL_ENTITY - Updating [entityName=Rockpool Hunter id=81 zone=PLAY zonePos=1 cardId=UNG_073 player=2] CardID=UNG_073',
  'D 18:40:00.0000051 GameState.DebugPrintPower() -     tag=CARDTYPE value=MINION',
  'D 18:40:00.0000052 GameState.DebugPrintPower() -     tag=ZONE value=PLAY',
  'D 18:40:00.0000053 GameState.DebugPrintPower() -     tag=ZONE_POSITION value=1',
  'D 18:40:00.0000054 GameState.DebugPrintPower() -     tag=CONTROLLER value=2',
  'D 18:40:00.0000055 GameState.DebugPrintPower() -     tag=ATK value=2',
  'D 18:40:00.0000056 GameState.DebugPrintPower() -     tag=HEALTH value=3',
  'D 18:40:00.0000057 GameState.DebugPrintPower() -     tag=FROZEN value=1',
  'D 18:40:00.0000058 GameState.DebugPrintPower() - FULL_ENTITY - Updating [entityName=Tavern Coin id=82 zone=PLAY zonePos=2 cardId=BG28_810 player=2] CardID=BG28_810',
  'D 18:40:00.0000059 GameState.DebugPrintPower() -     tag=CARDTYPE value=BATTLEGROUND_SPELL',
  'D 18:40:00.0000060 GameState.DebugPrintPower() -     tag=ZONE value=PLAY',
  'D 18:40:00.0000061 GameState.DebugPrintPower() -     tag=ZONE_POSITION value=2',
  'D 18:40:00.0000062 GameState.DebugPrintPower() -     tag=CONTROLLER value=2',
  'D 18:40:00.0000063 GameState.DebugPrintPower() -     tag=COST value=1',
  // Hand card
  'D 18:40:00.0000064 GameState.DebugPrintPower() - SHOW_ENTITY - Updating Entity=[entityName=UNKNOWN ENTITY [cardType=INVALID] id=83 zone=HAND zonePos=1 cardId= player=1] CardID=BG_NEW_2026_COIN',
  'D 18:40:00.0000065 GameState.DebugPrintPower() -     tag=CARDTYPE value=SPELL',
  'D 18:40:00.0000066 GameState.DebugPrintPower() -     tag=ZONE value=HAND',
  'D 18:40:00.0000067 GameState.DebugPrintPower() -     tag=ZONE_POSITION value=1',
  'D 18:40:00.0000068 GameState.DebugPrintPower() -     tag=CONTROLLER value=1',
  'D 18:40:00.0000069 GameState.DebugPrintPower() -     tag=COST value=0',
  // Rival Hero on leaderboard
  'D 18:40:00.0000070 GameState.DebugPrintPower() - FULL_ENTITY - Updating [entityName=Patchwerk id=90 zone=SETASIDE zonePos=0 cardId=TB_BaconShop_HERO_34 player=2] CardID=TB_BaconShop_HERO_34',
  'D 18:40:00.0000071 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO',
  'D 18:40:00.0000072 GameState.DebugPrintPower() -     tag=ZONE value=SETASIDE',
  'D 18:40:00.0000073 GameState.DebugPrintPower() -     tag=CONTROLLER value=2',
  'D 18:40:00.0000074 GameState.DebugPrintPower() -     tag=HEALTH value=40',
  'D 18:40:00.0000075 GameState.DebugPrintPower() -     tag=PLAYER_LEADERBOARD_PLACE value=1',
  'D 18:40:00.0000076 GameState.DebugPrintPower() -     tag=PLAYER_TECH_LEVEL value=2',
  // PowerTaskList replay duplicate (MUST BE IGNORED!)
  'D 18:40:00.0000077 PowerTaskList.DebugPrintPower() - TAG_CHANGE Entity=Potatoe#1234 tag=RESOURCES value=99',
].join('\n')

test('Power.log parser extracts exact Turn 2 Recruit state, Hero/Trinket context, and validates cleanly against Battlegrounds schema', () => {
  const parser = new BattlegroundsPowerLogParser()
  assert.equal(parser.feedChunk(SAMPLE_BG_LOG), true)
  const reading = parser.snapshot(frame(1))
  assert.ok(reading)
  assert.equal(reading.inBattlegrounds, true)

  const { facts, rows } = reading.candidate
  assert.equal(facts.phase, 'recruit')
  assert.equal(facts.turn, 2)
  assert.equal(facts.hp, 30)
  assert.equal(facts.armor, 12)
  assert.equal(facts.gold, 4)
  assert.equal(facts.tier, 1)
  assert.equal(facts.levelCost, 4)
  assert.equal(facts.refreshCost, 1)
  assert.equal(facts.players, 2)

  assert.deepEqual(rows?.warband, ['Alleycat 1/1 [taunt]'])
  assert.deepEqual(rows?.shop, ['Rockpool Hunter 2/3 [frozen]', 'Tavern Coin [1 gold]'])
  assert.deepEqual(rows?.hand, ['BG_NEW_2026_COIN [0 gold]'])
  assert.deepEqual(rows?.lobby, ['2'])
  assert.match(reading.extraContext, /Hero: Shudderwock/)
  assert.match(reading.extraContext, /Hero Power: Snicker-snack \(0g\)/)
  assert.match(reading.extraContext, /Trinkets: Automaton Portrait/)

  // Verify the Candidate passes HeySimp's strict Battlegrounds schema normalization!
  const ev = initialEvidence({ runId: 'run-1', sourceId: 'powerlog', generation: 1 })
  const decision = observe(plan, ev, reading.candidate, 1000)
  assert.equal(decision.state.revision, 1)
  assert.equal(decision.state.history[0].facts.gold, 4)
  assert.equal(decision.state.history[0].facts.levelCost, 4)
})

test('Power.log parser handles Discover choices, Combat transitions, and Game End cleanly', () => {
  const parser = new BattlegroundsPowerLogParser()
  parser.feedChunk(SAMPLE_BG_LOG)

  // Discover choice opens
  parser.feedChunk([
    'D 18:41:00.001 GameState.DebugPrintPower() - FULL_ENTITY - Updating [entityName=Brann Bronzebeard id=101 zone=SETASIDE zonePos=0 cardId=BG_LOE_077 player=1] CardID=BG_LOE_077',
    'D 18:41:00.002 GameState.DebugPrintPower() -     tag=CARDTYPE value=MINION',
    'D 18:41:00.003 GameState.DebugPrintPower() -     tag=ATK value=2',
    'D 18:41:00.004 GameState.DebugPrintPower() -     tag=HEALTH value=4',
    'D 18:41:00.005 GameState.DebugPrintPower() - FULL_ENTITY - Updating [entityName=Titus Rivendare id=102 zone=SETASIDE zonePos=0 cardId=BG25_354 player=1] CardID=BG25_354',
    'D 18:41:00.006 GameState.DebugPrintPower() -     tag=CARDTYPE value=MINION',
    'D 18:41:00.007 GameState.DebugPrintPower() -     tag=ATK value=1',
    'D 18:41:00.008 GameState.DebugPrintPower() -     tag=HEALTH value=7',
    'D 18:41:00.009 GameState.DebugPrintEntityChoices() - id=5 Player=Potatoe#1234 TaskList=12 ChoiceType=GENERAL CountMin=1 CountMax=1',
    'D 18:41:00.010 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=Brann Bronzebeard id=101 zone=SETASIDE zonePos=0 cardId=BG_LOE_077 player=1]',
    'D 18:41:00.011 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=Titus Rivendare id=102 zone=SETASIDE zonePos=0 cardId=BG25_354 player=1]',
  ].join('\n'))

  const choiceSnap = parser.snapshot(frame(2))
  assert.equal(choiceSnap?.candidate.facts.phase, 'choice')
  assert.deepEqual(choiceSnap?.candidate.rows?.choices, ['Brann Bronzebeard 2/4', 'Titus Rivendare 1/7'])
  assert.equal(choiceSnap?.candidate.rows?.shop, undefined)

  // Player picks choice -> back to recruit, then enters combat
  parser.feedChunk([
    'D 18:41:05.001 GameState.DebugPrintSendChoices() - id=5 ChoiceType=GENERAL',
    'D 18:41:10.001 GameState.DebugPrintPower() - TAG_CHANGE Entity=81 tag=ZONE value=GRAVEYARD',
    'D 18:41:10.002 GameState.DebugPrintPower() - TAG_CHANGE Entity=GameEntity tag=BOARD_VISUAL_STATE value=2',
    'D 18:41:10.003 GameState.DebugPrintPower() - TAG_CHANGE Entity=GameEntity tag=TURN value=4',
    'D 18:41:10.004 GameState.DebugPrintPower() - TAG_CHANGE Entity=90 tag=ZONE value=PLAY',
    'D 18:41:10.005 GameState.DebugPrintPower() - FULL_ENTITY - Updating [entityName=Red Whelp id=110 zone=PLAY zonePos=1 cardId=BGS_019 player=2] CardID=BGS_019',
    'D 18:41:10.006 GameState.DebugPrintPower() -     tag=CARDTYPE value=MINION',
    'D 18:41:10.007 GameState.DebugPrintPower() -     tag=ZONE value=PLAY',
    'D 18:41:10.008 GameState.DebugPrintPower() -     tag=CONTROLLER value=2',
    'D 18:41:10.009 GameState.DebugPrintPower() -     tag=ATK value=1',
    'D 18:41:10.010 GameState.DebugPrintPower() -     tag=HEALTH value=2',
  ].join('\n'))

  const combatSnap = parser.snapshot(frame(3))
  assert.equal(combatSnap?.candidate.facts.phase, 'combat')
  assert.equal(combatSnap?.candidate.facts.opponentHp, 40)
  assert.deepEqual(combatSnap?.candidate.rows?.opponent, ['Red Whelp 1/2'])
  assert.equal(combatSnap?.candidate.rows?.shop, undefined)

  // Game ends
  parser.feedLine('D 18:45:00.001 GameState.DebugPrintPower() - TAG_CHANGE Entity=GameEntity tag=STATE value=COMPLETE')
  const endSnap = parser.snapshot(frame(4))
  assert.equal(endSnap?.candidate.facts.phase, 'end')
})

test('ensureHearthstoneLogConfig creates, preserves other sections, and updates incomplete [Power] cleanly', t => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-log-cfg-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cfg = join(dir, 'Blizzard', 'Hearthstone', 'log.config')

  // 1. Fresh creation
  const r1 = ensureHearthstoneLogConfig(cfg)
  assert.deepEqual(r1, { path: cfg, enabled: true, changed: true })
  const text1 = readFileSync(cfg, 'utf8')
  assert.match(text1, /\[Power\]/)
  assert.match(text1, /FilePrinting=true/)
  assert.match(text1, /Verbose=true/)

  // 2. Idempotent second run
  const r2 = ensureHearthstoneLogConfig(cfg)
  assert.deepEqual(r2, { path: cfg, enabled: true, changed: false })

  // 3. Preserves [Bob] and [Asset] while repairing incomplete [Power] in the middle
  writeFileSync(cfg, '[Bob]\nLogLevel=1\n\n[Power]\nLogLevel=1\nFilePrinting=false\n\n[Asset]\nLogLevel=1\n', 'utf8')
  const r3 = ensureHearthstoneLogConfig(cfg)
  assert.deepEqual(r3, { path: cfg, enabled: true, changed: true })
  const text3 = readFileSync(cfg, 'utf8')
  assert.match(text3, /\[Bob\]\nLogLevel=1/)
  assert.match(text3, /\[Power\]\nLogLevel=1\nFilePrinting=true[\s\S]*Verbose=true/)
  assert.match(text3, /\[Asset\]\nLogLevel=1/)
})

test('findLatestPowerLog and watchPowerLog backfill mid-match and stream live updates', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-power-watch-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const oldSub = join(dir, 'Hearthstone_2026_12_12_10_00_00')
  const newSub = join(dir, 'Hearthstone_2026_12_13_18_40_00')
  mkdirSync(oldSub, { recursive: true })
  mkdirSync(newSub, { recursive: true })

  const oldLog = join(oldSub, 'Power.log')
  const newLog = join(newSub, 'Power.log')
  writeFileSync(oldLog, 'old', 'utf8')
  writeFileSync(newLog, SAMPLE_BG_LOG + '\n', 'utf8')
  const nowMs = Date.now()
  utimesSync(oldLog, new Date(nowMs - 60_000), new Date(nowMs - 60_000))
  utimesSync(newLog, new Date(nowMs - 1_000), new Date(nowMs - 1_000))

  assert.equal(findLatestPowerLog(dir), newLog)

  const deliveries: { gold: unknown; tier: unknown; extra: string }[] = []
  let tick = 1000
  const watcher = watchPowerLog({
    runId: 'run-w',
    sourceId: 'powerlog',
    generation: 1,
    logsDir: dir,
    configPath: join(dir, 'log.config'),
    pollMs: 25,
    debounceMs: 25,
    now: () => (tick += 100),
    allowed: () => true,
    deliver(candidate, extraContext) {
      deliveries.push({ gold: candidate.facts.gold, tier: candidate.facts.tier, extra: extraContext })
    },
    status() {},
  })
  t.after(() => watcher.stop())

  // Initial backfill delivers immediately
  assert.equal(deliveries.length, 1)
  assert.equal(deliveries[0].gold, 4)
  assert.equal(deliveries[0].tier, 1)
  assert.match(deliveries[0].extra, /Shudderwock/)

  // Append a live Tier-2 upgrade!
  appendFileSync(newLog, [
    'D 18:40:15.001 GameState.DebugPrintPower() - TAG_CHANGE Entity=Potatoe#1234 tag=RESOURCES_USED value=4',
    'D 18:40:15.002 GameState.DebugPrintPower() - TAG_CHANGE Entity=Potatoe#1234 tag=PLAYER_TECH_LEVEL value=2',
    '',
  ].join('\n'), 'utf8')

  await new Promise(resolve => setTimeout(resolve, 120))
  assert.equal(deliveries.length, 2)
  assert.equal(deliveries[1].gold, 0)
  assert.equal(deliveries[1].tier, 2)
})

test('Power.log watcher ignores trailing PowerTaskList CREATE_GAME, handles >8 MiB logs, and strips DEF CHANGE', t => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-power-large-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const logFile = join(dir, 'Power.log')

  // Real Hearthstone logs emit GameState CREATE_GAME first, then PowerTaskList CREATE_GAME,
  // and can easily exceed 8 MiB during a long Battlegrounds session.
  const fillerLine = 'D 18:42:00.0000001 PowerTaskList.DebugPrintPower() -     TAG_CHANGE Entity=80 tag=DAMAGE value=0\n'
  const nineMiBNoise = fillerLine.repeat(Math.ceil((9 * 1024 * 1024) / fillerLine.length))
  const fullLog = [
    SAMPLE_BG_LOG,
    'D 18:40:00.0000099 PowerTaskList.DebugPrintPower() - CREATE_GAME',
    nineMiBNoise,
    'D 18:43:00.0000001 GameState.DebugPrintPower() - TAG_CHANGE Entity=GameEntity tag=TURN value=5 DEF CHANGE',
    'D 18:43:00.0000002 GameState.DebugPrintPower() - TAG_CHANGE Entity=Potatoe#1234 tag=RESOURCES value=5 DEF CHANGE',
    'D 18:43:00.0000003 PowerTaskList.DebugPrintPower() - CREATE_GAME',
    '',
  ].join('\n')
  writeFileSync(logFile, fullLog, 'utf8')

  const size = statSync(logFile).size
  assert.ok(size > 9 * 1024 * 1024)

  const fd = openSync(logFile, 'r')
  t.after(() => closeSync(fd))
  const offset = findLastCreateGameOffset(fd, size, 1024 * 1024)
  assert.equal(offset, 0)

  const deliveries: { turn: unknown; gold: unknown; tier: unknown }[] = []
  let tick = 1000
  const watcher = watchPowerLog({
    runId: 'run-big',
    sourceId: 'powerlog',
    generation: 1,
    logsDir: dir,
    configPath: join(dir, 'log.config'),
    pollMs: 50,
    debounceMs: 25,
    now: () => (tick += 100),
    allowed: () => true,
    deliver(candidate) {
      deliveries.push({ turn: candidate.facts.turn, gold: candidate.facts.gold, tier: candidate.facts.tier })
    },
    status() {},
  })
  t.after(() => watcher.stop())

  assert.equal(deliveries.length, 1)
  assert.equal(deliveries[0].turn, 3)
  assert.equal(deliveries[0].gold, 5)
  assert.equal(deliveries[0].tier, 1)
})

test('ensureHearthstoneClientConfig sets FileSizeLimit.Int=-1 while preserving other sections and keys', t => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-client-cfg-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cfg = join(dir, 'client.config')

  // 1. Fresh creation
  assert.deepEqual(ensureHearthstoneClientConfig(cfg), { path: cfg, enabled: true, changed: true })
  assert.equal(readFileSync(cfg, 'utf8'), '[Log]\nFileSizeLimit.Int=-1\n')

  // 2. Idempotent
  assert.deepEqual(ensureHearthstoneClientConfig(cfg), { path: cfg, enabled: true, changed: false })

  // 3. Existing [Log] with another key + other sections -> inserts without clobbering
  writeFileSync(cfg, '[Application]\nFoo=1\n\n[Log]\nOtherKey=true\n\n[Telemetry]\nBar=2\n', 'utf8')
  assert.deepEqual(ensureHearthstoneClientConfig(cfg), { path: cfg, enabled: true, changed: true })
  const text3 = readFileSync(cfg, 'utf8')
  assert.match(text3, /\[Application\]\nFoo=1/)
  assert.match(text3, /\[Log\]\nOtherKey=true\nFileSizeLimit\.Int=-1/)
  assert.match(text3, /\[Telemetry\]\nBar=2/)

  // 4. Existing FileSizeLimit.Int=10000 -> updated in place to -1
  writeFileSync(cfg, '[Log]\nFileSizeLimit.Int=10000\nOtherKey=true\n', 'utf8')
  assert.deepEqual(ensureHearthstoneClientConfig(cfg), { path: cfg, enabled: true, changed: true })
  assert.equal(readFileSync(cfg, 'utf8'), '[Log]\nFileSizeLimit.Int=-1\nOtherKey=true\n')
})

test('watchPowerLog auto-updates client.config and reports an actionable warning on 10000KB truncation', t => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-power-trunc-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const logsDir = join(dir, 'Logs')
  mkdirSync(logsDir, { recursive: true })
  writeFileSync(join(dir, 'Hearthstone.exe'), '', 'utf8')
  const logFile = join(logsDir, 'Power.log')
  writeFileSync(logFile, [
    SAMPLE_BG_LOG,
    'D 19:14:25.0000001 Truncating log, which has reached the size limit of 10000KB',
    '',
  ].join('\n'), 'utf8')

  const deliveries: unknown[] = []
  const statuses: (string | undefined)[] = []
  let tick = 1000
  const watcher = watchPowerLog({
    runId: 'run-trunc',
    sourceId: 'powerlog',
    generation: 1,
    logsDir,
    configPath: join(dir, 'log.config'),
    pollMs: 50,
    debounceMs: 25,
    now: () => (tick += 100),
    allowed: () => true,
    deliver(candidate) {
      deliveries.push(candidate)
    },
    status(msg) {
      statuses.push(msg)
    },
  })
  t.after(() => watcher.stop())

  assert.equal(watcher.truncated(), true)
  assert.equal(watcher.clientConfigChanged, true)
  // Never deliver a frozen board from an already-truncated Power.log on initial attach.
  assert.equal(deliveries.length, 0)
  assert.match(readFileSync(join(dir, 'client.config'), 'utf8'), /FileSizeLimit\.Int=-1/)
  assert.match(statuses.at(-1) ?? '', /10 MB limit.*client\.config.*restart Hearthstone/i)
})

test('Power.log parser clears choice phase on real Hearthstone SendChoices and DebugPrintEntitiesChosen lines', () => {
  const parser = new BattlegroundsPowerLogParser()
  parser.feedChunk(SAMPLE_BG_LOG)

  // Real Hearthstone Discover opens
  parser.feedChunk([
    'D 19:12:48.6495880 GameState.DebugPrintPower() - FULL_ENTITY - Updating [entityName=Scaretaker id=3737 zone=SETASIDE zonePos=0 cardId=BG37_871 player=1] CardID=BG37_871',
    'D 19:12:48.6495880 GameState.DebugPrintPower() -     tag=CARDTYPE value=MINION',
    'D 19:12:48.6495880 GameState.DebugPrintPower() -     tag=ATK value=5',
    'D 19:12:48.6495880 GameState.DebugPrintPower() -     tag=HEALTH value=4',
    'D 19:12:48.6495880 GameState.DebugPrintEntityChoices() - id=3 Player=Potatoe#1234 TaskList= ChoiceType=GENERAL CountMin=1 CountMax=1',
    'D 19:12:48.6495880 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=Scaretaker id=3737 zone=SETASIDE zonePos=0 cardId=BG37_871 player=1]',
  ].join('\n'))
  assert.equal(parser.snapshot(frame(1))?.candidate.facts.phase, 'choice')
  assert.equal(parser.snapshot(frame(1))?.candidate.rows?.shop, undefined)

  // Real Hearthstone logs GameState.SendChoices() (NOT DebugPrintSendChoices!)
  parser.feedLine('D 19:12:58.9746904 GameState.SendChoices() - id=3 ChoiceType=GENERAL')
  const afterSend = parser.snapshot(frame(2))
  assert.equal(afterSend?.candidate.facts.phase, 'recruit')
  assert.ok((afterSend?.candidate.rows?.shop?.length ?? 0) > 0)

  // Server auto-pick on timeout logs GameState.DebugPrintEntitiesChosen() without SendChoices
  parser.feedChunk([
    'D 19:13:05.001 GameState.DebugPrintEntityChoices() - id=4 Player=Potatoe#1234 TaskList=99 ChoiceType=GENERAL CountMin=1 CountMax=1',
    'D 19:13:05.002 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=Scaretaker id=3737 zone=SETASIDE zonePos=0 cardId=BG37_871 player=1]',
  ].join('\n'))
  assert.equal(parser.snapshot(frame(3))?.candidate.facts.phase, 'choice')
  parser.feedLine('D 19:13:15.001 GameState.DebugPrintEntitiesChosen() - id=4 Player=Potatoe#1234 EntitiesCount=1')
  assert.equal(parser.snapshot(frame(4))?.candidate.facts.phase, 'recruit')
})

test('watchPowerLog skips stale or finished Power.log on initial attach and wakes up for a new match', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-power-stale-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const oldSub = join(dir, 'Hearthstone_2026_12_13_10_00_00')
  mkdirSync(oldSub, { recursive: true })
  const oldLog = join(oldSub, 'Power.log')
  writeFileSync(oldLog, SAMPLE_BG_LOG + '\n', 'utf8')
  const hourAgo = Date.now() - 60 * 60_000
  utimesSync(oldLog, new Date(hourAgo), new Date(hourAgo))

  const deliveries: { turn: unknown; gold: unknown }[] = []
  const statuses: (string | undefined)[] = []
  let tick = 1000
  const watcher = watchPowerLog({
    runId: 'run-stale',
    sourceId: 'powerlog',
    generation: 1,
    logsDir: dir,
    configPath: join(dir, 'log.config'),
    pollMs: 25,
    debounceMs: 25,
    now: () => (tick += 100),
    allowed: () => true,
    deliver(candidate) {
      deliveries.push({ turn: candidate.facts.turn, gold: candidate.facts.gold })
    },
    status(msg) {
      statuses.push(msg)
    },
  })
  t.after(() => watcher.stop())

  assert.equal(deliveries.length, 0)
  assert.match(statuses.at(-1) ?? '', /earlier session/i)

  // Hearthstone restarts and creates a fresh Power.log for a live match
  const newSub = join(dir, 'Hearthstone_2026_12_13_20_10_00')
  mkdirSync(newSub, { recursive: true })
  writeFileSync(join(newSub, 'Power.log'), SAMPLE_BG_LOG + '\n', 'utf8')

  await new Promise(resolve => setTimeout(resolve, 120))
  assert.equal(deliveries.length, 1)
  assert.equal(deliveries[0].turn, 2)
  assert.equal(deliveries[0].gold, 4)
})

test('watchPowerLog never warns about an older truncated session when a fresh Hearthstone session has no Power.log yet', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-power-new-session-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const oldSub = join(dir, 'Hearthstone_2026_12_13_19_03_17')
  const newSub = join(dir, 'Hearthstone_2026_12_13_22_30_05')
  mkdirSync(oldSub, { recursive: true })
  mkdirSync(newSub, { recursive: true })

  // Old session hit the 10 MB cap; new Hearthstone session is in the menu (no Power.log yet).
  writeFileSync(join(oldSub, 'Power.log'), [
    SAMPLE_BG_LOG,
    'D 19:14:25.0000001 Truncating log, which has reached the size limit of 10000KB',
    '',
  ].join('\n'), 'utf8')
  writeFileSync(join(newSub, 'Hearthstone.log'), '', 'utf8')

  assert.equal(findLatestPowerLog(dir), undefined)

  const deliveries: { turn: unknown; gold: unknown }[] = []
  const statuses: (string | undefined)[] = []
  let tick = 1000
  const watcher = watchPowerLog({
    runId: 'run-new-session',
    sourceId: 'powerlog',
    generation: 1,
    logsDir: dir,
    configPath: join(dir, 'log.config'),
    pollMs: 25,
    debounceMs: 25,
    now: () => (tick += 100),
    allowed: () => true,
    deliver(candidate) {
      deliveries.push({ turn: candidate.facts.turn, gold: candidate.facts.gold })
    },
    status(msg) {
      statuses.push(msg)
    },
  })
  t.after(() => watcher.stop())

  assert.equal(watcher.truncated(), false)
  assert.equal(deliveries.length, 0)
  assert.doesNotMatch(statuses.at(-1) ?? '', /10 MB limit/i)
  assert.match(statuses.at(-1) ?? '', /start a Battlegrounds match|restart Hearthstone once/i)

  // Once the player queues into a match, Hearthstone creates Power.log in the new session folder.
  writeFileSync(join(newSub, 'Power.log'), SAMPLE_BG_LOG + '\n', 'utf8')
  await new Promise(resolve => setTimeout(resolve, 120))
  assert.equal(deliveries.length, 1)
  assert.equal(deliveries[0].turn, 2)
  assert.equal(deliveries[0].gold, 4)
})

test('watchPowerLog treats a stale (>10m) truncated Power.log as an earlier session instead of warning', t => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-power-stale-trunc-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const oldSub = join(dir, 'Hearthstone_2026_12_13_19_03_17')
  mkdirSync(oldSub, { recursive: true })
  const oldLog = join(oldSub, 'Power.log')
  writeFileSync(oldLog, [
    SAMPLE_BG_LOG,
    'D 19:14:25.0000001 Truncating log, which has reached the size limit of 10000KB',
    '',
  ].join('\n'), 'utf8')
  const threeHoursAgo = Date.now() - 3 * 60 * 60_000
  utimesSync(oldLog, new Date(threeHoursAgo), new Date(threeHoursAgo))

  const statuses: (string | undefined)[] = []
  let tick = 1000
  const watcher = watchPowerLog({
    runId: 'run-stale-trunc',
    sourceId: 'powerlog',
    generation: 1,
    logsDir: dir,
    configPath: join(dir, 'log.config'),
    pollMs: 50,
    debounceMs: 25,
    now: () => (tick += 100),
    allowed: () => true,
    deliver() {},
    status(msg) {
      statuses.push(msg)
    },
  })
  t.after(() => watcher.stop())

  assert.equal(watcher.truncated(), false)
  assert.doesNotMatch(statuses.at(-1) ?? '', /10 MB limit/i)
  assert.match(statuses.at(-1) ?? '', /earlier session/i)
})

test('inspectHearthstoneLogConfig and watchPowerLog with autoConfigure:false stay strictly read-only', t => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-readonly-cfg-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const logCfg = join(dir, 'log.config')
  const clientCfg = join(dir, 'client.config')
  writeFileSync(clientCfg, '[Log]\nFileSizeLimit.Int=10000\n', 'utf8')

  const before = inspectHearthstoneLogConfig(logCfg, clientCfg)
  assert.equal(before.logConfigured, false)
  assert.equal(before.limitLifted, false)
  assert.equal(before.configured, false)
  assert.equal(statSync(clientCfg).size > 0, true)

  const watcher = watchPowerLog({
    runId: 'run-ro',
    sourceId: 'powerlog',
    generation: 1,
    logsDir: dir,
    configPath: logCfg,
    clientConfigPath: clientCfg,
    autoConfigure: false,
    pollMs: 50,
    debounceMs: 25,
    now: () => 1000,
    allowed: () => true,
    deliver() {},
    status() {},
  })
  t.after(() => watcher.stop())

  // Neither file was created or modified without explicit opt-in.
  assert.throws(() => statSync(logCfg))
  assert.equal(readFileSync(clientCfg, 'utf8'), '[Log]\nFileSizeLimit.Int=10000\n')

  // After explicit opt-in calls, inspect reports configured=true.
  ensureHearthstoneLogConfig(logCfg)
  ensureHearthstoneClientConfig(clientCfg)
  const after = inspectHearthstoneLogConfig(logCfg, clientCfg)
  assert.equal(after.logConfigured, true)
  assert.equal(after.limitLifted, true)
  assert.equal(after.configured, true)
})
