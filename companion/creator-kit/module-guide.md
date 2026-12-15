# Teach a companion a new activity

Start in **Assistant → Modules → Create**. Pick a template or remix a module that permits it. Choose what to watch and describe when to speak. Save the draft privately. A module file leaves the character, voice and AI choices with the person using it.

## Make the first change

Try the [Battlegrounds draft](../examples/match/module.json). Its first rule celebrates a move from more than two players to exactly two at one health. To celebrate top four instead, select the remaining-player field, change the threshold to 4 and remove the health condition. Choose once per run. Write a short celebration. Include a five-to-four reading in your examples, then another four. Expect a single reaction. Include an unknown reading and check that it stays quiet.

Run the replay. Inspect each decision, including quiet steps. A passing replay checks the rules on your supplied observations. It cannot measure whether a camera or vision model recognizes a real board. Use invented names and numbers. Keep personal examples, screenshots and credentials outside the public recipe. Recheck the exported file before sharing.

## Target a specific game or app

Visual modules can add an optional `target` block inside `recipe.reader` so HeySimp automatically detects the open game window and tailors the setup screen (for example **Watch League of Legends** instead of a generic window picker):

```json
"target": {
  "name": "League of Legends",
  "windows": ["league of legends", "league client"],
  "hint": "Run League of Legends in borderless or windowed mode so HeySimp can watch your match."
}
```

- `name` — Display name of the game or app shown in the **Watch \<name\>** button and window picker.
- `windows` — Optional case-insensitive window title substrings used to detect the open app and pre-select it at the top of the window picker.
- `hint` — Optional short setup note shown before the player selects the window.

## Use a coding assistant

1. Choose **Build with AI**, select Claude Code or Codex and export a new project folder. Check the files before opening them with your chosen assistant. No agent connects automatically.
2. Use the prompt from BRIEF.md. Add a specific change such as “Celebrate top four once and wait for questions after that.” Ask the assistant to edit module.json. GUIDE.md and schema.json explain the format. examples.json contains the original synthetic examples and expected decisions for comparison.
3. Select the returned module.json for review. Check changes to fields, sources, rules and replay outcomes. Apply only to the exact draft revision sent. When that draft has changed, keep both versions, export the current one again and ask for a fresh edit. The [sample return](examples/top-four.returned.json) is a hand-authored example for the unchanged Battlegrounds draft. A remix has its own identity and credit.
4. **Export file** produces a single .heymod. An optional skill is a separate text export for manual review. A module cannot install it. Never put an unreviewed file in an agent's automatic discovery folder.

## Command-line tools

From companion/ with Node 24, choose an unused project name.

```sh
npm run module -- init tavern
npm run module -- check tavern
npm run module -- replay tavern
npm run module -- pack tavern
```

The first command creates a credited remix. Edit tavern/module.json, then repeat the last three commands. To use an exported desktop project, replace tavern with its folder and skip init. The same commands work with `node scripts/module.mjs` in place of `npm run module --`.

Check validates the structure and field references. Replay checks expected rule IDs under a simulated clock. Pack repeats both checks before replacing tavern.heymod. Every build reads only the editable module.json. Repeated builds of an unchanged document produce identical UTF-8 bytes. Errors identify the relevant field or example and return a nonzero exit status. Fix the draft and run the checks again.

For an update, preserve the public ID and choose a newer three-part numeric edition. On the receiving computer select the installed copy to update. A fresh file import creates an independent copy. Try a replay before approving any source. If your activity needs a missing connector, share the sample while the separate adapter is reviewed.
