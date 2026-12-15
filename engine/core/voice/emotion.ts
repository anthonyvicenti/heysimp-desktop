/**
 * Strip the leading emotion tag from a streamed reply. Port of
 * v3/app/voice/emotion.py.
 *
 * She is asked to open each reply with a tag such as `[happy]`. The tag drives
 * her face and must never reach her voice or the transcript. Text arrives in
 * arbitrary chunks, so the tag can be split across them; this filter holds
 * text back only as long as the reply could still be a tag.
 *
 * Some models tag every paragraph, not only the first. A tag that opens a
 * later line is taken out the same way, so it is never read aloud. The reply
 * keeps the feeling it opened with. A bracket in the middle of a sentence is
 * left alone: that is her own words.
 *
 * An expression tag (voice/expressions.ts) is taken out before this filter
 * and leaves a mark (voice/marks.ts) where it stood. A feeling's tag is
 * looked for behind marks as behind spaces, and the marks are kept.
 */

import { leadLength, marksOf } from './marks.ts';

/**
 * How she can feel in a reply. The one list: the app draws a face for each
 * (lib/voiceProtocol.ts hands it on), and the Worker reads it from here for
 * the voice (worker/src/validate.ts) and for a person's own tuning of each
 * face (worker/src/pro2d.ts).
 */
export const EMOTIONS = [
  'neutral',
  'happy',
  'excited',
  'relaxed',
  'curious',
  'playful',
  'shy',
  'surprised',
  'concerned',
  'sad',
  'angry',
] as const;
export type Emotion = (typeof EMOTIONS)[number];
export const DEFAULT_EMOTION: Emotion = 'neutral';

const KNOWN: ReadonlySet<string> = new Set(EMOTIONS);

export function isEmotion(value: unknown): value is Emotion {
  return typeof value === 'string' && KNOWN.has(value);
}

/** `value` as one of her feelings, or undefined when it is not one. */
export function emotionOf(value: unknown): Emotion | undefined {
  return isEmotion(value) ? value : undefined;
}

// The longest tags are "[surprised]" and "[concerned]"; allow whitespace before one.
const MAX_TAG_PROBE = Math.max(...EMOTIONS.map((e) => e.length)) + 2 + 8;

export class EmotionTagFilter {
  private buffer = '';
  private decided = false;
  // True from the moment a tag is removed until the first spoken character,
  // so the space after "[happy]" is dropped even when it arrives later.
  private trimLeading = false;
  // Text after the opening that could still be a tag opening a line.
  private held = '';
  private lineStart = false;
  /** Null until the opening is classified; then the tag's feeling, or neutral. */
  emotion: Emotion | null = null;

  feed(chunk: string): string {
    if (this.decided) return this.later(chunk, false);
    this.buffer += chunk;
    const opening = this.tryDecide(false);
    return this.decided ? this.later(opening, false) : '';
  }

  /** Call once the stream ends: any text still held back. */
  flush(): string {
    const opening = this.decided ? '' : this.tryDecide(true);
    return this.later(opening, true);
  }

  /** Without the space after a tag. Marks there stay, joined to the word after them. */
  private trim(text: string): string {
    if (!this.trimLeading) return text;
    const lead = leadLength(text);
    const stripped = text.slice(0, lead);
    if (stripped.includes('\n')) this.lineStart = true;
    const rest = text.slice(lead);
    if (rest) this.trimLeading = false;
    return marksOf(stripped) + rest;
  }

  /** The reply after its opening, without any tag that opens a later line. */
  private later(text: string, final: boolean): string {
    this.held += text;
    const out: string[] = [];
    while (this.held) {
      if (!this.lineStart) {
        // Nothing here can be a tag until the line ends.
        const end = this.held.indexOf('\n');
        if (end === -1) {
          out.push(this.trim(this.held));
          this.held = '';
          break;
        }
        out.push(this.trim(this.held.slice(0, end + 1)));
        this.held = this.held.slice(end + 1);
        this.lineStart = true;
        continue;
      }
      const stripped = this.held.slice(leadLength(this.held));
      if (!stripped) {
        // Blank so far: pass it on and keep watching the line's start.
        out.push(this.trim(this.held));
        this.held = '';
        break;
      }
      const close = stripped.startsWith('[') ? stripped.indexOf(']') : -1;
      if (close === -1) {
        const stillOpen = stripped.startsWith('[') && stripped.length <= MAX_TAG_PROBE;
        if (stillOpen && !final) break; // Wait for the rest of what may be a tag.
        this.lineStart = false;
        continue;
      }
      this.lineStart = false;
      if (KNOWN.has(stripped.slice(1, close).trim().toLowerCase())) {
        // The blank lines (and marks) before it stay; the tag and the space after it go.
        out.push(this.trim(this.held.slice(0, this.held.length - stripped.length)));
        this.held = stripped.slice(close + 1);
        this.trimLeading = true;
      }
    }
    return out.join('');
  }

  private tryDecide(final: boolean): string {
    const lead = leadLength(this.buffer);
    const stripped = this.buffer.slice(lead);
    if (!stripped) return final ? this.decide(DEFAULT_EMOTION, marksOf(this.buffer)) : '';
    if (!stripped.startsWith('[')) return this.decide(DEFAULT_EMOTION, this.buffer);
    const close = stripped.indexOf(']');
    if (close === -1) {
      // Still possibly a tag. Give up once it is longer than any real one.
      if (final || stripped.length > MAX_TAG_PROBE) return this.decide(DEFAULT_EMOTION, this.buffer);
      return '';
    }
    const name = stripped.slice(1, close).trim().toLowerCase();
    if (isEmotion(name)) {
      this.trimLeading = true;
      return this.decide(name, marksOf(this.buffer.slice(0, lead)) + this.trim(stripped.slice(close + 1)));
    }
    // A bracket that is not one of ours is ordinary text; say it.
    return this.decide(DEFAULT_EMOTION, this.buffer);
  }

  private decide(emotion: Emotion, remainder: string): string {
    this.decided = true;
    this.emotion = emotion;
    this.buffer = '';
    return remainder;
  }
}
