/**
 * The chat models a person can have their characters speak with. Port of
 * v3/app/voice/chat_models.py, which says how each was tried (December 2026)
 * and why others were left out. The Worker allows exactly these: its price
 * table (worker/src/prices.ts) is keyed by the ids listed here, and does not
 * type-check with one missing or one too many.
 *
 * Prices are OpenRouter's on that day, in US cents for a million tokens, for
 * showing. What a request is charged is the Worker's own table.
 */
import { MAX_CHAT_MODEL_CHARS } from './limits.ts';

export interface ChatModel {
  /** As OpenRouter names it. */
  id: string;
  name: string;
  /** A line for whoever is choosing: what it is like to talk to. */
  about: string;
  inputCents: number;
  outputCents: number;
}

/** The most used for role-play first. The first is who plays the characters for anyone who has not chosen. */
const LISTED = [
  {
    id: 'deepseek/deepseek-v4.1-flash',
    name: 'DeepSeek V4.1 Flash',
    about:
      'The most used for role-play. Quick and unguarded: gives a character a past and tells it straight, dark parts included.',
    inputCents: 5,
    outputCents: 48,
  },
  {
    id: 'z-ai/glm-5.3-flash',
    name: 'GLM 5.3 Flash',
    about: 'The fastest here. Short, vivid lines with some poetry in them; steady on heavy subjects.',
    inputCents: 10,
    outputCents: 34,
  },
  {
    id: 'xiaomi/mimo-v2.6-pro',
    name: 'MiMo v2.6 Pro',
    about:
      'Popular for role-play. Teasing and in the moment, with the most attitude. A little slower to start, and the dearest here.',
    inputCents: 43,
    outputCents: 87,
  },
  {
    id: 'openai/gpt-6-luna',
    name: 'GPT-6 Luna',
    about: 'Even and quick. Lets a romantic scene fade out where the others just say no.',
    inputCents: 10,
    outputCents: 50,
  },
  {
    id: 'anthropic/claude-haiku-5.5',
    name: 'Claude Haiku 5.5',
    about:
      'What the characters were tuned on. The most careful of these, and the most likely to check on you when things get heavy.',
    inputCents: 10,
    outputCents: 50,
  },
] as const satisfies readonly ChatModel[];

/** A model on the list, as OpenRouter names it. */
export type ChatModelId = (typeof LISTED)[number]['id'];

export const CHAT_MODELS: readonly ChatModel[] = LISTED;

/** Who plays the characters for anyone who has not chosen. */
export const DEFAULT_CHAT_MODEL = CHAT_MODELS[0]!.id;
/**
 * Who writes characters and reads conversations for what to remember. v3 used
 * Claude Haiku 5.5 for this; the system 1 plan has DeepSeek do it, at about a
 * tenth of the price for what it reads.
 */
export const DEFAULT_WRITER_MODEL = 'deepseek/deepseek-v4.1-flash';

export function isOffered(id: string): boolean {
  return CHAT_MODELS.some((model) => model.id === id);
}

/**
 * The model a person's characters speak with: their choice while it is still
 * offered, the usual one otherwise. What is stored is never trusted as it is.
 */
export function modelFor(choice: string | null | undefined): string {
  return choice && choice.length <= MAX_CHAT_MODEL_CHARS && isOffered(choice) ? choice : DEFAULT_CHAT_MODEL;
}
