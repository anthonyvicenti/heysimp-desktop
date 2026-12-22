/**
 * Cuts a reply into the pieces the local voice makes one at a time.
 *
 * Pocket TTS returns nothing until a whole piece is made, so the wait before
 * she speaks grows with the length of the first one. The first two pieces may
 * therefore end at a comma or a dash, where a voice pauses anyway: the first
 * is short to start soon, and the second is made while the first plays. After
 * that whole sentences sound best.
 */
import { splitSpeakableSentences } from './hardware';

/** The fewest characters the first and second piece may have. A shorter one ends before the next is ready. */
const OPENING_MIN = [8, 20] as const;
/** Never leave a scrap this short for the next piece when the whole reply is known. */
const SCRAP = 10;
const PAUSE = /[.!?…]+["”’)]?(?=\s)|[,;:—–](?=\s)|\n/g;
const ABBREVIATION = /(?:^|\s)(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e)\.$/i;

export class SpeechPieces {
  private rest = '';
  private taken = 0;

  /** The pieces that are complete now that `text` has arrived. */
  feed(text: string): string[] {
    this.rest += text;
    return this.take(false);
  }

  /** What is left once the reply is over, after any last `text`. */
  flush(text = ''): string[] {
    this.rest += text;
    return this.take(true);
  }

  private take(final: boolean): string[] {
    const out: string[] = [];
    while (this.taken < OPENING_MIN.length) {
      const end = this.pause(OPENING_MIN[this.taken] ?? 0, final);
      if (end < 0) break;
      out.push(this.rest.slice(0, end).trim());
      this.rest = this.rest.slice(end);
      this.taken += 1;
    }
    // Until the opening is out, wait for its pause; the rest goes by sentence.
    if (final || this.taken >= OPENING_MIN.length) {
      const { sentences, remainder } = splitSpeakableSentences(this.rest, final);
      this.rest = remainder;
      this.taken += sentences.length;
      out.push(...sentences);
    }
    return out;
  }

  private pause(min: number, final: boolean): number {
    for (const match of this.rest.matchAll(PAUSE)) {
      const end = match.index + match[0].length;
      const piece = this.rest.slice(0, end).trim();
      if (piece.length < min || ABBREVIATION.test(piece)) continue;
      if (final && this.rest.slice(end).trim().length < SCRAP) return -1;
      return end;
    }
    return -1;
  }
}

/** A whole reply at once. */
export function speechPieces(text: string): string[] {
  return new SpeechPieces().flush(text);
}
