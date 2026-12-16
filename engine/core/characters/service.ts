/**
 * Characters as the app handles them: the presets, making and changing one,
 * archiving, and the voices they speak with. Port of what
 * v3/app/api/characters.py, v3/app/characters/resolve.py and
 * v3/app/chat/speech.py did around the store.
 */
import {
  MAX_BACKSTORY_CHARS,
  MAX_CHARACTER_NAME_CHARS,
  MAX_PERSONALITY_CHARS,
  MAX_SHEET_CHARS,
  MAX_SPEAKING_STYLE_CHARS,
  MAX_SPEECH_CHARS,
  MAX_TAGLINE_CHARS,
  MAX_VOICE_CHARS,
  MAX_VOICE_NAME_CHARS,
  MAX_VOICE_SAMPLE_BYTES,
} from '../limits.ts';
import type { Store } from '../store/store.ts';
import type { Character, CharacterDraft } from '../types.ts';
import type { Clip, ClonedVoice, SpeechFeature, VoiceSample, WorkerClient } from '../worker/client.ts';
import { WorkerError } from '../worker/errors.ts';
import { directionFor } from '../voice/direction.ts';
import { cleanExpressionsOff } from '../voice/expressions.ts';
import { sheetFrom } from './persona.ts';
import { presetById, PRESETS } from './presets.ts';
import * as traits from './traits.ts';
import { DEFAULT_VOICE, isOwnVoice, isVoiceChoice, PREVIEW_LINE, voiceLike } from './voices.ts';

/**
 * The face a character wears when none is picked: Ayaka, drawn into the app
 * (and also a shared starter on the Worker).
 */
export const DEFAULT_AVATAR = 'ayaka';
/**
 * What a character's avatar may be: `ayaka`, or the slug of an avatar on the
 * Worker (a shared starter, or one they made). The database keeps up to 40
 * characters. Whether the slug is still there is the stage's to find out: one
 * that is gone is drawn as Ayaka.
 */
export const AVATAR_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export function isAvatarChoice(avatar: string): boolean {
  return AVATAR_PATTERN.test(avatar);
}
/** The largest recording a voice is made from, and the longest name it can have (the Worker's limits, limits.ts). */
export const MAX_SAMPLE_BYTES = MAX_VOICE_SAMPLE_BYTES;
export { MAX_VOICE_NAME_CHARS };

/** What is wrong with a character as given. `field` is where to show it. */
export class CharacterProblem extends Error {
  readonly field: string;
  constructor(field: string, message: string) {
    super(message);
    this.name = 'CharacterProblem';
    this.field = field;
  }
}

// Control characters other than line breaks, which typed text has no use for.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/g;

/** Typed text that belongs on one line: no breaks, no runs of spaces. */
export function oneLine(value: string): string {
  return value.replace(CONTROL, ' ').split(/\s+/u).filter(Boolean).join(' ');
}

