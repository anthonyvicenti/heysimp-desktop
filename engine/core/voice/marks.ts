/**
 * Where an expression tag stood in her reply (voice/expressions.ts), held in
 * the text as one private-use character until the sentence it goes with has
 * been cut. Nothing she writes is ever one of these: any that come from the
 * model are taken out first. They never reach what is shown, said or stored.
 */

/** The first mark; the expression with index `i` is MARK_BASE + i. */
export const MARK_BASE = 0xe000;
/** At most this many marks exist, so at most this many expressions are told. */
export const MARK_COUNT = 64;

const ANY_MARK = /[-]/gu;
const NOT_A_MARK = /[^-]/gu;
// Space and marks at the start of some text: what a tag is looked for behind.
const LEAD = /^[\s-]*/u;

export function markFor(index: number): string {
  return String.fromCharCode(MARK_BASE + index);
}

/** The expression index a mark stands for, or -1 when `char` is not one. */
export function markIndex(char: string): number {
  const code = char.charCodeAt(0) - MARK_BASE;
  return char.length === 1 && code >= 0 && code < MARK_COUNT ? code : -1;
}

/** `text` without any marks. */
export function withoutMarks(text: string): string {
  return text.replace(ANY_MARK, '');
}

/** Only the marks in `text`, in order. */
export function marksOf(text: string): string {
  return text.replace(NOT_A_MARK, '');
}

/** How many characters of space and marks `text` starts with. */
export function leadLength(text: string): number {
  return LEAD.exec(text)?.[0].length ?? 0;
}
