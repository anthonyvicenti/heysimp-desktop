# Setup view

Mount `SetupView(root, dispatch)`, call `update(view)` for each host response and `dispose()` on exit. Import `setup.css` from the renderer. The original illustration is also available as `portrait(doc, name)`. The host renders its notices, labels the entire scripted preview and handles all side effects. A click sends a unique action with the current revision. The view waits for the next host update before sending another action.

## Conversation-first entry

The desktop sets `entry: 'welcome'` for a new profile. The first button, **Chat on this PC**, explains the trusted Ollama check and dispatches `checkText`. **Try a sample** opens the existing unsaved preview. **Settings** expands the advanced tools, including setup import and manual stories. An advanced setup screen only shows **Resume** when the scene contains a draft, work in progress, a prior selection or history.

The host supplies each `local` step. An installed choice goes through `selectWriter`. Multiple choices remain unselected, while a single first-line offer goes to the conversation for its own disclosure and explicit send. **Check again** requests another text check. **Manual setup** opens the advanced tools. A setup review shows the publisher, file sizes and destination before `approveSetup`. A cancellation refers to the specific operation. The host must validate every offer and keep installation independent of the sample.

Run `npm run test:area -- src/ui/setup` from the companion package for simulated views and actions. These fixtures do not establish real installation or provider availability.

## Original alpha setup without entry metadata

Text from the headless DOM render, with buttons in brackets and the two closed groups collapsed.

```text
Meet Iris
A witty lighthouse keeper who repairs clocks.
“I left the lantern on. Did you bring the paint?”
[Try a sample] [Import a setup]
Scripted preview · No account, payment or saved messages.

Who writes back?
Run on this PC
Only check or choose local apps you trust. Turn off cloud features in those apps first.
[Check this PC] [Import offline assets]
No local writer selected.
Use my story
Set it up for me

Sound
[Text only]
Voice is optional. Your writer works without sound.

Your next line
Choose a writer
Speech · Text only
Drafts stay here. This PC stores a copy of the conversation.
[Local only]
Remote providers are blocked.
```

## Recovery

With a missing local installation the device group replaces “No local writer selected” with the following content. Choose is disabled. Retry requires an explicit click.

```text
Harbor
This PC
CPU · 1.2 GB storage · No download · Offline use unverified
Missing files
Check the offline folder
[Choose] [Retry setup]
```

The fake host collected these action sequences in independent runs of `npm run test:area -- src/ui/setup`.

| Steps | Actions |
| --- | --- |
| Open empty setup | none |
| Click Try a sample twice before the next update | sample |
| Click Import a setup | previewSetup |
| Choose Reader, receive update, click Test voice | selectVoice, testVoice |
| Try a blocked hosted voice | none |
| Click Retry setup | retryInstall |

No preview emitted a send, voice test, install or purchase. The fake host had no provider or billing connections. This checks the UI boundary only.
