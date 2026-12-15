/**
 * Sentences as numbers, so a memory can be found by what it means. Port of
 * v3/app/memory/embeddings.py: the embedding itself is the Worker's
 * (`/v1/embed`, text-embedding-3-small at 512 numbers).
 *
 * "How is the puppy?" shares no word with "Their dog is a labrador called
 * Max", but their embeddings are close.
 */
import { EMBEDDING_DIMENSIONS, MAX_EMBED_TEXTS } from '../limits.ts';

/** One embedding per text, in order. Throws when none could be had. */
export type Embed = (texts: string[], signal?: AbortSignal) => Promise<number[][]>;

/**
 * An embedding of each text, in order, from one request: all of them, or (if
 * the Worker is slow or fails) none. A blank text gets null. Used while
 * someone waits for a reply: being a little less well informed is better
 * than being late.
 */
export async function embedAllWithin(
  embed: Embed | null,
  texts: string[],
  ms: number,
): Promise<(number[] | null)[]> {
  const out: (number[] | null)[] = texts.map(() => null);
  const wanted = texts.map((text, place) => ({ text, place })).filter(({ text }) => text.trim());
  if (!embed || !wanted.length || ms <= 0 || wanted.length > MAX_EMBED_TEXTS) return out;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, ms);
  });
  try {
    const vectors = await Promise.race([
      embed(
        wanted.map(({ text }) => text),
        controller.signal,
      ).catch(() => null),
      late,
    ]);
    if (!vectors || vectors.length !== wanted.length) return out;
    if (vectors.some((v) => v.length !== EMBEDDING_DIMENSIONS)) return out;
    wanted.forEach(({ place }, index) => {
      out[place] = vectors[index]!;
    });
    return out;
  } finally {
    clearTimeout(timer);
  }
}
