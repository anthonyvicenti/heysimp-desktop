# HeySimp core

Her replies, memory, characters and voice, in plain TypeScript: no React
Native, no Expo, no Electron, no Node-only APIs. The phone and web app run it
directly, the desktop bundles it (`desktop/shared/`), and both Workers import
parts of it by relative path. The app passes in its signed-in Supabase client
and a `fetch`; the core talks to the chat Worker (models, voices, spending)
and to Supabase (the person's own rows, behind row level security), and to
nothing else. The schema it reads and writes is
the HeySimp account schema.

Nothing here may import from outside this folder:
the platform-free core invariant fails if a file does.

## Layout

| Folder | What it holds |
|---|---|
| `chat/` | One reply (`reply.ts`): what is read, the prompt, the stream, what is stored. |
| `context/` | The context plan (`plan.ts`): one budget for everything a model is shown. |
| `memory/` | Reading conversations for what to remember, recall, the briefing, forgetting. |
| `characters/` | Characters, presets, drafts, the stock voices. |
| `voice/` | Her feeling for a line, the direction her voice is given, sentences. |
| `mind/` | The prompts her judging uses (shared with the Worker) and `voiceOut.ts`, the one queue for what she says unasked. |
| `contract/` | What crosses to the Workers, declared once: `chat.ts` (chat Worker bodies), `hub.ts` (the hub's shapes, frames and lists), `tuning.ts` (avatar tuning ranges). |
| `limits.ts`, `chatModels.ts` | Bounds and the model list the apps and the Workers must agree on. |
| `store/`, `worker/` | The Supabase store and the chat Worker's client. |
| `testing/` | An in-memory `Store` and stand-ins for the Worker. |

The Workers import `contract/`, `limits.ts`, `chatModels.ts`, the voice list
and the mind's prompts, so a shape, a limit or a list changed here changes
on both sides, and a mismatch is a type error or a failing test there.

## Starting it

```ts
import { fetch as expoFetch } from 'expo/fetch';
import { createCore } from '@/core/index.ts';

const core = createCore({
  supabase,                         // the signed-in supabase-js client
  userId: session.user.id,
  workerUrl: WORKER_URL,
  fetch: expoFetch,                 // must stream; RN's global fetch does not
  getToken: async () => (await supabase.auth.getSession()).data.session?.access_token ?? null,
  timezone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
});
```

`core.store`, `core.worker`, and these:

| Call | What it does |
|---|---|
| `core.reply({ characterId, message, feature, joinedAt?, expressions?, context?, update?, messageNote?, signal? })` | Iterate the returned `Replying` for sentences as they are written. Its `done` resolves with `{ text, emotion, usage, message, answer, interrupted, sentences }`. Chat stores her answers automatically. An unsolicited chat `update` is a draft until the app calls `keep([])` when delivering it, after `done`. On a call `keep(playedIndexes)` stores what was heard. Use `message: ''` for a call greeting or an `update`. The prompt accepts `context` sections or a function that returns them after `messageNote` settles, so it reflects any watch change made by this turn. |
| `core.readDue(signal?)` | Reads conversations that have gone quiet (16 unread lines, or 90 s since the last) for what to remember, and sums them up. One pass runs at a time: a call while one is running is given that pass. A reading takes its conversation under a lease (`store.claimReading`), so one device reads it at a time, and one that stopped part of the way is taken over from after 5 minutes. It shows the model the oldest unread lines, as many as fit one prompt and ending between a line of hers and one of theirs where it can, and ends with one write (`store.endReading`): what was learned, the summary of the stretch, and those lines as read. That write is refused whole when the lease is no longer this reading's, so a line is marked read only together with what was learned from it, and what was learned is written once. It is refused as well when a line the reading was shown, or the summary it carried on, has been erased since it took them (they had something forgotten while the model was being asked): what was erased is not written back, and the conversation is read again as it now is. It is refused too when the conversation's memories have changed since the reading took it: the person put one right, added or deleted one (the database counts every change to them, whoever makes it), so nothing learned with the old ones in front of the model is written over theirs. When they asked in the stretch for something to be forgotten, what holds it is gone through as the reading goes, which only reads, and erased by that same last write: memories, summaries and lines, in the stretch or long before it, the request among them. Until that write nothing is gone, so a reading that fails, is stopped or is taken over part of the way has erased nothing and still has the request to read again. What the pass's allowance does not reach is written in the same write as still waiting, with where it got to, and the next pass goes on with it before reading anything new; a stretch read while something is waiting is not summed up. An answer that cannot be read (not the JSON asked for, cut off before its end, an object with none of what was asked for in it, or one whose `forget` cannot be carried out as it stands: not text or a list of text, an item that names nothing, or more than 6 things) marks nothing read: the reading is tried again on about half the lines, and the size that worked is kept with the conversation for the next reading. A reading that fails waits 5 minutes. One line of theirs the model gives no readable answer about after three tries (5 and then 30 minutes apart) is set aside: left out of later readings and never marked read, so it cannot stop what comes after it from being remembered. A pass has one allowance for everything it reads and forgets (12 requests to the model, 2 minutes), and starts no request past it; what is left waits for the next pass. Returns one count per reading (`setAside` among them). Call it after a reply, when a call ends, and when the app comes to the front. |
| `core.embedPending()` | Gives embeddings to memories without one. |
| `core.forget(characterId, what, signal?, also?)` | Forgets something for real: the memories, summaries and lines that say it. It takes the conversation (`store.holdReading`), so a reading that is out writes nothing and cannot put it back; goes through, a page at a time, everything that shares a word with it and the twenty memories nearest it in meaning, all of which are shown whatever is picked on the way (lines newest first, a long line shown by the parts of it that hold the words); and erases everything picked in one write (`store.endReading`), with the memories named in `also`. It goes as far as one pass's allowance: what is left (`more`) is written, in that same write, as waiting with the conversation, and `readDue` goes on with it. If a page cannot be asked about, the conversation is taken, or its memories are changed before the write, nothing is erased (`ForgetFailed`). |
| `core.draftCharacter({ idea?, soFar? })` | A character written from a few words, or the one so far improved. Nothing is saved. |

When a stretch contains both a request to forget and new facts, the reader
screens proposed additions, replacements and edits against every topic
before searching older history. At the pass limit it can save a private
review with a one-hour expiry. The exact input stays unread and the next
pass resumes at the next proposal page. The database checks that the source
lines and carried summary still exist and that the memory revision still
matches. A reading extracts at most 200 lines. The extra line helps find a
turn boundary and stays out of the checkpoint.

A repeated instruction in chat or on the Memories screen searches the topic
again from the newest line, including edited facts, summaries and fresh
semantic matches. It keeps the position of other queued topics. Automatic
continuation uses the saved cursors and the next proposal in a paused review.

Before ranking notes by meaning, erasure takes one list of the character's
unindexed notes under the current lease. The list includes superseded notes
and is bounded by 400 current and 200 historical notes. The same review
model screens up to 15 at a time. Only its picks and the explicitly selected
note are deleted. When the pass runs out, the saved IDs prevent repeat
reviews and the next pass can still find notes indexed in the meantime.
Keyword-only requests and the normal indexing job keep their original scope.

Automatic cleanup waits at a search page containing unread lines outside
the accepted stretch, including neighbouring lines. The next reading can
extract their instructions and screen their proposals before cleanup
continues. An approved edit overwrites the old wording. A replacement is
created before the predecessor is erased, even if both changes commit
together. Apply the HeySimp database migrations
before deploying this reader.

Characters (`characters` export, `characters/service.ts`): `checkedDraft`,
`createCharacter`, `updateCharacter`, `addPreset`, `presets`,
`activeCharacter`, `speakLine` (her voice for a line, falling back from a
voice they made to the stock one when HeyGen will not), `previewVoice`,
`cloneVoice`, `sampleKind`. Archiving and restoring are `store.archiveCharacter`
/ `store.restoreCharacter`. The person's voices are `worker.listVoices`,
`worker.cloneVoice`, `worker.deleteVoice`; a character speaks with one as
`voice: 'own:<id>'`.

Everything else (profile, messages, memories, episodes, calls) is on
`core.store` (`store/store.ts` documents each method).

## What she is shown: the context plan

Everything in a reply's prompt is a section with a rank: who she is and the
message being answered (never cut), the recent conversation, what she is
following (a call she listens in on, their screen), her memories, the picture
of their computer, summaries of earlier conversations. `context/plan.ts`
shares one budget among them (`PROMPT_BUDGET_CHARS` in `chat/reply.ts`, under
the Worker's limit for a request). When everything fits, which is the usual
case, nothing changes. When it does not, the least important give way first:
a section with a `floor` is told in less (its own way: the conversation keeps
its newest lines, memories the ones that matter most), one without is left
out whole.

An app adds to her prompt by passing `context: ContextSection[]` to
`core.reply`, each with a name, a rank from `RANK`, its text, and optionally a
`floor` and a `shorten`. A new source of context is one more section, not a
new cap somewhere else. Nothing is lost by a section giving way: the store
keeps every line, and what no longer fits word for word is there as episodes
and memories.

## Errors

- `WorkerError` with `kind`: `unauthorized`, `not_invited`, `daily_limit`
  (`retryAt` is the person's midnight), `rate_limited` (`retryAfterSeconds`),
  `bad_request`, `not_found`, `upstream`, plus the app's own `network` (Worker
  unreachable) and `cut` (a reply's stream stopped before its end).
- `ReplyFailed`: no usable reply. Their message has been taken back out, so
  they can send it again.
- `StoreError` with `kind`: `too_many_characters` (20), `archive_full` (200),
  `memory_full` (400 written by hand), `memory_is_history`, or `failed`.
- `CharacterProblem` with `field`: a character or a recording that cannot be
  saved or sent as given.
- `DraftFailed`, `ForgetFailed`: the model gave nothing usable; try again.
- An `AbortError` when your signal stopped it. A stopped reply does not
  reject: `done` resolves with `interrupted: true`.

## How a reply is kept

- Typed: their line is stored, then hers when it is done. Stopped partway, what
  was written is stored (they saw it). If the reply is read aloud and the voice
  is stopped, call `store.setHeard(answer.id, heardChars)`.
- On a call: their line is stored at once; hers only when the app calls
  `keep(indexesOfSentencesPlayed)`, as far as it was heard, with the rest kept
  as `unsaid`. `keep` also stops a reply still being written (barge-in). When
  the call ends, `store.addCall(characterId, { startedAt, endedAt, endedBy,
  midSentence })` lets her know next time how it ended.
- A failed reply takes their line back out, except on a call once she has
  started speaking.

## Tests

`npm --prefix mobile run test:core` (the core only) or `npm --prefix mobile
test` (everything). `testing/memoryStore.ts` is an in-memory `Store` and
`testing/fakes.ts` stand-ins for the Worker, for tests here and in the app.

Tests run the `.ts` files as they are, through Node's type stripping, so the
core (and anything else a test imports) uses no parameter properties, enums
or namespaces, and relative imports carry the `.ts` extension.
