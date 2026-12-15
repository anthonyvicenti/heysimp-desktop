/**
 * Her extra expressions: faces her 2D avatar was built with beyond the fixed
 * feelings (a cold glare, starry eyes, a side-eye...), each listed in the
 * model's `customExpressions`. The app reads the list off the avatar on
 * stage and hands it in as plain data; a character whose avatar has none is
 * told nothing about them.
 *
 * She is told their ids, and may put one in curly braces before any sentence
 * of a reply: `{starry_eyes} Oh, I love that!`. Square brackets are her
 * feeling's (voice/emotion.ts), so the two cannot be taken for each other.
 * The tag is taken out of what is shown, said and stored; the sentence it
 * goes with carries the expression, and is said in the tone of the
 * expression's `talkStyle` when that is one of the feelings.
 *
 * Text arrives in arbitrary chunks, so a tag can be split across them: what
 * may still be one is held back until it is known. A tag with an id she was
 * not given is dropped without a trace. A brace that cannot be a tag (a
 * sentence in it, punctuation) is her own words and stays.
 *
 * Told all this, a model still now and then writes an expression in square
 * brackets, in place of her feeling (`[cringe_disgust] Sardines?`, DeepSeek,
 * 8 Dec 2026). One of her expressions in square brackets is taken as its tag
 * too; any other square brackets are left to the feeling's filter.
 */
import { DEFAULT_EMOTION, type Emotion, isEmotion } from './emotion.ts';
import { MARK_COUNT, markFor, markIndex, withoutMarks } from './marks.ts';
import { tidy } from './sentences.ts';

/** One extra expression, as she is told it and as a sentence carries it. */
export interface ExtraExpression {
  /** As the model names it: `starry_eyes`. */
  id: string;
  /** What it looks like, in a word or two: "Starry Eyes". */
  label: string;
  /** The voice it is said in, as the model has it: "happy", "grumpy". */
  talkStyle?: string;
}

/** She is told at most this many. Models have about seven. */
export const MAX_EXPRESSIONS = Math.min(16, MARK_COUNT);
const ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const MAX_LABEL_CHARS = 40;
const MAX_STYLE_CHARS = 24;
// What may stand between the braces of a tag: an id, or a label written out.
const TAG = /^[A-Za-z0-9 _\-/]{1,40}$/;
const TAG_SO_FAR = /^[A-Za-z0-9 _\-/]{0,40}$/;

/**
 * A talkStyle that is not one of the feelings, and the feeling that says it.
 * "neutral" and anything not here leave the sentence in its own feeling.
 */
const STYLE_TONES: Readonly<Record<string, Emotion>> = {
  grumpy: 'angry',
  annoyed: 'angry',
  irritated: 'angry',
  cross: 'angry',
  smug: 'playful',
  teasing: 'playful',
  mischievous: 'playful',
  cheerful: 'happy',
  joyful: 'happy',
  thrilled: 'excited',
  calm: 'relaxed',
  worried: 'concerned',
  anxious: 'concerned',
  scared: 'concerned',
  embarrassed: 'shy',
  flustered: 'shy',
  gloomy: 'sad',
  shocked: 'surprised',
};

