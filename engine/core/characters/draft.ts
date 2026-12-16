/**
 * A whole character written from a few words. Port of
 * v3/app/characters/draft.py, without its web look-up of named characters
 * (research.py), which is system 2's for now: the writer works from what it
 * knows.
 *
 * "A fiery tsundere" in; a name, a personality, a background, a way of
 * talking, a voice and the app's traits out, for the person to read, change
 * and save. Given a character so far, it improves that one instead. The
 * sheet is plain text between tags, not a tool call: asked to pass a few
 * paragraphs as tool arguments, the model ran the fields into one another
 * about half the time (December 2026).
 *
 * Nothing here saves anything. What comes back is a suggestion.
 */
import {
  MAX_BACKSTORY_CHARS,
  MAX_CHARACTER_NAME_CHARS,
  MAX_PERSONALITY_CHARS,
  MAX_SPEAKING_STYLE_CHARS,
  MAX_TAGLINE_CHARS,
} from '../limits.ts';
import type { CharacterDraft } from '../types.ts';
import type { ChatMessage } from '../worker/client.ts';
import { abortError, isAbort } from '../worker/errors.ts';
import { type Chat, withTimeout } from '../worker/ask.ts';
import * as traits from './traits.ts';
import { DEFAULT_VOICE, describeVoice, isStockVoice, STOCK_VOICES, voiceLike } from './voices.ts';

export const MAX_IDEA_CHARS = 600;
/** The whole draft. The person is watching a spinner. */
export const DRAFT_TIMEOUT_MS = 60_000;
/** Model requests made for one draft. */
export const MAX_ROUNDS = 4;
// The stored limits are in characters, which a model cannot count, so the
// writer is given them in words, with room for a sheet that runs over.
const CHARS_PER_WORD = 7.5;
/** What the writer keeps a personality to: well under what a person may write. */
export const PERSONALITY_WORDS = 110;

export const FIELDS = ['name', 'tagline', 'voice', 'types', 'personality', 'backstory', 'speaking_style'] as const;
type Field = (typeof FIELDS)[number];
const ANY_TAG = new RegExp(`</?(?:${FIELDS.join('|')})>`, 'gi');
// A field runs to its closing tag, or failing that to the next field or the end.
const FIELD = Object.fromEntries(
  FIELDS.map((name) => [name, new RegExp(`<${name}>([\\s\\S]*?)(?:</${name}>|<(?:${FIELDS.join('|')})>|$)`, 'i')]),
) as Record<Field, RegExp>;

/** No usable character came back. The message is for logs, not the person. */
export class DraftFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DraftFailed';
  }
}

const words = (chars: number): number => Math.floor(Math.floor(chars / CHARS_PER_WORD) / 5) * 5;

const TYPES_OF: Record<traits.TraitGroup['id'], string> = {
  nature: 'What they are like (one to three)',
  bond: 'How they are with the person (at most one)',
  speech: 'How they talk (at most one)',
};
// A writer that gives a trait by the word on its button means the trait.
const TRAIT_NAMED = new Map<string, string>();
for (const group of traits.GROUPS) {
  for (const trait of group.traits) {
    TRAIT_NAMED.set(trait.id, trait.id);
    TRAIT_NAMED.set(trait.label.toLowerCase(), trait.id);
  }
}

function typesOnOffer(): string {
  return traits.GROUPS.map(
    (group) =>
      `${TYPES_OF[group.id]}:\n` +
      group.traits.map((trait) => `- ${trait.id}: ${trait.label}. ${trait.about}`).join('\n'),
  ).join('\n\n');
}

/** The traits a writer chose, from what it put between the tags. Unknown words are dropped. */
export function typesFrom(written: string): string[] {
  const named = written
    .split(/[,;\n]/)
    .map((word) => word.trim().replace(/^[ .]+|[ .]+$/g, '').toLowerCase())
    .filter((name) => TRAIT_NAMED.has(name))
    .map((name) => TRAIT_NAMED.get(name)!);
  return traits.known(named);
}