/** Typed text that may have line breaks, tidied. */
export function paragraphs(value: string): string {
  const text = value.replace(/\r\n?/g, '\n').replace(CONTROL, ' ');
  const lines = text.split('\n').map((line) => line.split(/\s+/u).filter(Boolean).join(' '));
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const sameWords = (one: string, other: string): boolean =>
  one.split(/\s+/u).filter(Boolean).join(' ') === other.split(/\s+/u).filter(Boolean).join(' ');

function within(field: string, text: string, limit: number): string {
  if (text.length > limit) throw new CharacterProblem(field, `at most ${limit} characters`);
  return text;
}

/**
 * A character as given, tidied and checked the way v3's API checked it.
 * Throws CharacterProblem. What they are like must be picked (traits),
 * written (personality), or both, or the whole sheet rewritten.
 *
 * A sheet that says what the parts already come to is not an edit: it is
 * left empty, so the character goes on being told the parts and follows them
 * when they change.
 */
export function checkedDraft(draft: CharacterDraft): CharacterDraft {
  const name = within('name', oneLine(draft.name), MAX_CHARACTER_NAME_CHARS);
  if (!name) throw new CharacterProblem('name', 'must not be blank');
  const picked = [...(draft.traits ?? [])];
  const problem = traits.problemWith(picked);
  if (problem) throw new CharacterProblem('traits', problem);
  const voice = (draft.voice ?? '').trim() || DEFAULT_VOICE;
  if (voice.length > MAX_VOICE_CHARS || !isVoiceChoice(voice)) {
    throw new CharacterProblem('voice', 'not one of the voices on offer');
  }
  const avatar = draft.avatar ?? DEFAULT_AVATAR;
  if (!isAvatarChoice(avatar)) throw new CharacterProblem('avatar', 'not an avatar we have');
  const personality = within('personality', paragraphs(draft.personality ?? ''), MAX_PERSONALITY_CHARS);
  const backstory = within('backstory', paragraphs(draft.backstory ?? ''), MAX_BACKSTORY_CHARS);
  const speakingStyle = within('speakingStyle', paragraphs(draft.speakingStyle ?? ''), MAX_SPEAKING_STYLE_CHARS);
  const sheet = within('sheet', paragraphs(draft.sheet ?? ''), MAX_SHEET_CHARS);
  if (!(sheet || personality || traits.saysWhatTheyAreLike(picked))) {
    throw new CharacterProblem('personality', 'pick what they are like, or describe them');
  }
  const built = sheetFrom(picked, personality, backstory, speakingStyle);
  return {
    name,
    tagline: within('tagline', oneLine(draft.tagline ?? ''), MAX_TAGLINE_CHARS),
    personality,
    backstory,
    speakingStyle,
    voice,
    avatar,
    traits: picked,
    sheet: sameWords(sheet, built) ? '' : sheet,
  };
}

/** Make a character of theirs. Throws CharacterProblem, or StoreError('too_many_characters'). */
export async function createCharacter(store: Store, draft: CharacterDraft): Promise<Character> {
  return store.createCharacter(checkedDraft(draft));
}

/**
 * Change one of theirs. Null when there is no such character (or it is
 * archived). A draft that names no avatar leaves the one they wear: the
 * screens that change who they are do not show their face.
 */
export async function updateCharacter(store: Store, id: string, draft: CharacterDraft): Promise<Character | null> {
  const changes = checkedDraft(draft);
  if (draft.avatar === undefined) delete changes.avatar;
  return store.updateCharacter(id, changes);
}

/**
 * Give one of theirs another face: `ayaka`, or a model's slug. Only the
 * face changes, so a preset stays the preset it was (it is still offered as
 * theirs, and still told only its own words). Null when there is no such
 * character on their list. Throws CharacterProblem for a slug that cannot be one.
 */
export async function setAvatar(store: Store, id: string, avatar: string): Promise<Character | null> {
  const slug = avatar.trim();
  if (!isAvatarChoice(slug)) throw new CharacterProblem('avatar', 'not an avatar we have');
  return store.setCharacterAvatar(id, slug);
}

/**
 * Which of her avatar's extra expressions she may not use. Everything else is
 * hers to use: all are on until one is switched off, and a new one is on.
 */
export async function expressionsOff(store: Store, id: string): Promise<string[]> {
  return cleanExpressionsOff(await store.expressionsOff(id));
}

/**
 * Switch extras off (or back on) for her. The list is cleaned (well-formed
 * ids, each once, at most 32). Null when there is no such character on their list.
 */
export async function setExpressionsOff(store: Store, id: string, off: readonly string[]): Promise<string[] | null> {
  const kept = await store.setExpressionsOff(id, cleanExpressionsOff(off));
  return kept === null ? null : cleanExpressionsOff(kept);
}

/**
 * One of the presets as a character of theirs: the one they already have,
 * brought back from the archive if need be, or a new one.
 */
export async function addPreset(store: Store, presetId: string): Promise<Character> {
  const preset = presetById(presetId);
  if (!preset) throw new CharacterProblem('preset', 'no such preset');
  const [current, archived] = await Promise.all([
    store.listCharacters(),
    store.listCharacters({ archived: true }),
  ]);
  const had = current.find((c) => c.preset === presetId);
  if (had) return had;
  const shelved = archived.find((c) => c.preset === presetId);
  if (shelved) {
    const back = await store.restoreCharacter(shelved.id);
    if (back) return back;
  }
  const { id: _id, ...draft } = preset;
  return store.createCharacter(draft, { preset: presetId });
}

/** The presets on offer, for a first run or an "add" screen. */
export function presets() {
  return PRESETS;
}

/**
 * The character they are talking to: the one they picked, else their first,
 * else the default preset made theirs. Never null for a signed-in person.
 */
export async function activeCharacter(store: Store): Promise<Character> {
  const profile = await store.getProfile();
  if (profile.activeCharacterId) {
    const picked = await store.getCharacter(profile.activeCharacterId);
    if (picked) return picked;
  }
  const [first] = await store.listCharacters();
  const chosen = first ?? (await addPreset(store, PRESETS[0]!.id));
  await store.updateProfile({ activeCharacterId: chosen.id });
  return chosen;
}

// --- voices ---

type Speaker = Pick<WorkerClient, 'speech'>;

export interface SpeakOptions {
  feature: SpeechFeature;
  emotion?: string | null;
  signal?: AbortSignal;
}

/**
 * `text` in the character's voice. A voice the person made that HeyGen will
 * not use right now (busy, or failing) says it in the stock voice instead: a
 * line heard in the other voice is better than one not heard. Refusals that
 * are about the person (signed out, not invited, the day's limit) are thrown.
 */
export async function speakLine(
  worker: Speaker,
  voice: string,
  text: string,
  options: SpeakOptions,
): Promise<Clip> {
  const line = text.trim().slice(0, MAX_SPEECH_CHARS);
  const emotion = options.emotion ?? undefined;
  const request = {
    text: line,
    emotion,
    direction: directionFor(line, emotion) || undefined,
    feature: options.feature,
  };
  try {
    return await worker.speech({ ...request, voice }, options.signal);
  } catch (error) {
    const voiceBroken =
      error instanceof WorkerError && (error.reason === 'voice_not_ready' || error.reason === 'voice_failed');
    const fallBack =
      !voiceBroken &&
      isOwnVoice(voice) &&
      error instanceof WorkerError &&
      (error.kind === 'upstream' || error.kind === 'rate_limited' || error.kind === 'not_found');
    if (!fallBack) throw error;
    return worker.speech({ ...request, voice: voiceLike(voice) }, options.signal);
  }
}

/**
 * How a voice sounds, for the voice picker. Never falls back to a stock voice:
 * someone previewing their own voice must hear that voice or be told why it
 * could not play, never another voice in its place.
 */
export function previewVoice(worker: Speaker, voice: string, signal?: AbortSignal): Promise<Clip> {
  return worker.speech({ text: PREVIEW_LINE, voice, feature: 'voice' }, signal);
}

/**
 * The kind of recording, from its first bytes: what a phone records and what
 * someone may already have. Null for anything else, which is refused before
 * it is sent.
 */
export function sampleKind(bytes: Uint8Array): 'webm' | 'mp4' | 'ogg' | 'wav' | 'flac' | 'aac' | 'mp3' | null {
  const at = (i: number) => bytes[i] ?? -1;
  const text = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (at(0) === 0x1a && at(1) === 0x45 && at(2) === 0xdf && at(3) === 0xa3) return 'webm';
  if (text(4, 8) === 'ftyp') return 'mp4';
  if (text(0, 4) === 'OggS') return 'ogg';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WAVE') return 'wav';
  if (text(0, 4) === 'fLaC') return 'flac';
  // Bare AAC starts like an MP3, with the two layer bits at zero: looked for first.
  if (bytes.length > 1 && at(0) === 0xff && (at(1) & 0xf6) === 0xf0) return 'aac';
  if (text(0, 3) === 'ID3' || (bytes.length > 1 && at(0) === 0xff && (at(1) & 0xe0) === 0xe0)) return 'mp3';
  return null;
}

export interface SampleFacts {
  /** Its size, when the app knows it. */
  bytes?: number;
  /** Its first bytes (16 is plenty), when the app can read them. */
  head?: Uint8Array;
}

/**
 * Make a voice from a recording of theirs. The recording is checked as far
 * as the phone can (size, and kind from its first bytes); whether it holds
 * enough speech is the voice service's to say.
 */
export async function cloneVoice(
  worker: Pick<WorkerClient, 'cloneVoice'>,
  name: string,
  sample: VoiceSample,
  facts: SampleFacts = {},
  signal?: AbortSignal,
): Promise<ClonedVoice> {
  const trimmed = oneLine(name);
  if (!trimmed || trimmed.length > MAX_VOICE_NAME_CHARS) {
    throw new CharacterProblem('name', `1 to ${MAX_VOICE_NAME_CHARS} characters`);
  }
  const size = facts.bytes ?? (typeof Blob !== 'undefined' && sample instanceof Blob ? sample.size : undefined);
  if (size !== undefined && (size <= 0 || size > MAX_SAMPLE_BYTES)) {
    throw new CharacterProblem('sample', 'the recording is empty or over 10 MB');
  }
  if (facts.head && !sampleKind(facts.head)) {
    throw new CharacterProblem('sample', 'not a recording we can use');
  }
  return worker.cloneVoice(trimmed, sample, signal);
}
