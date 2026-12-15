# Battlegrounds · One more round

Use the [edition 1.3.0 module](battlegrounds.heymod) with this build of Open Companion. The module declares the observations it needs. The host includes the reader, card guide and strategy code. Installing the file in an older app will not add those features. The [editable draft](module.json) and the shipped file describe the same activity.

## Ask Codex or Claude Code

Choose **Start → Connect Codex → Use signed-in Codex**. With a compatible
Codex installation signed in through ChatGPT, HeySimp can start turns on its
own for this activity. You can close the original chat. Select a source,
review the observations and choose **Allow once**. Ask a question with
**Ask about this**. Choose **Quiet** for questions only. Each question or
automatic reaction uses your Codex account. Images stay on this PC.
**Disconnect** cancels pending work and ends the session. Your voice and
chat settings stay the same.

For the manual option, copy the Codex or Claude Code prompt and paste it
into your open chat. Confirm matching codes before choosing a source and
reviewing access. This path relies on an active chat turn. **Stop** ends it.

## Review a board on this PC

1. Open **Settings → Library → Explore Battlegrounds → Install**. For a single older local edition, choose **Review Battlegrounds update**. You can also choose **Update** on a local copy and select the new file.
2. Choose **Start → Use this PC → Choose picture**. Pick a clear full-board PNG or JPEG up to 8 MiB. Use a landscape screenshot with the entire play area and both edges visible. The reader works best at 720p or higher. For approved recordings, **Choose window** is experimental on Linux X11 and Windows. Use a picture if you cannot verify the window preview.
3. Leave the built-in reader selected. Review access and choose **Company → Allow once** for automatic captions. The default reader needs no sign-in, online lookup or model. **Quiet** waits for questions. **Review** saves highlights for **Finish**. A separately configured voice can speak the short verdict while the details stay on screen.
4. Open **What each card does** to see abilities, interactions and matchup risks. **Ask about this** accepts questions like “Who looks ahead?”, “What does their fourth minion do?”, “How does my board work together?” or “Which pick fits my build?” Use **Correct** for a bad reading. A slot can be entered as `Golden Kaboom Bot 4/4 [deathrattle]`. A question mark preserves an unknown name or stat.
5. For a choice popup, show your Recruit board first, then use **Choose next picture** within 90 seconds. Both pictures must be from the same run. Each is selected individually. The coach labels a previous warband and keeps the options independent. Start a new run for a new game.
6. Use **Stop** to clear the reading and end access. A live run ends after 30 minutes, 180 changed pictures or 60 replies. Stop and revocation discard late work, including a file picker returning after you have left.

**Combat.** Your board is the lower row. The coach compares visible stats, targeting, Taunt, shields and supported combat effects over 96 repeatable trials. It allows for board space, fixed summons from 25 minions, some aura changes, shield resets and effects such as Golden Kaboom Bot’s two separate hits. Open **What each card does** for the Deathrattles the estimate includes and leaves out. An opening formation can help evaluate the following Recruit phase. The coach withholds a projected lead from leveling advice when the opponent has a visible Deathrattle it cannot resolve.

In a classic Beast lineup, Baron Rivendare repeats Deathrattles, Khadgar multiplies summons that have room to land, and Mama Bear buffs each new Beast. The original Tier 5 Goldrinn buffs friendly Beasts that are alive when it dies. The simulator leaves later versions of that buff out of its estimate.

On the Season 2 Dragon boards below, Atramedes hits the target and its neighbors before trading. Two adjacent shields can both break. Killing two Spawns of N’Zoth this way can also give the opposing Cave Hydra +2/+2. On the friendly side, a Golden Nether Drake gives twice the Attack in a single event. Two ordinary Drakes trigger Whelp Smuggler twice. The coach explains the end-of-turn gains separately from combat so the same buffs count once.

The simulator handles Security Rover and Imp Gang Boss summoning allies after taking damage. A Rover summon can restore Cobalt Guardian’s shield if the board has room. The older Golden Bristleback Knight has Mega-Windfury and one Frenzy refresh. A still frame cannot prove whether that refresh has already been used.

