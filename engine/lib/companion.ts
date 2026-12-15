/**
 * The person, their characters and what a character remembers: the shapes the
 * screens work with, and the limits on what can be written. The core fills
 * them (lib/fromCore.ts), and the limits are the core's own (core/limits.ts).
 */
import {
  MAX_ABOUT_CHARS,
  MAX_BACKSTORY_CHARS,
  MAX_CHARACTER_NAME_CHARS,
  MAX_DISPLAY_NAME_CHARS,
  MAX_MEMORY_CHARS,
  MAX_PERSONALITY_CHARS,
  MAX_SHEET_CHARS,
  MAX_SPEAKING_STYLE_CHARS,
  MAX_TAGLINE_CHARS,
  MEMORY_CATEGORIES,
} from '../core/limits.ts';
import type { MemoryCategory } from '../core/types.ts';
import type { ConversationLine } from './conversation.ts';

export {
  MAX_ABOUT_CHARS,
  MAX_BACKSTORY_CHARS,
  MAX_CHARACTER_NAME_CHARS,
  MAX_DISPLAY_NAME_CHARS,
  MAX_MEMORY_CHARS,
  MAX_PERSONALITY_CHARS,
  MAX_SHEET_CHARS,
  MAX_SPEAKING_STYLE_CHARS,
  MAX_TAGLINE_CHARS,
};

export interface Me {
  userId: string;
  displayName: string;
  about: string;
  timezone: string;
  activeCharacterId: string;
  onboarded: boolean;
  /** The chat model they chose for their characters. '' is the server's own. */
  chatModel: string;
}

/** A chat model a person's characters can speak with. */
export interface ChatModel {
  /** As OpenRouter names it. */
  id: string;
  name: string;
  /** A line for whoever is choosing. */
  about: string;
  /** US cents for a million tokens read and written. Null when not known. */
  inputCents: number | null;
  outputCents: number | null;
}

export interface ChatModelList {
  /** False when the server has one model and nothing to pick from. */
  canChoose: boolean;
  /** What is used for someone who has not chosen. */
  usual: string;
  models: ChatModel[];
}

export interface Character {
  id: string;
  name: string;
  tagline: string;
  /** What was picked for them: ids of traits, in the order picked. */
  traits: string[];
  /** What was written about them. Empty when the picks say it all. */
  personality: string;
  backstory: string;
  speakingStyle: string;
  voice: string;
  avatar: string;
  updatedAtRaw?: string;
  /**
   * Their whole sheet as its maker rewrote it, told to them in place of the
   * picks and boxes above. Empty unless it was edited by hand.
   */
  sheet: string;
  /** True for the characters that come with the app, which cannot be edited. */
  builtIn: boolean;
}

/** What someone picks and fills in to make or change a character. */
export interface CharacterDraft {
  name: string;
  tagline: string;
  traits: string[];
  personality: string;
  backstory: string;
  speakingStyle: string;
  voice: string;
  /** Their whole sheet, once rewritten by hand. Empty while it follows the parts above. */
  sheet: string;
  /** Their face (`alya`, or a model's slug). Left out, the one they wear is kept. */
  avatar?: string;
}

/** One thing a character can be: what they are like, how they are with you, how they talk. */
export interface Trait {
  id: string;
  /** On the button. */
  label: string;
  /** A few words on what it means. */
  about: string;
}

/** Traits that answer one question, and how many of them one character can have. */
export interface TraitGroup {
  id: string;
  max: number;
  traits: Trait[];
}

/** The groups this app has a question for. */
export const NATURE = 'nature';
export const BOND = 'bond';
export const SPEECH = 'speech';

export interface CharacterList {
  characters: Character[];
  /** How many characters of their own one person can make. */
  maxOwn: number;
  /** What a character can be made from. Empty from a server that has nothing to pick from. */
  traitGroups: TraitGroup[];
  /** How many of their own they have archived. None is ever deleted. */
  archived: number;
}