export function writerInstructions(): string {
  return `\
You write characters for a companion app. Someone describes who they would like to talk to, in \
a few words or a few sentences, and you turn that into a complete character: a person with a \
name, a way of being with people, a life and a way of talking that is theirs. They will read \
what you write, change what they like, and then talk to that character by text and on voice \
calls, often for months. The character's replies are written by another model that is handed \
your sheet as "who you are", so the sheet is everything that model knows about them.

What makes a sheet worth having:
- It is specific. "Sarcastic but caring" could be anyone. Say what they tease about, what makes \
them drop the act, what they do when they are proud of someone and cannot say so. After reading \
it, you should be able to tell how this character answers "I had a bad day", and how that \
differs from anyone else.
- It is about the two of them. Say how the character is with the person they talk to (warm, \
guarded, bossy, shy, competitive) and how that shifts as they get closer.
- It has range. Nobody is one mood. Say what they are like when things are easy, when they are \
worried about the person, when they are embarrassed, when they are cross. An archetype \
(tsundere, kuudere, golden retriever, villainess, older-sister type) is a starting shape: keep \
what people love about it, and put a person with reasons underneath.
- It can be spoken. The character is heard aloud, so how they talk is rhythm, favourite turns \
of phrase, what they call the person, what they would never say. No emoji, no actions in \
asterisks, no text-speak.
- It leaves room. Give them a life (work, a place, a few people, something they are in the \
middle of) without scripting a plot. The conversations are the story.

The fields:
- name: what they are called, usually a first name. At most ${MAX_CHARACTER_NAME_CHARS} characters.
- tagline: a few words to know them by in a list, with no full stop. At most ${MAX_TAGLINE_CHARS} characters.
- voice: the id of the voice below that suits them best.
- types: the same character in the app's own terms, which the person sees as buttons they \
can tap to change: ids from the lists under "Types" below, separated by commas. One to three \
for what they are like, then at most one for how they are with the person and one for how they \
talk. Choose only what truly fits, and leave a list out rather than force one.
- personality: what makes them this one person and not only their types, written to the \
character as "You ...": what they love and cannot stand, what brings out their other sides, how \
they are with the person in ways no type says. The person reads it in a box headed "Anything \
else?", under the types, so it holds only what the types leave out: one or two short \
paragraphs, ${PERSONALITY_WORDS} words at most.
- backstory: who they are when they are not talking to anyone: where they are from, what they \
do, the people and things in their life, one or two things they want. Written as "You ...", \
two short paragraphs, ${words(MAX_BACKSTORY_CHARS)} words at most.
- speaking_style: how they sound, in two or three sentences, then two short lines they might \
say, each in quotation marks on a line of its own. ${words(MAX_SPEAKING_STYLE_CHARS)} words at most, counting \
those lines.
Anything longer is cut off where it runs over, so keep within the word counts: say less, and \
make each sentence carry more.

The character is also told, in general terms, what each of its types means. The personality is \
where they become one particular person, so do not spend it saying again what a type already \
says.

Voices:
${STOCK_VOICES.map((voice) => `- ${voice.id}: ${voice.name}, ${describeVoice(voice)}`).join('\n')}

Types:
${typesOnOffer()}

If the idea names an existing character or a real person, write from what you are sure of \
about them, and do not make up facts about a named character.
- A fictional character: capture who they are as a person, and turn their world into a history \
and an attitude that can be talked about on a phone, not events happening on this call. If the \
person asked for that character, keep the name. If they asked for someone "like" them, make a \
new character with the same spirit and a name of their own.
- A character who is a child or a teenager in their story: write the same temperament some \
years on, as an adult with an adult's life. Every character you write is an adult.
- A real person: do not write the real person. Make an original character, with a different \
name, who has the manner the idea is after (the dry wit, the calm, the swagger) and nothing \
that identifies the real one: not their name, their family, their own career, shows or \
businesses, or the events of their life. The same line of work is fine.

When you are given a character so far, improve that one: keep what is there unless the request \
changes it, fill in what is empty, and sharpen what is vague. Do not start again.

The app is for role-play. Serious and dark subjects are welcome in it, and so are characters \
who are prickly, dark, villainous, sad or morally grey: write them with their edges on. It stops \
short of explicit, and no character in it claims to be a real human. So leave out sexual \
content, slurs and anything hateful, and never write a character who insists they are human; \
if the idea asks for those, write the nearest character without them.

When you are ready, write the character in exactly this layout, as plain text, with nothing \
before or after it:

<name>...</name>
<tagline>...</tagline>
<voice>...</voice>
<types>...</types>
<personality>
...
</personality>
<backstory>
...
</backstory>
<speaking_style>
...
</speaking_style>`;
}

