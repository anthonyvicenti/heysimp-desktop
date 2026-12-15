/**
 * What her voice is told along with the words. Port of v3/app/voice/direction.py.
 *
 * She opens every reply with one feeling (voice/emotion.ts). That tag is taken
 * out of what is read aloud and shown, and it drives her face. HeyGen Voice
 * can take it back as direction, so she sounds the way she looks: a tag in
 * square brackets in front of the words is not spoken, and colours roughly the
 * next 230 characters.
 *
 * HeyGen Voice also says a very short line twice now and then ("Yes, yes.").
 * With a [pause] in front instead of a feeling it rarely does, so a line that
 * short is sent with the pause and without the feeling.
 *
 * The Worker's `/v1/speech` takes `emotion` and `direction` as well as the
 * words. `directionFor` is the lead for one sentence (what a call sends with
 * each), and `directed` is a whole reply as HeyGen should read it.
 */
import type { Emotion } from './emotion.ts';

/**
 * The feeling she names, as the tag HeyGen knows it by. "neutral" has none.
 * The Worker reads this table and the pause below, and directs a line it is
 * sent bare with `directed` (worker/src/direction.ts), so a lead chosen here
 * is always one it takes.
 */
export const HEYGEN_TAGS: Readonly<Record<Exclude<Emotion, 'neutral'>, string>> = {
  happy: '[happy]',
  excited: '[excited]',
  relaxed: '[calm]',
  curious: '[curious]',
  playful: '[playful]',
  shy: '[shy]',
  surprised: '[surprised]',
  concerned: '[worried]',
  sad: '[sad]',
  angry: '[angry]',
};
/** A line shorter than this is one HeyGen may say twice. */
export const SHORT_LINE_CHARS = 12;
export const SHORT_LINE_LEAD = '[pause]';
// A tag wears off after about 230 characters, so a long reply is told again at
// the first sentence that starts past this many.
const TAG_REACH_CHARS = 200;
const SENTENCE_BREAK = /([.!?…])\s+/gu;

function tagOf(emotion: string | null | undefined): string {
  return (HEYGEN_TAGS as Record<string, string>)[emotion ?? ''] ?? '';
}

/** What goes in front of one line: the pause for a very short one, else her feeling's tag, else ''. */
export function directionFor(text: string, emotion?: string | null, felt = true): string {
  const words = text.trim();
  if (!words) return '';
  if (words.length < SHORT_LINE_CHARS) return SHORT_LINE_LEAD;
  return felt ? tagOf(emotion) : '';
}

/** `text` as HeyGen Voice is sent it, felt as `emotion`. */
export function directed(text: string, emotion?: string | null, felt = true): string {
  const words = text.trim();
  if (!words) return text;
  if (words.length < SHORT_LINE_CHARS) return `${SHORT_LINE_LEAD} ${words}`;
  const tag = felt ? tagOf(emotion) : '';
  if (!tag) return words;
  const said: string[] = [];
  let sinceTag = TAG_REACH_CHARS;
  for (const sentence of words.replace(SENTENCE_BREAK, '$1\u0000').split('\u0000')) {
    if (sinceTag >= TAG_REACH_CHARS) {
      said.push(`${tag} ${sentence}`);
      sinceTag = 0;
    } else {
      said.push(sentence);
    }
    sinceTag += sentence.length + 1;
  }
  return said.join(' ');
}
