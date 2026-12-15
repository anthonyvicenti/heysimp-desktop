/**
 * The voices a character can be given: HeyGen Voice's 24 stock voices, by
 * the names OpenRouter knows them by (the `voice` values it lists for
 * heygen/heygen-voice-1-turbo at
 * openrouter.ai/api/v1/audio/speech/models/heygen/heygen-voice-1-turbo, read
 * 8 Dec 2026). The Worker speaks every stock voice through that model, and
 * takes its list of them from here (worker/src/validate.ts).
 *
 * A voice the person cloned is not in this list: it is theirs, kept by the
 * Worker (`/v1/voices`), and a character names it as "own:<id>".
 */

export interface Voice {
  id: string;
  name: string;
  accent: 'American' | 'British';
  gender: 'female' | 'male';
  /** A few words on how it sounds, HeyGen's own. */
  sound: string;
}

/** "American woman, warm and soothing". */
export function describeVoice(voice: Voice): string {
  const who = `${voice.accent} ${voice.gender === 'female' ? 'woman' : 'man'}`;
  return voice.sound ? `${who}, ${voice.sound}` : who;
}

const v = (id: string, name: string, accent: Voice['accent'], gender: Voice['gender'], sound: string): Voice => ({
  id,
  name,
  accent,
  gender,
  sound,
});

/** Americans first: the people choosing asked for American voices. */
export const STOCK_VOICES: readonly Voice[] = [
  v('noelle', 'Noelle', 'American', 'female', 'warm and soothing'),
  v('meredith', 'Meredith', 'American', 'female', 'serious and composed'),
  v('jocelyn', 'Jocelyn', 'American', 'female', 'bright and energetic'),
  v('corinne', 'Corinne', 'American', 'female', 'bright and energetic'),
  v('marielle', 'Marielle', 'American', 'female', 'upbeat and lively'),
  v('sabrina', 'Sabrina', 'American', 'female', 'upbeat and lively'),
  v('jonah', 'Jonah', 'American', 'male', 'clear and professional'),
  v('lucian', 'Lucian', 'American', 'male', 'conversational and easygoing'),
  v('weston', 'Weston', 'American', 'male', 'warm and friendly'),
  v('simon', 'Simon', 'American', 'male', 'calm and gentle'),
  v('soren', 'Soren', 'American', 'male', 'firm and measured'),
  v('vincent', 'Vincent', 'American', 'male', 'thoughtful and clear'),
  v('elowen', 'Elowen', 'British', 'female', 'warm and soothing'),
  v('nadine', 'Nadine', 'British', 'female', 'calm and gentle'),
  v('cecily', 'Cecily', 'British', 'female', 'warm and friendly'),
  v('felicity', 'Felicity', 'British', 'female', 'upbeat and lively'),
  v('iona', 'Iona', 'British', 'female', 'bright and energetic'),
  v('tabitha', 'Tabitha', 'British', 'female', 'conversational and easygoing'),
  v('rory', 'Rory', 'British', 'male', 'upbeat and lively'),
  v('bram', 'Bram', 'British', 'male', 'calm and gentle'),
  v('gareth', 'Gareth', 'British', 'male', 'conversational and easygoing'),
  v('ewan', 'Ewan', 'British', 'male', 'bright and energetic'),
  v('hugh', 'Hugh', 'British', 'male', 'firm and measured'),
  v('kieran', 'Kieran', 'British', 'male', 'warm and friendly'),
];

export const DEFAULT_VOICE = STOCK_VOICES[0]!.id;
/** What every sample says, so voices are compared on the same words. */
export const PREVIEW_LINE = "Hi, it's me. This is how I sound when we talk.";
/** A voice the person cloned, as a character names it. */
export const OWN_VOICE_PREFIX = 'own:';

const BY_ID = new Map(STOCK_VOICES.map((voice) => [voice.id, voice]));

export function isStockVoice(id: string): boolean {
  return BY_ID.has(id);
}

export function isOwnVoice(id: string): boolean {
  return id.startsWith(OWN_VOICE_PREFIX) && id.length > OWN_VOICE_PREFIX.length;
}

export function ownVoice(cloneId: string): string {
  return `${OWN_VOICE_PREFIX}${cloneId}`;
}

/** A stock voice for `id`: itself when it is one, else the usual one. */
export function voiceLike(id: string): string {
  return BY_ID.has(id) ? id : DEFAULT_VOICE;
}

/** What a character's voice may be: a stock voice, or one they cloned. */
export function isVoiceChoice(id: string): boolean {
  return isStockVoice(id) || isOwnVoice(id);
}