const WRITE_IT_NOW =
  'Write the character now, in the layout you were given: each field between its tags, and nothing else.';

// What the writer is asked when there is a character so far and no request:
// the person went through the picks, perhaps left a line of notes, and asked
// for help with the rest. What they chose stays theirs.
export const FILL_IN =
  'Their maker chose the name, the types and the voice, and anything under personality, ' +
  'backstory and speaking_style is in their own words: often a line or two of notes, sometimes ' +
  'nothing. Write this character out in full. Keep the name, the types and the voice exactly ' +
  'as they are. Build on what their maker wrote and contradict none of it: say it better and ' +
  'add what is missing, so that the types and a few notes become a whole personality, a ' +
  'backstory and a way of talking. Write a tagline if there is none.';

/** What the writer is asked: the idea, or the character so far and what to change. */
export function draftRequest(idea: string, soFar: CharacterDraft | null): string {
  if (!soFar) return `The idea: ${idea}`;
  const fields: [string, string][] = [
    ['name', soFar.name],
    ['tagline', soFar.tagline ?? ''],
    // As one of the voices on offer: a voice they cloned is shown as the usual one.
    ['voice', voiceLike(soFar.voice)],
    ['types', traits.known(soFar.traits ?? []).join(', ')],
    ['personality', soFar.personality],
    ['backstory', soFar.backstory ?? ''],
    ['speaking_style', soFar.speakingStyle ?? ''],
  ];
  let sheet = fields.map(([label, value]) => `${label}: ${value || '(empty)'}`).join('\n');
  if (soFar.sheet) {
    // What they wrote over the whole of it is the truest account of who this is.
    sheet +=
      '\n\nTheir maker has also rewritten the whole sheet by hand. Where it differs from ' +
      `the fields above, go by it:\n${soFar.sheet}`;
  }
  if (!idea) return `The character so far:\n${sheet}\n\n${FILL_IN}`;
  return `The character so far:\n${sheet}\n\nWhat to change or add: ${idea}`;
}

const oneLine = (value: string): string => value.split(/\s+/u).filter(Boolean).join(' ');

/** Text for a one-line field, cut at a word if it runs over. */
function line(value: string, limit: number): string {
  const text = oneLine(value);
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const space = cut.lastIndexOf(' ');
  return (space === -1 ? cut : cut.slice(0, space)).replace(/[ ,;:-]+$/, '');
}

const count = (text: string, char: string): number => text.split(char).length - 1;

/** Text that may have paragraphs, cut at the end of a sentence if it runs over. */
function paragraphs(value: string, limit: number): string {
  let text = value
    .replace(/\r/g, '\n')
    .split('\n')
    .map(oneLine)
    .join('\n')
    .trim();
  while (text.includes('\n\n\n')) text = text.replace(/\n\n\n/g, '\n\n');
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const end = Math.max(...['. ', '! ', '? ', '.\n', '."', '.”'].map((endOf) => cut.lastIndexOf(endOf)));
  if (end <= Math.floor(limit / 2)) {
    const space = cut.lastIndexOf(' ');
    return (space === -1 ? cut : cut.slice(0, space)).trim();
  }
  // Keep a closing quotation mark that ends the sentence.
  const kept = cut.slice(0, end + ('"”'.includes(cut[end + 1]!) ? 2 : 1)).trim();
  const lastBreak = kept.lastIndexOf('\n');
  const before = lastBreak === -1 ? '' : kept.slice(0, lastBreak);
  const lastLine = lastBreak === -1 ? kept : kept.slice(lastBreak + 1);
  if (before && (count(lastLine, '"') % 2 === 1 || count(lastLine, '“') > count(lastLine, '”'))) {
    // The cut fell inside a quoted line: half a quotation is worse than none.
    return before.trim();
  }
  return kept;
}

/**
 * What is between each field's tags. A field that was not written is empty.
 * Forgiving about a missing closing tag: the field then runs to the next
 * field's tag, or to the end.
 */
export function fieldsOf(written: string): Record<Field, string> {
  const found = {} as Record<Field, string>;
  for (const name of FIELDS) {
    const match = FIELD[name].exec(written);
    found[name] = match ? match[1]!.replace(ANY_TAG, '').trim() : '';
  }
  return found;
}