The verdict is directional. A fight in progress may already have lost units or used up abilities. If a hit covers several portraits, the coach can report how many stat pairs it can read on each side. It withholds a winner call and a strength estimate for leveling while a detected hit resolves. Random summons such as Sneed’s Old Shredder, Reborn, hero powers, enchantments, simultaneous trigger order and other unsupported effects can reverse the result. The reader cannot recover a damaged minion’s original maximum Health from the current number.

**Recruit.** The coach checks spendable gold, visible upgrade and refresh prices, board space, shop costs, possible triples and pairs, health and recent combat strength. For example, at Tier 3 with 5 gold, an upgrade costing 5, a strong recent fight and six higher rivals, it can advise leveling to Tier 4 now with 0 gold left. If the shop completes a triple or survival is at risk, the recommendation can change.

With one regular Sewer Rat and two more in the shop at 3 gold each, the coach can reserve 6 gold for the triple. A held Deck Swabbie with Brann on board can reduce a 5-gold upgrade to 3 before you spend a coin. Advice also checks several Tavern spell targets and self-damage triggers, including Wrath Weaver when you play a Demon. Hidden buffs and unsupported cards can still change the cost or risk.

Stars above an offer show that card’s tier. Your upgrade button and rival profiles provide separate evidence about player tiers. On a recognizable classic board a matching shop print can help identify a portrait shared with a Timewarped card. For example, with Goldrinn on the board, in hand and in the shop, the coach can spot a triple. In a final duel with 2 gold, it can suggest a specific sale to cover the missing gold and explain which summons still fit. Check that the copies are regular and that you have time to finish the play.

**Time left.** Edition 1.3.0 can read the English Recruit clock after you approve the updated fields. Ask “How much time is left?” The number describes the captured frame. The coach does not count down between readings. With six seconds or less showing it favors short moves. It can recommend freezing a triple to avoid pulling the pair off your board before you can replay it. An obscured clock or missing “s” can leave the time unknown.

**Positioning.** At 0 gold with an empty hand, a shielded attacker may still be worth moving. For example, the coach can suggest moving Cobalt Scalebane ahead of Replicating Menace so Scalebane can attack before Unstable Ghoul strips its shield. Ask “What order should I use?” for the risks if your opponent attacks first.

**Hand and Discover.** Editions 1.2.0 and later can use the current hand in Recruit and Discover. With Sewer Rat in hand, Scourfin can be a useful pick even if the popup hides your board. A Gold Coin only contributes to a purchase after you cast it. A raised English Triple Reward can show its own Discover tier. Correct a clear print with `Triple Reward [tier 2]`, or use `Triple Reward` if the number is covered. Ask “What should I play from my hand?” to check available slots, token space and Magnetic targets.

The reader recognizes an empty tray, some hands of one to three cards, and a five-card arrangement with the rightmost minion raised. In a two-card hand, raising the rightmost Triple Reward can still leave enough text to identify Replicating Menace on the left. With Security Rover and Cobalt Guardian on board, the coach can explain why attaching Menace to Rover helps restore Guardian’s shield. Unreadable slots stay blank. Small portraits can lack readable stats or a clear Golden frame. Only the current picture supplies hand information. Combat omits the hand. Older editions restrict it to Recruit until you review the update.

**Rival tiers.** On a standard solo board, the reader counts surviving players and checks for tier announcements beside their portraits. It can also match a classic open profile to its portrait and read the Tavern stars. Placement alone reveals no tier. With an approved window in Recruit or Discover, leave each profile visible until the caption updates, then return to the board. Ask “What are my opponents’ tiers?” Each sighting lasts up to 20 seconds while the same hero stays in that slot. A selected picture stands alone. Earlier editions restrict lobby access to Recruit.

The coach gives a percentage only when it knows every living opponent’s tier. At Tier 3, six higher opponents out of seven means 86% are ahead on levels. If only two are visible, the coach says how many are unknown. You can supply levels for a single question with “Should I level? Rival tiers 4,4,4,5,4,4,3.” Enter one per living opponent and use `?` for a missing one. Small or fading announcements, ambiguous portraits, Duos and unfamiliar layouts can leave tiers unread.