/** A character taken off the list. Kept whole on the server, to be brought back. */
export interface ArchivedCharacter {
  id: string;
  name: string;
  tagline: string;
}

export interface Voice {
  id: string;
  name: string;
  /** All of it in one line, for example "American woman, warm and clear". */
  description: string;
  /** The voices it is listed among, for example "American women". "" when the server does not say. */
  group: string;
  /** A few words on how it sounds, for example "warm and clear". "" when nobody has said. */
  sound: string;
}

/** A voice the person made from a recording. A character is given it by `id`. */
export interface OwnVoice {
  id: string;
  name: string;
  /** Only a ready one is heard. One being made is usually ready in a few seconds. */
  status: 'pending' | 'ready' | 'failed';
  /** Why it could not be made, to read. '' unless it failed. */
  problem: string;
}

export interface VoiceList {
  voices: Voice[];
  defaultVoice: string;
  /** The voices this person made, oldest first. */
  yours: OwnVoice[];
  /** Whether a voice can be made here. An older server never says so. */
  canMake: boolean;
  /** How many of their own one person can keep. */
  maxYours: number;
  /** How long a recording has to be, and how much of one is used. */
  minSeconds: number;
  maxSeconds: number;
}

/** The heading the voices a person made are listed under. */
export const YOURS = 'Yours';
export const MAX_VOICE_NAME_CHARS = 30;

/** Something to read aloud while recording: about a minute at an easy pace. */
export const RECORDING_SCRIPT =
  'Okay, here goes. This is me, talking the way I normally talk. I am not reading the news ' +
  'and I am not giving a speech. Yesterday I walked down to the corner for a coffee, and the ' +
  'line was out the door, so I stood there for ten minutes thinking about what to have for ' +
  'dinner. Pasta? Maybe. Honestly, I could eat pasta every night. What else... oh! I finally ' +
  'fixed that squeaky door. It took one drop of oil and about thirty seconds, which is ' +
  'ridiculous, because it had been driving me up the wall for months. Anyway. If I sound a ' +
  'little happy here, a little tired there, and a little surprised now and then, that is ' +
  'good. That is what a voice is. One, two, three, four, five. And that is probably enough.';

/** Seconds as a clock: 75 is "1:15". */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export interface NewVoiceSoFar {
  name: string;
  /** How long the recording is. Null when nothing has been recorded. */
  seconds: number | null;
  /** They have said the voice is theirs to use. */
  consent: boolean;
}

/** What is still missing before a voice can be made, to say on the screen. Null when nothing is. */
export function whyNotMakeVoice(soFar: NewVoiceSoFar, list: VoiceList): string | null {
  if (soFar.seconds === null) return 'Record the voice, or choose a recording, first.';
  if (soFar.seconds < list.minSeconds) {
    return `That is ${clock(soFar.seconds)}. It needs at least ${list.minSeconds} seconds; about a minute works best.`;
  }
  if (soFar.name.trim() === '') return 'Give the voice a name.';
  if (soFar.name.trim().length > MAX_VOICE_NAME_CHARS) {
    return `Keep the name to ${MAX_VOICE_NAME_CHARS} characters.`;
  }
  if (!soFar.consent) return 'Tick the box to say the voice is yours to use.';
  return null;
}

/** Whether another voice can be made: the server makes them, and there is room for one. */
export function canAddVoice(list: VoiceList): boolean {
  return list.canMake && list.yours.length < list.maxYours;
}

export interface VoiceGroup {
  name: string;
  voices: Voice[];
}

/**
 * The voices under the headings they are chosen from, in the order the server
 * lists them. A list that names no groups is one group with no name.
 */
export function voiceGroups(voices: readonly Voice[]): VoiceGroup[] {
  const groups: VoiceGroup[] = [];
  for (const voice of voices) {
    const group = groups.find((known) => known.name === voice.group);
    if (group) group.voices.push(voice);
    else groups.push({ name: voice.group, voices: [voice] });
  }
  return groups;
}