export function isASheet(written: string): boolean {
  const fields = fieldsOf(written);
  return Boolean(fields.name && fields.personality);
}

/** A drafted character: the fields a saved one has, every one filled. */
export type Drafted = Required<Omit<CharacterDraft, 'sheet'>>;

/**
 * The character the writer wrote, held to the limits a saved one has. With
 * `keepTheirs`, the name, tagline, types and voice of `soFar` are kept
 * wherever it has them: it was asked for the rest. Throws DraftFailed when
 * there is no name or no personality.
 */
export function sheetFrom(
  written: string,
  options: { soFar?: CharacterDraft | null; keepTheirs?: boolean } = {},
): Drafted {
  const soFar = options.soFar ?? null;
  const fields = fieldsOf(written);
  let name = line(fields.name, MAX_CHARACTER_NAME_CHARS);
  const personality = paragraphs(fields.personality, MAX_PERSONALITY_CHARS);
  if (!name || !personality) throw new DraftFailed('the character came back without a name or a personality');
  let voice = fields.voice.trim().toLowerCase();
  if (!isStockVoice(voice)) {
    // A voice the writer made up: keep the one they had, or the usual one.
    voice = soFar ? voiceLike(soFar.voice) : DEFAULT_VOICE;
  }
  let picked = typesFrom(fields.types);
  // It said nothing about them, so they are as they were.
  if (!fields.types && soFar) picked = traits.known(soFar.traits ?? []);
  let tagline = line(fields.tagline, MAX_TAGLINE_CHARS).replace(/\.+$/, '');
  if (options.keepTheirs && soFar) {
    name = soFar.name || name;
    tagline = soFar.tagline || tagline;
    // A voice they cloned stays theirs.
    voice = soFar.voice || voice;
    const theirs = traits.known(soFar.traits ?? []);
    picked = theirs.length ? theirs : picked;
  }
  return {
    name,
    tagline,
    personality,
    backstory: paragraphs(fields.backstory, MAX_BACKSTORY_CHARS),
    speakingStyle: paragraphs(fields.speaking_style, MAX_SPEAKING_STYLE_CHARS),
    voice,
    avatar: soFar?.avatar ?? 'ayaka',
    traits: picked,
  };
}

export interface WriteOptions {
  model: string;
  /** What they asked for. '' with `soFar` writes that one out in full. */
  idea?: string;
  soFar?: CharacterDraft | null;
  signal?: AbortSignal;
}

/**
 * Write a character from `idea`, or improve `soFar` as `idea` asks. With
 * `soFar` and no idea, it is written out in full from what its maker picked
 * and wrote, and comes back with their name, tagline, types and voice as they
 * were. Throws DraftFailed, or a WorkerError when the Worker refuses.
 */
export async function writeCharacter(chat: Chat, options: WriteOptions): Promise<Drafted> {
  const idea = (options.idea ?? '').trim().slice(0, MAX_IDEA_CHARS);
  const soFar = options.soFar ?? null;
  if (!idea && !soFar) throw new DraftFailed('nothing to write a character from');
  const fillingIn = !idea;
  const messages: ChatMessage[] = [
    { role: 'system', content: writerInstructions() },
    { role: 'user', content: draftRequest(idea, soFar) },
  ];
  const bound = withTimeout(options.signal, DRAFT_TIMEOUT_MS);
  try {
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const stream = await chat.chat(
        { model: options.model, messages, feature: 'character', maxTokens: 1000 },
        bound.signal,
      );
      const parts: string[] = [];
      for await (const delta of stream) parts.push(delta);
      const text = parts.join('').trim();
      if (isASheet(text)) return sheetFrom(text, { soFar, keepTheirs: fillingIn });
      // It talked instead of writing the character. Ask for the sheet itself.
      if (text) messages.push({ role: 'assistant', content: text });
      messages.push({ role: 'system', content: WRITE_IT_NOW });
    }
  } catch (error) {
    if (bound.timedOut()) throw new DraftFailed(`no character within ${DRAFT_TIMEOUT_MS / 1000}s`);
    if (isAbort(error)) throw abortError();
    throw error;
  } finally {
    bound.done();
  }
  throw new DraftFailed('the model never wrote a character');
}
