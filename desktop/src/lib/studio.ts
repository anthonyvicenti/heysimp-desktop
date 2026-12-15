import { CARD_LIMITS, withCardNames, type CardData } from '../../../engine/core/characters/card.ts';

export type { CardData };

export type Look = 'Nova' | 'Luna' | 'Riley' | 'Sage';
export const TRAITS = ['Warm', 'Playful', 'Witty', 'Calm', 'Curious', 'Confident', 'Shy', 'Practical'] as const;
export const SWITCHES = {
  concise: 'Keep replies short',
  questions: 'Ask follow-up questions',
  initiative: 'Take the lead in scenes',
  avoidSpoilers: 'Avoid spoilers',
} as const;
export const LIMITS = CARD_LIMITS;
export interface StudioDraft extends CardData {
  traits: string[];
  style: string;
  look: Look;
  switches: Record<keyof typeof SWITCHES, boolean>;
}
export interface StudioView {
  draft: StudioDraft;
  connected: boolean;
  sourceName: string;
  canUpdate: boolean;
  provider: string;
  maxChars: number;
  maxName: number;
}
export interface Imported {
  draft: StudioDraft;
  warnings: string[];
  format: string;
}
export interface StudioAPI {
  view(): Promise<StudioView>;
  importCard(): Promise<Imported | null>;
  exportCard(draft: StudioDraft): Promise<boolean>;
  assist(draft: StudioDraft): Promise<string>;
  save(draft: StudioDraft, createNew: boolean): Promise<void>;
  close(): void;
}
declare global {
  interface Window { studio: StudioAPI }
}

export const LOCAL_BUDGET = 24_000;
const looks: Look[] = ['Nova', 'Luna', 'Sage', 'Riley'];
const cues: Record<typeof TRAITS[number], string> = {
  Warm: 'Greet them with warmth. Show care by noticing small details.',
  Playful: 'Keep things playful and invite them into the joke.',
  Witty: 'Use dry wit and clever observations without putting them down.',
  Calm: 'Respond calmly and leave room for a pause.',
  Curious: 'Be curious about what matters to them.',
  Confident: 'Offer a clear point of view and admit uncertainty.',
  Shy: 'Open up gradually, with a little hesitation.',
  Practical: 'Offer concrete help when it is wanted.',
};
const behaviors: Record<keyof typeof SWITCHES, string> = {
  concise: 'Aim for a single short sentence per reply.',
  questions: 'Ask a natural follow-up question when it helps the conversation.',
  initiative: 'Take initiative in the scene while leaving their choices up to them.',
  avoidSpoilers: 'Avoid spoilers unless they ask for them.',
};
const flags = Object.keys(SWITCHES) as (keyof typeof SWITCHES)[];

export function blankDraft(name: string, personality: string): StudioDraft {
  return {
    name, personality, look: looks.find(look => look === name) ?? 'Nova',
    description: '', scenario: '', firstMessage: '', examples: '', alternateGreetings: [],
    style: '', traits: [], switches: { concise: false, questions: false, initiative: false, avoidSpoilers: false },
  };
}

// Only replace the two name tokens. Never evaluate expressions from a card.
export function withNames(text: string, name: string): string {
  return withCardNames(text, name);
}

function directions(draft: StudioDraft): string {
  const traits = TRAITS.filter(t => draft.traits.includes(t)).map(t => cues[t]);
  const preferences = flags.filter(flag => draft.switches[flag]).map(flag => behaviors[flag]);
  return [...traits, ...preferences].join(' ');
}

/** The preview and the character sent to chat always use the same words. */
export function renderPersona(draft: StudioDraft): string {
  const text = [
    draft.personality.trim(), directions(draft),
    draft.description.trim() && 'Background\n' + draft.description.trim(),
    draft.style.trim() && 'How you speak\n' + draft.style.trim(),
    draft.scenario.trim() && 'Setting\n' + draft.scenario.trim(),
    draft.firstMessage.trim() && 'Opening line\n' + draft.firstMessage.trim(),
    draft.examples.trim() && 'Example dialogue\n' + draft.examples.trim(),
  ].filter(Boolean).join('\n\n');
  return withNames(text, draft.name);
}

/** Export the current choices in portable prose. Leave standard tokens intact. */
export function shareable(draft: StudioDraft): CardData {
  const { name, description, scenario, firstMessage, examples, alternateGreetings } = draft;
  const personality = [draft.personality, directions(draft), draft.style && 'How you speak\n' + draft.style]
    .filter(Boolean).join('\n\n');
  return { name, description, personality, scenario, firstMessage, examples, alternateGreetings };
}

function field(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length > max || /[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) {
    throw Error('Check the length and text of the character fields.');
  }
  return value.replace(/\r\n?/g, '\n').trim();
}

/** Validate the IPC boundary separately from the controls in the editor. */
export function readDraft(value: unknown): StudioDraft {
  if (!value || typeof value !== 'object') throw Error('Open the character again.');
  const raw = value as Partial<StudioDraft>;
  const draft = blankDraft(field(raw.name, LIMITS.name), field(raw.personality, LIMITS.personality));
  if (/[\n\t]/.test(draft.name)) throw Error('Use one line for the name.');
  if (!raw.look || !looks.includes(raw.look) || !Array.isArray(raw.traits) || raw.traits.length > TRAITS.length ||
    raw.traits.some(trait => !TRAITS.some(t => t === trait)) || !raw.switches ||
    flags.some(flag => typeof raw.switches?.[flag] !== 'boolean')) throw Error('Check the character options.');
  draft.look = raw.look;
  draft.traits = [...new Set(raw.traits)];
  for (const flag of flags) draft.switches[flag] = raw.switches[flag];
  for (const part of ['description', 'scenario', 'firstMessage', 'examples', 'style'] as const) {
    draft[part] = field(raw[part], LIMITS[part]);
  }
  if (!Array.isArray(raw.alternateGreetings) || raw.alternateGreetings.length > LIMITS.alternateGreetings) {
    throw Error('Check the alternate greetings.');
  }
  draft.alternateGreetings = raw.alternateGreetings.map(g => field(g, LIMITS.firstMessage)).filter(Boolean);
  return draft;
}