export { MEMORY_CATEGORIES, type MemoryCategory };

export const CATEGORY_LABELS: Record<MemoryCategory, string> = {
  fact: 'About you',
  preference: 'Likes and dislikes',
  person: 'People in your life',
  event: 'Things that happened or are coming up',
  routine: 'Habits and routines',
};

export interface Memory {
  id: string;
  content: string;
  category: MemoryCategory;
  /** 1 (in passing) to 5 (never forget). */
  importance: number;
  /** True when the person wrote it in themselves. */
  writtenByYou: boolean;
  /** What this one took the place of, the most recent first. Deleted along with it. */
  before: string[];
}

export interface MessagePage {
  lines: ConversationLine[];
  /** True when the server has older lines than these. */
  hasMore: boolean;
}

/** The model their characters speak with now: their choice while it is listed, else the usual. */
export function chatModelInUse(list: ChatModelList, chosen: string): string {
  return list.models.some((model) => model.id === chosen) ? chosen : list.usual;
}

function dollars(amountCents: number): string {
  return '$' + (amountCents / 100).toFixed(2);
}

/**
 * What a reply is taken to be when its cost is estimated: the character's
 * sheet, what they remember and the recent conversation read, a few lines
 * written. Measured on a picked character in December 2026.
 */
export const TYPICAL_REPLY = { tokensRead: 3000, tokensWritten: 80 };

/** Roughly what a thousand replies cost in US cents, or null when the prices are not known. */
export function centsPerThousandReplies(model: ChatModel): number | null {
  if (model.inputCents === null || model.outputCents === null) return null;
  const perReply =
    (model.inputCents * TYPICAL_REPLY.tokensRead +
      model.outputCents * TYPICAL_REPLY.tokensWritten) /
    1_000_000;
  return Math.round(perReply * 1000);
}

/** The price under a model's name: what a thousand replies come to, then the list prices. */
export function chatModelPrice(model: ChatModel): string {
  const thousand = centsPerThousandReplies(model);
  if (thousand === null || model.inputCents === null || model.outputCents === null) return '';
  const list = dollars(model.inputCents) + ' in, ' + dollars(model.outputCents) + ' out';
  return 'About ' + dollars(thousand) + ' for 1,000 replies (' + list + ', per million tokens)';
}

export function traitGroup(groups: readonly TraitGroup[], id: string): TraitGroup | undefined {
  return groups.find((group) => group.id === id);
}

/** What has been picked from one group, in the order it was picked. */
export function pickedFrom(group: TraitGroup | undefined, picked: readonly string[]): Trait[] {
  if (!group) return [];
  return picked
    .map((id) => group.traits.find((trait) => trait.id === id))
    .filter((trait): trait is Trait => trait !== undefined);
}

/** True when no more can be picked from a group without taking one off. */
export function isFull(group: TraitGroup, picked: readonly string[]): boolean {
  return pickedFrom(group, picked).length >= group.max;
}

/**
 * The picks after a trait is tapped: taken off if it was on, put on if there
 * is room. Where only one can be had, it takes the place of the one that was.
 */
export function toggleTrait(
  groups: readonly TraitGroup[],
  picked: readonly string[],
  traitId: string,
): string[] {
  if (picked.includes(traitId)) return picked.filter((id) => id !== traitId);
  const group = groups.find((one) => one.traits.some((trait) => trait.id === traitId));
  if (!group) return [...picked];
  if (group.max === 1) {
    const others = picked.filter((id) => !group.traits.some((trait) => trait.id === id));
    return [...others, traitId];
  }
  return isFull(group, picked) ? [...picked] : [...picked, traitId];
}

/** True when the picks alone say what a character is like, so nothing need be written. */
export function saysWhatTheyAreLike(
  groups: readonly TraitGroup[],
  picked: readonly string[],
): boolean {
  return pickedFrom(traitGroup(groups, NATURE), picked).length > 0;
}

