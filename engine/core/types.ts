/**
 * The records the core keeps and reads: plain shapes, no behaviour. They
 * mirror the tables in supabase/migrations (camelCase here, snake_case there).
 */
import type { CALL_ENDS, MEMORY_CATEGORIES } from './limits.ts';

export type Role = 'user' | 'assistant';
/** How a line reached the person: typed, or spoken on a call. */
export type Channel = 'chat' | 'call';
export type CallEnd = (typeof CALL_ENDS)[number];
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];
export type MemorySource = 'conversation' | 'user';
/** Which memories a search looks through: true now, what used to be, or both. */
export type WhichMemories = 'current' | 'past' | 'all';

export interface Profile {
  userId: string;
  displayName: string;
  about: string;
  /** IANA name. '' until the app reports it. */
  timezone: string;
  /** Who they are talking to, or null. */
  activeCharacterId: string | null;
  /** The chat model they chose. '' is the usual one. */
  chatModel: string;
  onboardedAt: Date | null;
  createdAt: Date;
}

export interface ProfileChanges {
  displayName?: string;
  about?: string;
  timezone?: string;
  activeCharacterId?: string | null;
  /** True marks onboarding finished (the first time is kept). */
  onboarded?: boolean;
  chatModel?: string;
}

/** Everything a person chooses about a character. */
export interface CharacterDraft {
  name: string;
  /** What was written about them. May be empty when `traits` say what they are like. */
  personality: string;
  /** A stock voice's name, or "own:<id>" for one they cloned. */
  voice: string;
  tagline?: string;
  backstory?: string;
  speakingStyle?: string;
  avatar?: string;
  /** Trait ids (characters/traits.ts), in the order picked. */
  traits?: string[];
  /** Their whole sheet rewritten by hand. '' while it follows the parts. */
  sheet?: string;
}

export interface Character {
  id: string;
  userId: string;
  /** The preset it was added from ("nova"), or null for one they made. */
  preset: string | null;
  name: string;
  tagline: string;
  personality: string;
  backstory: string;
  speakingStyle: string;
  voice: string;
  avatar: string;
  traits: string[];
  sheet: string;
  archivedAt: Date | null;
  createdAt: Date;
  /** Exact database value including sub-millisecond precision for conditional writes. */
  updatedAtRaw?: string;
  updatedAt: Date;
}

export interface Message {
  id: string;
  characterId: string;
  role: Role;
  content: string;
  emotion: string | null;
  channel: Channel;
  createdAt: Date;
  /** Her voice was stopped before the end of this line. */
  cutShort: boolean;
  /** A typed reply cut short: how much of `content` they heard. Null otherwise. */
  heardChars: number | null;
  /** A line of a call cut short: what she was about to say and never did. */
  unsaid: string;
}

export interface NewMessage {
  role: Role;
  content: string;
  emotion?: string | null;
  channel?: Channel;
  cutShort?: boolean;
  unsaid?: string;
}

/** One voice call, once it is over. */
export interface Call {
  id: string;
  characterId: string;
  startedAt: Date;
  endedAt: Date;
  endedBy: CallEnd;
  /** She was speaking when it ended. */
  midSentence: boolean;
}

export interface MemoryDraft {
  content: string;
  category?: MemoryCategory;
  importance?: number;
  source?: MemorySource;
  /** The day it is about, as YYYY-MM-DD, when it is about one particular day. */
  eventDate?: string | null;
}

export interface Memory {
  id: string;
  characterId: string;
  content: string;
  category: MemoryCategory;
  importance: number;
  source: MemorySource;
  /** YYYY-MM-DD, or null. */
  eventDate: string | null;
  createdAt: Date;
  updatedAt: Date;
  /** Set once something newer took its place: from then on it is history. */
  supersededAt: Date | null;
  supersededBy: string | null;
  /** Monotonic per-memory revision bumped whenever `content` changes. */
  contentRevision?: number;
}

/** What one conversation was about, in a few sentences. */
export interface Episode {
  id: string;
  characterId: string;
  summary: string;
  startedAt: Date;
  endedAt: Date;
}

/** A conversation with unread lines, due to be read for memories. */
export interface DueConversation {
  characterId: string;
  unread: number;
  lastAt: Date;
}

/** What a conversation's readings have found out, kept with it for the next one, on any device. */
export interface ReadingState {
  /** How many lines at once to read, after an answer about more of them could not be read. Null: as many as fit. */
  linesAtOnce: number | null;
  /** Readings in a row that went well at that many. */
  cleanReadings: number;
  /** Readings in a row in which even the smallest part could not be read. */
  failures: number;
}