/** How a tag or a label is matched: lower case, words joined by "_". */
function nameOf(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function cleanLabel(value: unknown, id: string): string {
  const label =
    typeof value === 'string'
      ? value
          .replace(/[\u0000-\u001f\u007f{}[\]<>]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, MAX_LABEL_CHARS)
          .trim()
      : '';
  return label || id.replace(/[_-]+/g, ' ');
}

/**
 * The expressions in a model's `customExpressions` that she can be told:
 * each with a usable id, once, at most MAX_EXPRESSIONS. Anything else is
 * left out. The list comes from a model file, so nothing in it is trusted.
 */
export function usableExpressions(list: unknown): ExtraExpression[] {
  if (!Array.isArray(list)) return [];
  const out: ExtraExpression[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (out.length >= MAX_EXPRESSIONS) break;
    if (!item || typeof item !== 'object') continue;
    const { id, label, talkStyle } = item as Record<string, unknown>;
    if (typeof id !== 'string' || !ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    const expression: ExtraExpression = { id, label: cleanLabel(label, id) };
    if (typeof talkStyle === 'string') {
      const style = talkStyle.trim().toLowerCase().slice(0, MAX_STYLE_CHARS);
      if (/^[a-z][a-z _-]*$/.test(style)) expression.talkStyle = style;
    }
    out.push(expression);
  }
  return out;
}

/** At most this many switched-off ids are kept for one character (the column's own bound). */
export const MAX_EXPRESSIONS_OFF = 32;

/**
 * Which of her avatar's extras a character may not use, as kept on the
 * character: well-formed ids, each once, at most `MAX_EXPRESSIONS_OFF`.
 * Everything else is on, so all are on by default and a new one is too.
 */
export function cleanExpressionsOff(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  const out: string[] = [];
  for (const id of ids) {
    if (out.length >= MAX_EXPRESSIONS_OFF) break;
    if (typeof id === 'string' && ID.test(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

/** The extras she is offered: her avatar's, less those switched off for her. */
export function allowedExpressions<T extends { id: string }>(list: readonly T[], off: readonly string[]): T[] {
  if (!off.length) return [...list];
  const blocked = new Set(off);
  return list.filter((expression) => !blocked.has(expression.id));
}

/**
 * The feeling a sentence with `expression` is said in: its talkStyle when
 * that is (or stands for) one of the feelings, other than neutral; otherwise
 * the sentence's own.
 */
export function toneFor(expression: ExtraExpression | null | undefined, own: Emotion): Emotion {
  const style = expression?.talkStyle?.trim().toLowerCase() ?? '';
  const tone = isEmotion(style) ? style : STYLE_TONES[style];
  return tone && tone !== DEFAULT_EMOTION ? tone : own;
}

/**
 * What she is told about her extra expressions, after the feeling tag's
 * instructions. '' when she has none. `tagIsNever` is "spoken" on a call and
 * "shown" when typing, as for the feeling tag.
 */
export function expressionInstructions(expressions: readonly ExtraExpression[], tagIsNever: string): string {
  if (!expressions.length) return '';
  const listed = expressions.map((e) => `{${e.id}} ${e.label}`).join(', ');
  const [example, line] = exampleOf(expressions);
  return (
    'Your face can also make a few special expressions, for moments that call for more than a ' +
    `feeling: ${listed}. To make one, put its tag in curly braces just before the sentence it goes ` +
    'with: curly braces, never square brackets, which are only for the feeling tag your reply still ' +
    'begins with. It can come before any sentence, not only the first, and lasts for that sentence. Use ' +
    'one when the moment really calls for it, when something surprises, delights, worries or ' +
    'disgusts you, or when you think something over; at most two in a reply, and many replies need ' +
    `none. Use only these. Like the feeling tag, it is never ${tagIsNever}. ` +
    `Example: [curious] Wait, really? {${example}} ${line}`
  );
}

/** Words that suit an expression, by what it is called, for the example she is shown. */
const EXAMPLE_LINES: readonly [RegExp, string][] = [
  [/shock|panic|surpris|gasp/, 'You did what?!'],
  [/star|sparkl|love|heart/, 'Oh, I love that!'],
  [/think|thought|ponder/, 'Hmm, let me think about that.'],
  [/side|smug|sly/, 'Oh, sure you did.'],
  [/cringe|disgust|ew/, 'Ew, no thank you.'],
  [/glare|angry|mad/, 'Do not even try it.'],
  [/gloom|dread|sad|cry/, 'Oh no, not again.'],
];

/** An expression to show her as an example, and a sentence that suits it. */
function exampleOf(expressions: readonly ExtraExpression[]): [string, string] {
  for (const [pattern, line] of EXAMPLE_LINES) {
    const found = expressions.find((e) => pattern.test(`${e.id} ${e.label.toLowerCase()}`));
    if (found) return [found.id, line];
  }
  return [expressions[0]!.id, 'Tell me more.'];
}

/** Where the next "{" or "[" is, from `from`; -1 when there is none. */
function nextOpening(text: string, from: number): number {
  const brace = text.indexOf('{', from);
  const bracket = text.indexOf('[', from);
  if (brace === -1) return bracket;
  if (bracket === -1) return brace;
  return Math.min(brace, bracket);
}

/**
 * Takes expression tags out of a reply as it streams in, leaving a mark
 * (voice/marks.ts) where each known one stood, joined to the word after it.
 * The sentence splitter carries the marks along; `unmark` reads them off
 * each sentence.
 */
export class ExpressionTagFilter {
  private readonly known: readonly ExtraExpression[];
  private readonly byName: Map<string, number>;
  /** From a "{" that may still be a tag. */
  private held = '';
  /** The space after a tag goes with it. */
  private trimLeading = false;
  /** The last character handed on, so a mark is not stuck to the word before it. */
  private last = '';

  constructor(known: readonly ExtraExpression[]) {
    this.known = usableExpressions(known);
    this.byName = new Map();
    this.known.forEach((expression, index) => {
      this.byName.set(nameOf(expression.id), index);
      const label = nameOf(expression.label);
      if (label && !this.byName.has(label)) this.byName.set(label, index);
    });
  }

  feed(chunk: string): string {
    return this.run(withoutMarks(chunk), false);
  }

  /** Call once the stream ends: any text still held back. */
  flush(): string {
    return this.run('', true);
  }

  /**
   * One sentence as it came out of the splitter: its words without marks,
   * and the expression of its first mark that stands for one, else null.
   */
  unmark(sentence: string): { text: string; expression: ExtraExpression | null } {
    let expression: ExtraExpression | null = null;
    for (const char of sentence) {
      const index = markIndex(char);
      if (index >= 0 && index < this.known.length) {
        expression = this.known[index]!;
        break;
      }
    }
    return { text: tidy(withoutMarks(sentence)), expression };
  }

  private run(text: string, final: boolean): string {
    const input = this.held + text;
    this.held = '';
    let out = '';
    let at = 0;
    while (at < input.length) {
      const open = nextOpening(input, at);
      if (open === -1) {
        out += this.plain(input.slice(at));
        break;
      }
      out += this.plain(input.slice(at, open));
      const opener = input[open]!;
      const close = input.indexOf(opener === '{' ? '}' : ']', open + 1);
      if (close === -1) {
        if (!final && TAG_SO_FAR.test(input.slice(open + 1))) {
          this.held = input.slice(open); // Wait for the rest of what may be a tag.
          break;
        }
        out += this.plain(opener);
        at = open + 1;
        continue;
      }
      const inside = input.slice(open + 1, close);
      const name = TAG.test(inside) ? nameOf(inside) : '';
      const index = name ? this.byName.get(name) : undefined;
      if (opener === '[') {
        // Square brackets are her feeling's. Models now and then put an
        // expression there instead: one of hers is taken for what it is;
        // anything else is left for the feeling's filter, or is her words.
        if (index === undefined || isEmotion(name)) {
          out += this.plain('[');
          at = open + 1;
          continue;
        }
      } else if (!name) {
        out += this.plain('{'); // Her own braces, not a tag.
        at = open + 1;
        continue;
      }
      // An id she was not given is dropped, never shown.
      if (index !== undefined) out += this.mark(index);
      this.trimLeading = true;
      at = close + 1;
    }
    return out;
  }

  private plain(text: string): string {
    if (this.trimLeading) {
      text = text.trimStart();
      if (text) this.trimLeading = false;
    }
    if (text) this.last = text[text.length - 1]!;
    return text;
  }

  private mark(index: number): string {
    // "Wow!{x}Next" must still be two sentences: the mark starts a word.
    const space = this.last && !/\s/u.test(this.last) ? ' ' : '';
    this.last = ' ';
    return `${space}${markFor(index)}`;
  }
}