/** What a character is like as one line: "Playful, blunt and nerdy". '' when nothing says. */
export function inAFewWords(groups: readonly TraitGroup[], picked: readonly string[]): string {
  const labels = pickedFrom(traitGroup(groups, NATURE), picked).map((trait, index) =>
    index === 0 ? trait.label : trait.label.toLowerCase(),
  );
  if (labels.length < 2) return labels[0] ?? '';
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

/** Everything picked, to read back: "Playful and blunt · Close friend · Casual". */
export function recap(groups: readonly TraitGroup[], picked: readonly string[]): string {
  const rest = groups
    .filter((group) => group.id !== NATURE)
    .flatMap((group) => pickedFrom(group, picked).map((trait) => trait.label));
  return [inAFewWords(groups, picked), ...rest].filter((part) => part !== '').join(' · ');
}

/** The line under a character's name in a list: theirs, or what was picked for them. */
export function taglineOf(
  character: Pick<Character, 'tagline' | 'traits'>,
  groups: readonly TraitGroup[],
): string {
  return character.tagline.trim() || inAFewWords(groups, character.traits);
}

/** Something that was read to write a character, so they can see where it came from. */
export interface DraftSource {
  title: string;
  url: string;
}

/** A character as the server wrote it out. A suggestion: nothing is saved. */
export interface WrittenCharacter {
  draft: CharacterDraft;
  sources: DraftSource[];
}

/** The parts of a character that help with their personality writes. */
export type OwnWords = Pick<
  CharacterDraft,
  'tagline' | 'personality' | 'backstory' | 'speakingStyle' | 'sheet'
>;

/** What someone wrote themselves, kept so it can be put back when the help is switched off. */
export function ownWords(draft: CharacterDraft): OwnWords {
  return {
    tagline: draft.tagline,
    personality: draft.personality,
    backstory: draft.backstory,
    speakingStyle: draft.speakingStyle,
    sheet: draft.sheet,
  };
}

/**
 * A draft with its personality written for it. Their name, what was picked for
 * them and their voice are the person's own and stay as they are, whatever
 * came back, and so does a tagline they wrote.
 */
export function withHelp(draft: CharacterDraft, written: CharacterDraft): CharacterDraft {
  return {
    ...draft,
    tagline: draft.tagline.trim() !== '' ? draft.tagline : written.tagline,
    personality: written.personality,
    backstory: written.backstory,
    speakingStyle: written.speakingStyle,
    // Written afresh: a sheet rewritten by hand before this no longer describes them.
    sheet: '',
  };
}

/** Their own words back, with whatever else they have changed since left alone. */
export function withoutHelp(draft: CharacterDraft, own: OwnWords): CharacterDraft {
  return { ...draft, ...own };
}

export const EMPTY_DRAFT: CharacterDraft = {
  name: '',
  tagline: '',
  traits: [],
  personality: '',
  backstory: '',
  speakingStyle: '',
  voice: '',
  sheet: '',
};

export function draftFrom(character: Character): CharacterDraft {
  return {
    name: character.name,
    tagline: character.tagline,
    traits: [...character.traits],
    personality: character.personality,
    backstory: character.backstory,
    speakingStyle: character.speakingStyle,
    voice: character.voice,
    sheet: character.sheet,
  };
}

/** True when two texts say the same words, whatever their spacing. */
export function sameWords(one: string, other: string): boolean {
  const words = (text: string) => text.split(/\s+/).filter(Boolean).join(' ');
  return words(one) === words(other);
}

/**
 * What to keep of a sheet after its box was typed in. Nothing when it says
 * what the parts already come to (`built`) or was emptied: the character
 * then goes on following the picks and boxes. Otherwise it is theirs.
 */
export function sheetEdit(typed: string, built: string): string {
  return typed.trim() === '' || sameWords(typed, built) ? '' : typed;
}

/** The parts a sheet is put together from, as one value to compare. */
export function sheetParts(draft: CharacterDraft): string {
  return JSON.stringify([
    draft.traits,
    draft.personality.trim(),
    draft.backstory.trim(),
    draft.speakingStyle.trim(),
  ]);
}

export type DraftProblems = Partial<Record<keyof CharacterDraft, string>>;

/**
 * What is wrong with a draft, by field. Empty when it can be saved.
 *
 * What a character is like has to be said one way or the other: picked from
 * `groups`, or written. With nothing to pick from, it has to be written.
 */
export function draftProblems(
  draft: CharacterDraft,
  groups: readonly TraitGroup[] = [],
): DraftProblems {
  const problems: DraftProblems = {};
  const name = draft.name.trim();
  if (name === '') problems.name = 'Give them a name.';
  else if (name.length > MAX_CHARACTER_NAME_CHARS) {
    problems.name = `Keep the name to ${MAX_CHARACTER_NAME_CHARS} characters.`;
  }
  const personality = draft.personality.trim();
  const sheet = draft.sheet.trim();
  if (sheet.length > MAX_SHEET_CHARS) {
    problems.sheet = `Keep the sheet to ${MAX_SHEET_CHARS} characters.`;
  }
  // A sheet written by hand says what they are like on its own.
  if (personality === '' && sheet === '' && !saysWhatTheyAreLike(groups, draft.traits)) {
    if (groups.length > 0) {
      problems.traits = 'Pick at least one.';
      problems.personality = 'Pick what they are like above, or describe them here.';
    } else {
      problems.personality = 'Describe what they are like.';
    }
  } else if (personality.length > MAX_PERSONALITY_CHARS) {
    problems.personality = `Keep this to ${MAX_PERSONALITY_CHARS} characters.`;
  }
  if (draft.tagline.trim().length > MAX_TAGLINE_CHARS) {
    problems.tagline = `Keep this to ${MAX_TAGLINE_CHARS} characters.`;
  }
  if (draft.backstory.trim().length > MAX_BACKSTORY_CHARS) {
    problems.backstory = `Keep this to ${MAX_BACKSTORY_CHARS} characters.`;
  }
  if (draft.speakingStyle.trim().length > MAX_SPEAKING_STYLE_CHARS) {
    problems.speakingStyle = `Keep this to ${MAX_SPEAKING_STYLE_CHARS} characters.`;
  }
  return problems;
}

export function canSaveDraft(draft: CharacterDraft, groups: readonly TraitGroup[] = []): boolean {
  return Object.keys(draftProblems(draft, groups)).length === 0;
}

/** The character someone is with, falling back to the first one if theirs is gone. */
export function activeCharacter(
  characters: readonly Character[],
  activeId: string | undefined,
): Character | null {
  return characters.find((character) => character.id === activeId) ?? characters[0] ?? null;
}

/** How many more characters of their own someone can make. */
export function ownRemaining(list: CharacterList): number {
  const own = list.characters.filter((character) => !character.builtIn).length;
  return Math.max(0, list.maxOwn - own);
}

/**
 * What the Memories screen says once something was erased everywhere. `more`:
 * so much of the conversation shares words with it that not all of that was
 * gone through (core/memory/forget.ts), which they are told, with what to do.
 */
export function erasedEverywhereNote(name: string, more: boolean): string {
  const erased = 'Forgotten, and erased from your conversation. The erased messages are gone from the main screen when you go back to it.';
  return more
    ? `${erased} A lot of your conversation shares words with it. ${name} is still going through the rest, and erases what gives it away as she does.`
    : erased;
}

/** Memories under their headings, most important first, with empty headings left out. */
export function memoriesByCategory(
  memories: readonly Memory[],
): { category: MemoryCategory; label: string; memories: Memory[] }[] {
  return MEMORY_CATEGORIES.map((category) => ({
    category,
    label: CATEGORY_LABELS[category],
    memories: memories
      .filter((memory) => memory.category === category)
      .sort((a, b) => b.importance - a.importance),
  })).filter((group) => group.memories.length > 0);
}
