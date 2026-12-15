# Make a companion who watches a game with you

> **Player**  “I know the build is silly. I want to see how far we get.”
>
> **Companion**  “Deal. I’m rooting for the fish.”
>
> *Three uneventful fights later, the player survives on one health.*
>
> **Companion**  “Remember when we were hoping for fourth? There’s only one person left to beat.”

Build the first version as a **skill for the player's Claude Code or Codex session**. The player brings their own character, voice and AI. The creator supplies the game knowledge, the rules for when to speak and a way to read the game. This example covers Hearthstone Battlegrounds Solo. A different mode needs its own board layout and strategy sources.

| If you want to… | Start here |
| --- | --- |
| Try it in a chat | [Give the agent a practice match](#try-it-without-installing-anything) |
| Hear your existing character react | [Send highlights through HeySimp V3](#deliver-a-highlight-to-the-existing-heysimp-overlay) |
| Make a shareable module | [Prepare the Open Companion files](#package-an-activity-for-open-companion) |
| Make a different companion | [Adapt the example](#adapt-this-to-another-activity) |

## Try it without installing anything

Give a session the [example skill](examples/battlegrounds-companion/SKILL.md) and this prompt. The card names are invented.

> Follow the attached skill. Dry run only. Show the HeySimp messages you would send for quiet context and occasional highlights. In Recruit there are four players left. I have 5 HP and no armor. My board from left to right is Elm, a blurry card, Oak. Another Elm is in the shop. The next picture is identical. During Combat there's an Elm in the top row. Back in Recruit there are two players left and I have 1 HP and no armor. Same picture again. Stop. A late update says I won. Was my middle card good in this meta?

Expect one quiet baseline note, one final-two highlight and no late win announcement. The agent should call the middle card unknown, keep Oak in slot 3 and distinguish the opponent from the shop. It cannot assess the middle card's fit yet.

Next, attach a cropped screenshot from a finished game and ask **“Read each row left to right. Which card are you least sure about?”** Check the answer before asking for advice. This needs an image-capable session. Nothing needs to run inside the overlay.

For repeat use, copy the whole `battlegrounds-companion` folder into the project where the player starts their agent. Use [`.agents/skills/` for Codex](https://developers.openai.com/codex/skills/) or [`.claude/skills/` for Claude Code](https://code.claude.com/docs/en/skills). Ask that session to use the skill. Copying the folder grants no screen access.

## Decide what the player controls

Give the player a short description before they start. For a local reader and optional V3 delivery it might say the following.

> **Watch one match** · Hearthstone window only · No audio or game controls\
> This PC reads the board. If you choose HeySimp, short summaries go to your HeySimp account.\
> **Company** · **Only answer me** · **Review after the game**\
> Watching ends at match end, window loss or Stop.

This is suggested copy. Name the actual image processor, any remote recipient, potential usage cost and any saved data. A hosted vision model receives the screenshot. A local command can still call a hosted service. Offer screenshot review when a player declines continuous capture.

Keep follow-ups in the session that owns the board. “Why?” refers to the last remark. “That’s a different minion” corrects the observation and its conclusions. “Less talking” changes commentary frequency. **Mute** silences voice while keeping captions. **Stop** ends the watch. For an external watcher, stop it in its own session or control panel. The V3 eye button controls the desktop's own watch.

## Teach the agent what it sees

1. **Choose the source.** Use the player's existing window capture tool. A browser-based connector can call [`getDisplayMedia`](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia) from a user click with `{video: {displaySurface: "window"}, audio: false}`. This is a preference. Check [the returned video track](https://developer.mozilla.org/en-US/docs/Web/API/MediaStreamTrack/getSettings) for `displaySurface === "window"` and let the player verify the preview before analysis. Stop all tracks on mismatch, cancellation or exit. Never switch to the foreground app when the window disappears.
2. **Find stable frames.** Compare small local previews of relevant regions. Ignore the timer, cursor and overlay. After a meaningful change settles, examine the full-resolution regions once. Skip duplicates and keep at most one analysis in flight. Replace queued work with the newest frame.
3. **Label the phase before the rows.** In Recruit, identify shop, warband and hand separately. In Combat, keep the opponent's row separate and preserve the last Recruit board. Treat a Discover selection as temporary. Locate cards relative to the game area so resizing and re-centering work.
4. **Keep positions even when identity is uncertain.** Within each row sort by horizontal center. For centers at 24%, 51% and 76%, an unreadable middle card still occupies slot 2. Use a legible name or tooltip to confirm identity. Record visible stats and golden status separately. Avoid equating one slot with one permanent card.
5. **Remember the match in the watcher.** Keep the player's goal, the last stable state and what changed. Give each change a revision. If the shop refreshes while an answer is being written, discard the old answer. Drop pictures after analysis by default. Never pass screenshots through a text or facts field.

For live distribution check [Blizzard's terms](https://www.blizzard.com/en-us/legal/08b946df-660a-40e4-a072-1fbde65173b1/blizzard-end-user-license-agreement) and any applicable event rules. Screen visibility alone does not establish permission for real-time coaching. Use recorded games to develop and evaluate strategy review.

## Teach the agent when to look something up

Check the [card library](https://hearthstone.blizzard.com/en-us/battlegrounds/) and [patch notes](https://hearthstone.blizzard.com/en-us/news/patchnotes) for card text and changes. For a claim about popular builds, check a dated source such as [HSMonk](https://hsmonk.com/battlegrounds). Match the replay's patch, mode and available types. Save the link, date, sample size and rating bracket when available. Cache that research by patch. Search using public card names, keeping player details private.

Tell the player what was visible, then explain the tradeoff. “We had a pair. Rolling gave us a shot at the third copy, but buying the Taunt would’ve helped us survive that fight.” If only final-board data is available, say it describes players who reached that build. It cannot estimate this player's chance of getting there. If the patch is unknown, skip the ranking. Put source links in the written review.

## Deliver a highlight to the existing HeySimp overlay

Use the [connected session's tools](https://agent.heysimp.ai/SKILL.md) when the player requests HeySimp delivery. The session owns capture, analysis and lookup. The bridge carries text. The character can retell it in her own words on whichever screen is active.

| Moment | What the agent does |
| --- | --- |
| First stable board | Keep it in the session. If the player wants quiet context, call `heysimp_note`. |
| Same game state | Send nothing. |
| A milestone worth interrupting for | Send one normal `heysimp_tell`. Give the event a fresh key per match and reuse it on retries. |
| Player wants to choose a mode through HeySimp | Between games, `heysimp_ask` can present up to three choices. It blocks and can notify through quiet hours. |

In this example, the player asked for both context and highlights.

```js
heysimp_note({ key: "bg:run7:opening", text: "Four players left. You had 5 health and no armor." })
heysimp_tell({ key: "bg:run7:final-two", urgency: "normal",
  text: "You made the final two with just one health left!" })
```

For voice, select **Alert preferences → On your Desktop Overlay → Speak** for normal updates. Quiet hours and availability still apply. A [queued update](../../engine/lib/pcRelay.ts) can arrive minutes later. Use this for a comeback or recap. A timed move can become wrong before delivery, and Stop cannot recall a submitted alert.

The V3 [built-in watch](../../desktop/src/main/mind/screenSense.ts) separately examines the [display under the pointer](../../desktop/src/main/screenCapture.ts), with detailed looks at least 30 seconds apart. Selecting Codex there does not attach your skill's running session.

## Package an activity for Open Companion

[Open Companion](../src/host/README.md#external-commentary) is a separate desktop project. Its watcher runs in a test harness today. The regular build still needs a live connection to an external agent. You can prepare and validate the two public files now.

| File | What to customize |
| --- | --- |
| [Activity manifest](examples/battlegrounds.module.json) | Choose your publisher, module ID and edition. Declare `activity` with access to `facts`. |
| [Optional character setup](examples/battlegrounds.setup.json) | Replace Pip's personality or use your existing character. Match the activity's full ID and keep `start` set to `external`. |

Keep the skill and any executable connector separate. Importing these JSON files neither runs code nor authorizes capture. The setup can be shared without the activity, and the activity can be designed for any character.

Run these commands from `companion/` with Node 24.

```sh
node creator-kit/validate.mjs creator-kit/examples/battlegrounds.module.json
node creator-kit/validate.mjs creator-kit/examples/battlegrounds.setup.json
npm run test:area -- creator-kit
node examples/match/replay.ts claude --approve
node examples/match/replay.ts claude --approve stop
npm run test:area -- checks/modules
```

Both validators should exit 0. The first reports activity support. The second says **activity missing** because its sample inventory has only a writer. The [existing replay](../examples/match/README.md) uses invented snapshots and scripted text independently of those files. Expect one delivered line in the first replay and none after Stop. The last command checks the controls and connector with simulated launchers and muted audio.

### For connector authors

Use the [host example](../checks/modules/watch.ts) and [WatchOffer](../src/host/watch.ts) as references for an integration. This is an internal TypeScript interface. The connector emits an [activity event](../src/contracts/extensions.ts) over its selected transport. No public HTTP endpoint accepts it. Here the clock is simulated in milliseconds.

```json
{
  "runId": "run7",
  "source": "board",
  "id": "final-two",
  "kind": "update",
  "time": 15000,
  "expiresAt": 20000,
  "facts": { "revision": 8, "players": 2, "hp": 1, "armor": 0, "previousPlayers": 4 }
}
```

1. The launcher proposes one run with a fresh ID, source, owner, processing destination, end condition and expiry. Declare all five example fields in the offer and [read-only connector](../src/connectors/README.md). Open only after **Allow once**. Local-only mode blocks remote processing.
2. Send a quiet `observation` for the baseline. The [activity controller](../src/activities/README.md) discards its contents, so keep the history yourself. Make each `update` self-contained. Limit events to 32 scalar facts, 512 characters per string and 8,192 bytes for the whole connector message. On retry keep the original ID and timestamps.
3. In `update(event, signal)`, return one caption or `undefined`. Recheck the board revision after any wait. The host checks expiry and duplicate IDs, but a newer board can supersede an unexpired one. The host displays the caption and can call `output` for speech when unmuted. Use one delivery route per highlight.
4. On match end, signal a `status` that `ended` recognizes. On Stop, source loss or revocation cancel capture, lookups and playback. Acknowledge shutdown only when confirmed.

**The next interface to add is “Ask about this board.”** Send the player's explicit question, run ID and board revision back to the same watcher. Return a caption and optional speech for that revision. If the board has changed, anchor the answer to the earlier turn or ask which board they meant. The current host has no two-way watcher conversation. Keep ordinary chat private and let people end the activity without ending their conversation.

## Adapt this to another activity

Start with one sentence a person would be glad to hear. Write down what evidence makes it true, when it becomes stale and when to stay quiet. Replace the board reader, sources and examples in the skill. For a video companion, the source could be one selected tab, the revision a playback position and the stop condition navigation away. Keep the same controls and test a duplicate, a wrong source, an interruption and a late reply before sharing.

Give the example folder to Claude Code or Codex with a brief like this one.

> Help me make a skill for watching cooking tutorials together. Use only the video frames I supply for now. Remember which step we're on and point out a change in technique when I ask. Stay quiet through repeated footage. Explain what you could see and what you're unsure of. Keep my existing character. Write a sample session, the skill and a dry run with expected replies. List the tools a live version would still need. Leave capture, installation and delivery off.
