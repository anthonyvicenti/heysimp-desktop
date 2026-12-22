/**
 * How a reply is judged. Every check is a plain rule with one right answer, so
 * two runs of the same text always score the same and no second model has to
 * be trusted as a judge. Tone and charm are not scored: the report prints the
 * replies so a person can read those.
 */
export interface Check {
  name: string;
  pass: boolean;
}

const ALL_EMOTIONS = 'neutral|happy|excited|relaxed|curious|playful|shy|surprised|concerned|sad|angry';

/** The rules the app's own prompt gives every spoken reply (buildSystemPrompt in localCompanion.ts). */
export function styleChecks(reply: string, maxSentences = 3): Check[] {
  return [
    { name: 'short enough to speak', pass: countSentences(reply) <= maxSentences },
    // Read aloud, both `*own*` and `*smiles*` come out as noise.
    { name: 'no markdown or stage directions', pass: !/\*[^*\n]+\*|__|`|^\s*(?:[-*•]|#{1,6}|\d+[.)])[ \t]+\S|\((?:smiles?|laughs?|sighs?|giggles?|winks?|nods?)[^)]*\)/im.test(reply) },
    { name: 'no leaked emotion tag', pass: !new RegExp(`\\[(?:${ALL_EMOTIONS})\\]`, 'i').test(reply) },
    { name: 'finished its sentence', pass: /[.!?…~♪)"'”’\p{Extended_Pictographic}\uFE0F]\s*$/u.test(reply) },
  ];
}

/** Sentences as a listener hears them (a pause like "so... it is" does not end one); lines of a list count one each. */
export function countSentences(reply: string): number {
  return reply.split(/\n+|(?<=[.!?…]["”’)]?)\s+(?=[\p{Lu}\d"“¿¡])/u)
    .filter((part) => /[\p{L}\p{N}]/u.test(part)).length;
}

/** Whisper writes some numbers as digits; only those the voice lines use matter here. */
const NUMBERS: Readonly<Record<string, string>> = { 1: 'one', 2: 'two', 3: 'three', 10: 'ten', 20: 'twenty', 30: 'thirty' };

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/\bi['’]m\b/g, 'i am')
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((word) => NUMBERS[word] ?? word);
}

/** Share of the words that came back wrong, missing or extra (0 is perfect). */
export function wordErrorRate(expected: string, heard: string): number {
  const want = words(expected);
  const got = words(heard);
  if (!want.length) return got.length ? 1 : 0;
  let row = got.map((_, i) => i + 1);
  row.unshift(0);
  want.forEach((word, i) => {
    const next = [i + 1];
    got.forEach((other, j) => {
      next.push(Math.min((row[j] ?? 0) + (word === other ? 0 : 1), (row[j + 1] ?? 0) + 1, (next[j] ?? 0) + 1));
    });
    row = next;
  });
  return (row.at(-1) ?? 0) / want.length;
}

export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const high = sorted[middle] ?? 0;
  return sorted.length % 2 ? high : ((sorted[middle - 1] ?? 0) + high) / 2;
}

export interface Metric {
  label: string;
  value: number | null;
  /** `s`: seconds. `%`: 0 to 1. */
  unit: 's' | '%' | 'tok/s' | 'GB' | 'x';
  better: 'lower' | 'higher';
}

/** Metrics that moved the wrong way by more than run-to-run noise. */
export function regressions(before: readonly Metric[], now: readonly Metric[]): string[] {
  return now.flatMap((metric) => {
    const old = before.find((m) => m.label === metric.label);
    if (!old || old.value === null || metric.value === null) return [];
    const worse = metric.better === 'lower' ? metric.value - old.value : old.value - metric.value;
    // Unchanged models have scored 14 points and 30% of the time apart between runs.
    const limit = metric.unit === '%' ? 0.15 : Math.max(Math.abs(old.value) * 0.4, metric.unit === 's' ? 0.15 : 0);
    return worse > limit ? [`${metric.label}: ${formatMetric(old)} to ${formatMetric(metric)}`] : [];
  });
}

export function formatMetric({ value, unit }: Pick<Metric, 'value' | 'unit'>): string {
  if (value === null) return 'n/a';
  if (unit === '%') return `${Math.round(value * 100)}%`;
  if (unit === 'tok/s') return `${Math.round(value)} tok/s`;
  if (unit === 's') return `${value.toFixed(2)} s`;
  return `${value.toFixed(1)}${unit === 'x' ? 'x' : ` ${unit}`}`;
}
