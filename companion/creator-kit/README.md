# Create a desktop activity

Use the [v2 module guide](module-guide.md) to remix a replay, work with Claude Code or Codex, check a draft and share one .heymod file. The following v1 guide covers separate character setups.

# Share a character in a file

To build something a character can do, follow [Make a companion who watches a game with you](activities.md). The Battlegrounds example includes a Claude Code or Codex skill, optional character setup, activity manifest and offline rehearsal.

1. In `companion/` with Node 24, copy [the template](template.setup.json) to a new JSON file. Edit the title, your public creator name, character name, role and opening. Use only writing you may redistribute. Initials work without a portrait.
2. Keep the writer choice on Ask. [Free setup](examples/free.setup.json) shows how to suggest a voice language or portrait. For an optional activity use `{"kind":"activity","optional":true,"pack":"example.studio.match","start":"external"}`. Opening a file cannot start a connector.
3. Run `node creator-kit/validate.mjs creator-kit/examples/free.setup.json`, substituting your filename. The example inventory has a writer, no voice or extra packs. Exit 0 means valid and compatible. Optional gaps stay visible. Exit 1 means correct the reported field or file. Exit 2 means an incompatible edition. Restore the previous file and check host support before issuing a corrected edition. The validator opens one file for reading. It never loads providers or installs content.
4. Send the setup JSON directly to a reader. They choose **Library** and import the file locally. They can import just the character, choose an installed writer and keep sound off. No account, catalog or app change is needed.

## A separate paid edition

Try `node creator-kit/validate.mjs creator-kit/examples/paid.setup.json`. This public character suggests the same optional Harbor pack. Validate [the preview](examples/preview.module.json) and [full edition metadata](examples/paid.module.json) separately. Keep publisher ID `example.studio` and module ID `harbor` stable across releases. Change the edition for a new release. Use your own publisher and pack names when publishing. The setup references the public identity `example.studio.harbor`. An edition name grants no rights.

The examples contain original public text and use initials. The full metadata describes a portrait and device voice. No paid files are distributed. Keep restricted assets, private backups, receipts and local identifiers out of both files. A recipient without proof can keep the public character. Installation leaves providers off. Review access separately.
