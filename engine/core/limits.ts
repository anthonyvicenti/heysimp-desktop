/**
 * The limits everything here keeps to. The database holds the same ones as
 * CHECK constraints and triggers (supabase/migrations): change both together.
 * Ported from v3/app/store/models.py.
 *
 * The last part is what one request to the Worker may carry. The Worker
 * checks against these same constants (worker/src/validate.ts and its routes
 * import this file), so each is written once.
 *
 * Plain TypeScript with no imports: the Worker bundles it too.
 */

export const MAX_DISPLAY_NAME_CHARS = 40;
export const MAX_ABOUT_CHARS = 600;
export const MAX_CHAT_MODEL_CHARS = 100;

export const MAX_CHARACTER_NAME_CHARS = 30;
export const MAX_TAGLINE_CHARS = 80;
export const MAX_PERSONALITY_CHARS = 1500;
export const MAX_BACKSTORY_CHARS = 1500;
export const MAX_SPEAKING_STYLE_CHARS = 400;
/** A whole sheet edited by hand. */
export const MAX_SHEET_CHARS = 8000;
export const MAX_VOICE_CHARS = 80;
/** Voices of their own one person can keep, and new ones they can make in a day
 * (the Worker counts both, worker/src/routes/voices.ts). */
export const MAX_OWN_VOICES = 3;
export const OWN_VOICES_MADE_PER_DAY = 5;
/** On a person's list at once, and in their archive. */
export const MAX_CHARACTERS_PER_USER = 20;
export const MAX_ARCHIVED_CHARACTERS_PER_USER = 200;

export const MAX_MESSAGE_CONTENT_CHARS = 8000;
/** A reading may fetch one extra line to find a turn boundary. Only this many may be extracted or staged. */
export const LINES_PER_READING = 200;
/** What she was about to say when cut off: enough to pick the thought up again. */
export const MAX_UNSAID_CHARS = 600;

export const MAX_MEMORY_CHARS = 400;
export const MAX_MEMORIES_PER_CHARACTER = 400;
export const MAX_PAST_MEMORIES_PER_CHARACTER = 200;
/** An erasure can inspect both current and superseded notes for one character. */
export const MAX_ERASURE_MEMORIES = MAX_MEMORIES_PER_CHARACTER + MAX_PAST_MEMORIES_PER_CHARACTER;
export const MAX_EPISODE_CHARS = 600;

export const MEMORY_CATEGORIES = ['fact', 'preference', 'person', 'event', 'routine'] as const;
export const DEFAULT_IMPORTANCE = 3;

/** How a call ended. */
export const CALL_ENDS = ['person', 'dropped', 'idle', 'time_limit', 'fault'] as const;

// --- what one request to the Worker may carry (contract/chat.ts has the shapes) -------------

/** One line to be spoken (`POST /v1/speech`). */
export const MAX_SPEECH_CHARS = 600;
/** One embedding request (`POST /v1/embed`). */
export const MAX_EMBED_TEXTS = 32;
export const MAX_EMBED_TEXT_CHARS = 2000;
/** A chat request (`POST /v1/chat`): the most it may ask to be written, and all its messages together. */
export const MAX_CHAT_TOKENS = 1000;
export const MAX_CHAT_REQUEST_CHARS = 60_000;
/**
 * Embeddings are text-embedding-3-small at this size. The `memories.embedding`
 * column is declared with the same number (supabase/migrations): change both
 * together.
 */
export const EMBEDDING_DIMENSIONS = 512;
/** A question for the PC router (`POST /v1/route`): the message, the turns before it, the assistants named. */
export const MAX_ROUTE_TEXT_CHARS = 2000;
export const MAX_ROUTE_TURNS = 4;
export const MAX_ROUTE_TURN_CHARS = 600;
export const MAX_ROUTE_ASSISTANTS = 8;
export const MAX_ROUTE_ASSISTANT_CHARS = 80;
/** A voice of their own (`POST /v1/voices`): its name, and the recording it is made from. */
export const MAX_VOICE_NAME_CHARS = 40;
export const MAX_VOICE_SAMPLE_BYTES = 10 * 1024 * 1024;
/** A picture sent to the avatar builder (`/v1/pro2d/*`): the most it may weigh. */
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