**Limits.** The primary target is the standard solo board. Cropping, phone layouts, animations, occluded units, shared art, hero-specific rules, unusual prices and later patches can cause missing or incorrect reads. The built-in reader does not reliably identify the current turn, all buffs, heroes, trinkets or every choice layout. It never controls the game. An optional installed Ollama vision model can fill gaps in a chosen picture and try unfamiliar layouts. A recognized board can deliver a local caption before that pass finishes. The model request has a 7.8-second cancellation deadline. Model, window and voice latency depend on the device. Check the activity's declared destinations for any adviser or voice you select.

## Run a local check

From `companion/` with Node 24 and the package dependencies installed, run the commands below. The headless picture tool uses Python 3 and Pillow as the decoder, plus JSDOM for the caption panel. Neither is needed by the packaged app. It prints the visible facts, slots, card notes and elapsed time as JSON per picture. It returns a nonzero status if it cannot give a caption or a reading reaches ten seconds. It makes no network requests.

```sh
node examples/match/review.mjs /path/to/combat.png
node examples/match/review.mjs /path/to/recruit.jpg /path/to/discover.png
npm run test:area -- src/battlegrounds
npm run test:area -- src/activities
npm run test:area -- src/capture
npm run test:area -- examples/match
```

The [reader](../../src/battlegrounds/reader.ts) uses geometry, color and digit masks plus small normalized portrait descriptors. The [coach](../../src/battlegrounds/coach.ts) consumes approved slot strings and facts. Unknown identities never receive an invented ability.