/**
 * One conversation taken to read: its oldest unread lines, and the lease it
 * is held under. Only the holder of the lease can end the reading.
 */
/**
 * Something they asked to have forgotten that has not all been gone through
 * yet, kept with the conversation so that any later pass, on any device,
 * goes on from where this one stopped (memory/forget.ts).
 */
export interface Forgetting {
  what: string;
  /** Memories and summaries already looked at and left: not shown again. */
  kept: { memories: string[]; summaries: string[] };
  /**
   * How many of the memories nearest it in meaning are still to be shown.
   * Null before any were looked for.
   */
  nearest: number | null;
  /**
   * The place in the conversation of the oldest line looked at: the lines
   * before it are still to go through. Null before any was.
   */
  before: number | null;
}

/** A line that shares a word with what was asked about, with the lines said either side of it. */
export interface MatchingLine {
  /** Its place in the conversation: what `before` is given to go on from it. */
  place: number;
  line: Message;
  /** The parts of a long line that hold the words. Null for a line short enough to show whole. */
  passage: string | null;
  /** The line and the lines either side, in the order they were said. */
  around: Message[];
  /** Lines in this group still waiting for extraction, including neighbours. */
  unreadIds: string[];
}

/** Parsed proposals only. The store binds a paused review to its initial
 * revision and expiry. No transcript, generated summary or embedding. */
export interface ReadingReview {
  sourceIds: string[];
  carriedEpisodeId: string | null;
  startedAt: string;
  endedAt: string;
  changes: ReadingEnd['changes'];
  topics: string[];
  /** Next page of proposals, in topic order. Indices refer to add, replace, update in that order. */
  next: number;
  rejected: number[];
}

export interface ClaimedReading extends ReadingState {
  review?: ReadingReview;
  lease: string;
  /** None when the conversation was taken only to go on forgetting. */
  lines: Message[];
  /** What is still waiting to be forgotten. */
  forgetting: Forgetting[];
}

/**
 * One conversation taken without reading it, to erase from it (forget.ts).
 * It is handed back as it was found: what its readings have found out, and
 * what is left of the wait after a reading that failed.
 */
export interface HeldConversation extends ReadingState {
  lease: string;
  retrySeconds: number;
  /** What is still waiting to be forgotten. */
  forgetting: Forgetting[];
}

/** A memory said again: better (`update`), or as what is true now (`replace`). */
export interface RewordedMemory {
  memoryId: string;
  content: string;
  importance: number | null;
  eventDate: string | null;
}

/** How a reading ends. All of it is written together, or none of it. */
export interface ReadingEnd extends ReadingState {
  /** Exact accepted input, including any lines that are still unread. */
  sourceIds: string[];
  carriedEpisodeId: string | null;
  /** Stage screening progress without publishing or erasing anything. */
  review?: ReadingReview;
  /** Only this subset of the input is finished. */
  read: string[];
  /** Lines it gives no readable answer about: left out of later readings, and not marked read. */
  setAside: string[];
  /** What reading them changes about what is remembered. */
  changes: { delete: string[]; replace: RewordedMemory[]; update: RewordedMemory[]; add: MemoryDraft[] };
  /** What the stretch was about: more of the conversation `extend` names, or a new one. Null: nothing to keep. */
  episode: { extend: string | null; summary: string; startedAt: Date; endedAt: Date } | null;
  /** How long before the conversation is read again. 0: no wait. */
  retrySeconds: number;
  /**
   * What was chosen to be forgotten (forget.ts), erased with the rest or not
   * at all: lines anywhere in the conversation, and summaries of it. The
   * memories chosen are among `changes.delete`.
   */
  erase: string[];
  eraseSummaries: string[];
  /** What is still waiting to be forgotten after this write. Left out: as it was. */
  forgetting?: Forgetting[];
}

/** What ending a reading wrote and erased, in counts. */
export interface ReadingWritten {
  added: number;
  reworded: number;
  replaced: number;
  /**
   * Memories deleted by name: the ones reading found untrue, and the ones
   * chosen to be forgotten. What each had replaced goes with it, uncounted.
   */
  dropped: number;
  erasedLines: number;
  /** Summaries erased by name (not those that went with a line of their conversation). */
  erasedSummaries: number;
}
