# HeySimp Open Companion · Linux x64 preview

Extract the whole folder. Open **HeySimp** and choose **Run** if prompted. If the file manager opens a text editor, double-click the **electron** application beside it. Keep the files together.

## Read a Battlegrounds screenshot

Open **Settings → Library → Explore Battlegrounds** and install edition 1.3.0. Choose **Start → Use this PC → Choose picture**, select a full landscape screenshot, and choose **Company → Allow once**. The built-in reader works offline. The lower board is yours. Open **What each card does** to see effects and interactions. Combat estimates can miss summons and other effects.

For a Discover pick, start with your Recruit picture. Choose **Choose next picture** for the choice screen within 90 seconds. Use **Correct** to fix a name or number. Start a new run for a different match.

## Watch a sample offline

1. In Settings, open **Library**. Choose **Explore Battlegrounds** or **Explore Cooking together**. Read the preview and install. The activity starts switched off.
2. Choose **Try a replay**. Read the request, select **Allow once**, then move through the sample with **Next**. Silence during quiet turns is expected. Use **Ask about this** or **Correct** to discuss a moment.
3. Use **Stop** on the floating companion or in the app. Select the installed copy to remove it. To try a friend's file, choose **Import a file** in Library.

The sample uses invented events and scripted replies. No sign-in, screen access or AI service is needed for it. To create a version of your own, use **Assistant → Modules → Create**. For private work, keep backups and projects separate from files you share.

## What to expect

This is an unsigned, offline-first test build. There is no public catalog or automatic update service. You can share .heymod files. Optional AI models and speech need separately installed compatible services. Check the destination and choose exactly what to share before granting access. Selected-window capture is experimental on X11. Try an ordinary test window. Avoid personal content. Live game assistance, accuracy and frame rates have not been certified.

## Removing the app

Quit the app. If you opted into Linux link handling, remove that registration before moving or deleting the folder. From this folder the optional Python 3 commands are `python3 linux_handlers.py install "$PWD/electron"` and `python3 linux_handlers.py remove "$PWD/electron"`. They change this user's default handlers for .heymod and heysimp links. They require desktop-file-utils and shared-mime-info. No handlers are installed at startup.

Delete the unpacked folder to remove the app. Your local profile remains in heysimp-open-companion under your system's configuration folder (normally ~/.config). Back it up before deleting it. Deleting that profile also removes local conversations, settings and installed modules.