The [card index generator](../../scripts/battlegrounds-cards.py) pins five English [HearthstoneJSON](https://hearthstonejson.com/) releases with checksums. They cover build 260263, launch build 35747, some alternate prints in 187190 and selected cards from [the first Dragons patch](https://hearthstone.blizzard.com/en-gb/news/23312587) in [build 42174](https://api.hearthstonejson.com/v1/42174/enUS/cards.json) and [Season 2 build 148211](https://api.hearthstonejson.com/v1/148211/enUS/cards.json). The [portrait generator](../../scripts/battlegrounds-portraits.py) uses [card art references](https://hearthstonejson.com/docs/images.html) and stores only numeric descriptors. No screenshot or artwork is included. For historical game rules, see [Blizzard’s introduction to Battlegrounds](https://hearthstone.blizzard.com/en-gb/news/23156373/introducing-hearthstone-battlegrounds).

### Check published screenshots

The optional [photo regression](check-photos.mjs) takes local paths, makes no network calls and checks each picture in a separate review. Supply the original images in the order below. These checks cover the named examples, including the intended response to obscured gold. Results on unseen boards can vary.

| Picture | What the check verifies |
| --- | --- |
| [Classic combat](https://cdn.mos.cms.futurecdn.net/8NUEh4p44cpBNsi5V57yBV-1916-80.jpg) from [PC Gamer](https://www.pcgamer.com/hearthstone-battlegrounds-open-beta-has-begun-with-free-packs-for-playing/) | A seven-minion Demon build against six Mechs. All names, 26 stats, hero health, living players, Taunts and shields. |
| [Shields](https://youre.outof.games/media/uploads/58/b7/58b75fa7-c982-4bc2-a208-c7401c1795f0/denathrius-008.jpg) and [Hydra](https://youre.outof.games/media/uploads/e7/d7/e7d74bff-f50a-4bfc-95c8-b9937709ee91/denathrius-009.jpg) from [Out of Games](https://outof.games/news/5352-tales-from-hearthstone-battlegrounds-smuggled-nether-dragons-with-sire-denathrius/) | Two more fights with 27 slots in total, separate interactions and different buffs from the Drakes. |
| [Blizzard Discover](https://blz-contentstack-images.akamaized.net/v3/assets/bltc965041283bac56c/blt9665fc19c41433af/651c766e73d19153c5b7f940/midgameshop.PNG) | All three offers and the Scourfin pick with Sewer Rat in hand. |
| [Late Recruit](https://cdn-ak.f.st-hatena.com/images/fotolife/s/sato9kado/20240424/20240424221948.png) from [Sato’s guide](https://sato9kado.hateblo.jp/entry/bgbeginnersguide) | Four-digit stats, a one-gold spell and a hand covering the first balance digit. |

```sh
node examples/match/check-photos.mjs classic.jpg shields.jpg hydra.jpg discover.png recruit.png
```

The lower row looks favored in all three combat pictures. The check swaps the two observed formations and hero health values and requires the coach to favor the upper row each time. These are three screenshots and three additional checks of the coach’s reasoning on the same data.

## Try the scripted replay

Choose **Try a replay → Company → Allow once**. The invented opening has four players and 5 HP. Elm appears on the opponent’s row during combat. One reaction fires on returning to Recruit at two players and 1 HP. Advance again to confirm that an identical reading stays quiet. Ask “Why?” or “What was in slot 2?” Correct the second slot to Golden Elm and ask again. The tests compare the exported bytes against the draft, verify 12 steps across three examples, and exercise late replies and cancellation. Replays stay separate from screenshot analysis.

## Earlier connector rehearsal

See the [activity author guide](../../creator-kit/activities.md) for a sample agent skill, card positions, strategy sources, user controls and how to package a separate activity.

Run from `companion/` with Node 24. Both launcher names describe simulations. All boards and reply text are invented. The fixture opens no game, screen, vendor client, account, network connection or audio device.

```sh
node examples/match/replay.ts astra --approve
node examples/match/replay.ts claude --approve
node examples/match/replay.ts astra
node examples/match/replay.ts claude --approve stop
node examples/match/replay.ts claude --approve disconnect
npm run test:area -- examples/match
```

`request(kind, {runId, source})` gives the host a pending activity to show before the start decision. Use a fresh run ID for each real run. The command uses a fixed ID per launcher in an isolated process. Only approve the selected launcher, board and run after checking current grants and the route. In this rehearsal `--approve` stands in for that decision. Without it, the request is visible, P5 remains idle and the producer never starts.

`launch(kind, {runId, source, approved, startMs, signal})` runs the fixed `producer.ts` in a separate Node process. The optional AbortSignal cancels generation. The optional integer start time defaults to zero. Each returned frame has an absolute arrival time `atMs` and an F2 `event`. Raw snapshots stay inside the child. Its bounded batch finishes before replay begins. Treat the identifiers as synthetic public values since they cross the example's command line.

`replay.ts` exercises P5 directly. The I4 fixture should pass these frames through the selected M3 connector first. Advance the clock to each arrival, recheck the current binding and route, and deliver only accepted events to P5. Stop P5 on match end, Stop, revocation or loss of contact. Once replay has begun, discard remaining frames on Stop. Keep example imports out of normal startup.

## Earlier connector trace

| Milliseconds from start | Result |
| --- | --- |
| 1 | Running status |
| 5 | Quiet baseline of four players and 5 HP |
| 8 and 10 | Identical snapshots suppressed inside the producer |
| 15 | Final two at 1 HP, one pending update |
| 16 | Same occurrence ID and timestamp, rejected as duplicate |
| 18 | One scripted reaction delivered in the normal run |
| 30 | Update observed at 17 and expired at 20, rejected |
| 35 | Match end status, then stopping and idle |

The Stop and disconnect cases hold the reply until 40 ms. At 35 ms Stop preempts the final frame. P5 returns inactive for that frame and delivers zero replies. Confirmed Stop ends idle. Simulated disconnection leaves termination unconfirmed. These exercise the activity part of A13 and A14. I4 verifies the mute control, connector and personal conversation independently.

## Evidence still needed

Verify each vendor's supported launch and approval interface independently. Obtain the game source owner's permitted data interface, version, event schema and clock semantics. Verify the selected source, processing destinations, stable occurrence IDs, expiry, mute, revocation, Stop acknowledgment and disconnect during an in-flight reaction in an authorized real session. The synthetic replay establishes no vendor compatibility or rights to capture game data.
