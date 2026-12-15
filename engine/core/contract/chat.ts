/**
 * What the apps and the Worker say to each other (system 1 contract, "The
 * Worker's API"): the JSON body of each request, written once. The apps'
 * client (core/worker/client.ts) sends these shapes and the Worker's checks
 * (worker/src/validate.ts) read them, so a field renamed, added or dropped on
 * one side stops the other from type-checking until both agree.
 *
 * These are what a well-made app sends. The Worker takes none of it on trust:
 * every field of what arrives is checked against the bounds in limits.ts, her
 * feelings (voice/emotion.ts) and the chat models (chatModels.ts), which it
 * reads from the core too.
 *
 * Types and plain lists only: the Worker, the desktop and the phone all
 * bundle it.
 */
import type { MindLine } from '../mind/prompts.ts';

/** What a request is counted under in the day's spending. */
export const CHAT_FEATURES = ['chat', 'call', 'memory', 'character'] as const;
export type ChatFeature = (typeof CHAT_FEATURES)[number];
export const SPEECH_FEATURES = ['voice', 'call'] as const;
export type SpeechFeature = (typeof SPEECH_FEATURES)[number];
export const ROUTE_FEATURES = ['chat', 'call'] as const;
export type RouteFeature = (typeof ROUTE_FEATURES)[number];

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** `POST /v1/chat`: one reply, streamed. */
export interface ChatBody {
  /** One of the chat models (chatModels.ts), as OpenRouter names it. */
  model: string;
  /** At least one; MAX_CHAT_REQUEST_CHARS of text between them at most. */
  messages: ChatMessage[];
  feature: ChatFeature;
  /** 1 to MAX_CHAT_TOKENS. Left out, the most allowed. */
  max_tokens?: number;
  /** 0 to 2. */
  temperature?: number;
}

/** `POST /v1/embed`: one vector of EMBEDDING_DIMENSIONS numbers per text, in order. */
export interface EmbedBody {
  /** 1 to MAX_EMBED_TEXTS texts, each of 1 to MAX_EMBED_TEXT_CHARS characters. */
  texts: string[];
  feature: 'memory';
}

export interface RouteTurn {
  role: 'user' | 'character';
  text: string;
}

/** `POST /v1/route`: whether a message asks for work on the person's computer. */
export interface RouteBody {
  /** Their message: MAX_ROUTE_TEXT_CHARS at most. */
  text: string;
  /** The turns before it, oldest first, for short replies such as "do it". */
  history?: RouteTurn[];
  /** The assistants on their computer, as "claude-code (project heysimp)". */
  assistants?: string[];
  feature: RouteFeature;
}

/** `POST /v1/speech`: one line in her voice, as an MP3. */
export interface SpeechBody {
  /** 1 to MAX_SPEECH_CHARS characters. */
  text: string;
  /** A stock voice's name, or "own:<id>" for one the person cloned. */
  voice: string;
  /** How she feels saying it: one of EMOTIONS (voice/emotion.ts). */
  emotion?: string;
  /** The lead already chosen for this line (voice/direction.ts). With none, the Worker directs it from `emotion`. */
  direction?: string;
  feature: SpeechFeature;
}

export const LISTEN_KINDS = ['judge', 'notes', 'brief'] as const;
export type ListenKind = (typeof LISTEN_KINDS)[number];

/**
 * A line of a call she is listening in on: "you" from their microphone,
 * "them" from the computer's sound, and (judging only) "her" for her own
 * words to the user and "screen" for what a look at their screen showed.
 * `speaker` is who on the call said it, when the desktop told the voices
 * apart; `ago` the seconds before the request that the line ended.
 */
export type ListenLine = MindLine;

/** `POST /v1/listen`: a stretch of a call, for the desktop's listen-in. */
export interface ListenBody {
  /**
   * judge: should she say something now; notes: meeting notes for the
   * stretch; brief: a short memory of the call, written from its notes
   * (`earlier`) alone.
   */
  kind: ListenKind;
  /** None are needed for a brief. */
  lines: ListenLine[];
  /** The person's own name, to recognise when they are spoken to. */
  name?: string;
  /** The character's name. */
  character?: string;
  /** What she has said about this call lately, so she does not repeat it. */
  recent?: string[];
  /** Notes already written for the call's earlier part. */
  earlier?: string;
  /** What they asked her to keep an eye on (judging). Apps of 0.3.2 and older do not send it. */
  asks?: string[];
}

/** `POST /v1/look`: one screenshot they asked her to look at. */
export interface LookBody {
  /** A JPEG or PNG, as base64. */
  image: string;
  question?: string;
}
