/**
 * Telling the voices on a call apart, on this computer.
 *
 * Each finished line from the call's sound (listen-in) is turned into a voice
 * print: NVIDIA's TitaNet-S speaker model (Apache 2.0, via sherpa-onnx),
 * 40 MB, downloaded once from heysimp.ai and checked. Lines whose prints are
 * close enough are one voice ("Voice 1", "Voice 2"...); a voice they name is
 * kept as a saved print, so on the next call that person is recognised.
 *
 * Tested 9 Dec 2026 against three other small models on LibriSpeech (14
 * speakers, clean and through Opus at 32 kb/s, as Discord sends it): 97%
 * right on one second of speech, 99% from 1.5 s, and in simulated calls of
 * four people, every person one voice and no line given to the wrong one at
 * 0.5-0.6. Real calls (noise, laughs, people talking over each other) do
 * worse; a name is a guess, and the transcript says so.
 *
 * Voice prints are biometric data. Saved ones stay on this computer, sealed
 * with the system keychain (VoiceStore); with no keychain they are not saved
 * at all. Nothing here is ever sent anywhere.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Sealer } from './account';
import { MIN_SPEECH_SECONDS, speechOnly } from './audioMath';
import { downloadChecked, type Hearing, type ModelPart } from './hearing';

export { MIN_SPEECH_SECONDS, speechOnly };

export const SPEAKER_MODEL_NAME = 'titanet-small';
const SPEAKER_BASE = process.env.HEYSIMP_SPEAKER_URL || 'https://heysimp.ai/get/model/titanet-small';
const SPEAKER_PARTS: ModelPart[] = [
  { name: 'speaker.onnx', bytes: 40_257_283, sha256: 'ad4a1802485d8b34c722d2a9d04249662f2ece5d28a7a039063ca22f515a789e' },
];

/** Two lines this close (cosine of their prints) are the same voice on a call. */
export const SAME_VOICE = 0.5;
/** A line or a voice this close to a saved print is that person (stricter: a wrong name is worse than none). */
export const KNOWN_VOICE = 0.55;
/** Voices on one call, at most; past this a line goes to the closest one. */
export const MAX_CALL_VOICES = 12;
/** Saved people, at most; past this the one heard least goes. */
export const MAX_SAVED_VOICES = 50;
/**
 * After each line, this many of the latest lines are checked again against the
 * voices as they now are, and moved when another fits clearly better: a voice
 * is shaky on its first lines, and a line placed then can be put right.
 */
const RECHECK_LINES = 300;
/** Moved only when the other voice is closer by this much. */
const RECHECK_MARGIN = 0.05;
/** A voice is checked against saved people once it has this many lines (a steadier print). */
const ADOPT_AFTER_LINES = 3;
/** How much one call can move a saved print, in lines' worth, against all it was saved from. */
const LEARN_LINES_PER_CALL = 10;
export const MAX_NAME_CHARS = 40;

export interface SavedVoice {
  id: string;
  name: string;
  /** Unit length. */
  print: number[];
  /** Lines it was made from, over all calls. */
  lines: number;
}

export interface VoiceView {
  id: number;
  label: string;
  named: boolean;
  lines: number;
  /** The last thing this voice said, shortened. */
  last: string;
}

interface CallVoice {
  id: number;
  name: string;
  savedId: string | null;
  /** This call made the saved print (renaming it renames that, not a mix-up). */
  savedHere: boolean;
  sum: Float32Array;
  count: number;
  last: string;
}

function unit(v: ArrayLike<number>): Float32Array {
  let s = 0;
  for (let i = 0; i < v.length; i += 1) s += v[i]! * v[i]!;
  const n = Math.sqrt(s) || 1;
  return Float32Array.from(v, (x) => x / n);
}

function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) return -1;
  let s = 0;
  for (let i = 0; i < a.length; i += 1) s += a[i]! * b[i]!;
  return s;
}

/** The voices of the call going on, and the people named on earlier ones. */
export class VoiceBook {
  private call: CallVoice[] = [];
  private nextId = 1;
  /** Each placed line of this call: its print and the voice it is now given to. */
  private lines: { print: Float32Array; voice: number; text: string }[] = [];

  constructor(
    private saved: SavedVoice[],
    /** Called when saved people change; keeps them (or not, with no keychain). */
    private readonly keep: (saved: readonly SavedVoice[]) => void = () => undefined,
    private readonly sameVoice = SAME_VOICE,
  ) {
    this.saved = saved.filter((v) => v.print.length > 0 && v.name.trim() !== '');
  }

  get savedCount(): number {
    return this.saved.length;
  }

  startCall(): void {
    this.call = [];
    this.nextId = 1;
    this.lines = [];
  }

  /**
   * A line of the call: a line number for `lineLabel` (who said it can still
   * be put right as more is heard), or null when there was too little of it.
   */
  placeLine(print: ArrayLike<number> | null, text: string): number | null {
    const voice = this.place(print, text);
    if (voice === null) return null;
    this.lines.push({ print: unit(print!), voice, text });
    this.recheck();
    return this.lines.length - 1;
  }

  /** Who said line `n` of this call, as it now looks: a name, "Voice 2", or ''. */
  lineLabel(n: number): string {
    const line = this.lines[n];
    return line ? this.label(line.voice) : '';
  }

  /** Lines placed early move to the voice that now fits them clearly better; the voices follow. */
  private recheck(): void {
    if (this.call.length < 2) return;
    const from = Math.max(0, this.lines.length - RECHECK_LINES);
    let moved = false;
    for (let pass = 0; pass < 2; pass += 1) {
      const centres = new Map(this.call.map((v) => [v.id, unit(v.sum)]));
      for (let i = from; i < this.lines.length; i += 1) {
        const line = this.lines[i]!;
        const own = this.call.find((v) => v.id === line.voice);
        if (!own || own.count <= 1) continue;
        const here = dot(centres.get(line.voice)!, line.print);
        let best = line.voice;
        let bestScore = here + RECHECK_MARGIN;
        for (const [id, centre] of centres) {
          if (id === line.voice) continue;
          const score = dot(centre, line.print);
          if (score > bestScore) {
            best = id;
            bestScore = score;
          }
        }
        if (best === line.voice) continue;
        const to = this.call.find((v) => v.id === best)!;
        for (let k = 0; k < line.print.length; k += 1) {
          own.sum[k]! -= line.print[k]!;
          to.sum[k]! += line.print[k]!;
        }
        own.count -= 1;
        to.count += 1;
        line.voice = best;
        moved = true;
      }
      if (!moved) break;
    }
    if (moved) {
      for (const voice of this.call) {
        const last = [...this.lines].reverse().find((l) => l.voice === voice.id);
        voice.last = last ? shorten(last.text) : voice.last;
      }
    }
  }

  /** Whose voice a line is: an id for `label`, or null when there was too little of it. */
  place(print: ArrayLike<number> | null, text: string): number | null {
    if (!print || print.length === 0) return null;
    const e = unit(print);
    let best: CallVoice | null = null;
    let bestScore = -1;
    for (const voice of this.call) {
      const score = dot(unit(voice.sum), e);
      if (score > bestScore) {
        best = voice;
        bestScore = score;
      }
    }
    if (best && (bestScore >= this.sameVoice || this.call.length >= MAX_CALL_VOICES)) {
      this.add(best, e, text);
      this.adopt(best);
      return best.id;
    }
    const known = this.closestSaved(e);
    const voice: CallVoice = {
      id: this.nextId,
      name: known?.name ?? '',
      savedId: known?.id ?? null,
      savedHere: false,
      sum: Float32Array.from(e),
      count: 1,
      last: '',
    };
    this.nextId += 1;
    voice.last = shorten(text);
    this.call.push(voice);
    return voice.id;
  }

  /** What to call a voice: its name, or "Voice 2". */
  label(id: number): string {
    const voice = this.call.find((v) => v.id === id);
    if (!voice) return '';
    return voice.name || `Voice ${voice.id}`;
  }

  views(): VoiceView[] {
    return this.call.filter((v) => v.count > 0).map((v) => ({ id: v.id, label: this.label(v.id), named: v.name !== '', lines: v.count, last: v.last }));
  }

  /**
   * Name a voice on this call. Kept as a saved print (or added to the one of
   * that name) for next time. False if there is no such voice or no name.
   */
  name(id: number, rawName: string): boolean {
    const voice = this.call.find((v) => v.id === id);
    const name = rawName.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_CHARS);
    if (!voice || !name) return false;
    const current = voice.savedId ? this.saved.find((s) => s.id === voice.savedId) : undefined;
    const same = this.saved.find((s) => s.name.toLowerCase() === name.toLowerCase());
    if (current && voice.savedHere && !same) {
      // A slip of the fingers: the print this call made gets the new name.
      current.name = name;
    } else if (same) {
      if (same.id !== voice.savedId) this.merge(same, voice);
      voice.savedId = same.id;
      voice.savedHere = false;
    } else {
      const made: SavedVoice = { id: randomUUID(), name, print: Array.from(unit(voice.sum)), lines: voice.count };
      this.saved.push(made);
      voice.savedId = made.id;
      voice.savedHere = true;
      if (this.saved.length > MAX_SAVED_VOICES) {
        const least = [...this.saved].filter((s) => s.id !== made.id).sort((a, b) => a.lines - b.lines)[0];
        if (least) this.saved = this.saved.filter((s) => s.id !== least.id);
      }
    }
    voice.name = name;
    // Every voice of this call linked to that person (a voice split in two) shows the name.
    for (const other of this.call) if (other.savedId === voice.savedId) other.name = name;
    this.keep(this.saved);
    return true;
  }

  /** The call is over: each named voice's print learns from it. */
  endCall(): void {
    let changed = false;
    for (const voice of this.call) {
      if (!voice.savedId || voice.savedHere) continue;
      const saved = this.saved.find((s) => s.id === voice.savedId);
      if (!saved) continue;
      this.merge(saved, voice);
      changed = true;
    }
    if (changed) this.keep(this.saved);
  }

  forgetAll(): void {
    this.saved = [];
    for (const voice of this.call) {
      voice.savedId = null;
      voice.savedHere = false;
    }
    this.keep(this.saved);
  }

  private add(voice: CallVoice, e: Float32Array, text: string): void {
    for (let i = 0; i < e.length; i += 1) voice.sum[i]! += e[i]!;
    voice.count += 1;
    voice.last = shorten(text);
  }

  /** A voice without a name, steady enough now, that sounds like someone saved. */
  private adopt(voice: CallVoice): void {
    if (voice.savedId || voice.count < ADOPT_AFTER_LINES) return;
    const known = this.closestSaved(unit(voice.sum));
    if (!known) return;
    voice.savedId = known.id;
    voice.name = known.name;
  }

  /** The saved person closest to a print, not already a voice on this call, if close enough. */
  private closestSaved(e: Float32Array): SavedVoice | null {
    const present = new Set(this.call.map((v) => v.savedId).filter(Boolean));
    let best: SavedVoice | null = null;
    let bestScore = -1;
    for (const saved of this.saved) {
      if (present.has(saved.id)) continue;
      const score = dot(saved.print, e);
      if (score > bestScore) {
        best = saved;
        bestScore = score;
      }
    }
    return best && bestScore >= KNOWN_VOICE ? best : null;
  }

  private merge(saved: SavedVoice, voice: CallVoice): void {
    const weight = Math.min(voice.count, LEARN_LINES_PER_CALL);
    const mine = unit(voice.sum);
    const mixed = saved.print.map((x, i) => x * saved.lines + (mine[i] ?? 0) * weight);
    saved.print = Array.from(unit(mixed));
    saved.lines += voice.count;
  }
}

function shorten(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > 70 ? `${line.slice(0, 67)}…` : line;
}

// --- saved people on disk, sealed ------------------------------------------------------------------

export type VoiceSealer = Sealer;

/** Saved voice prints in one file, sealed with the system keychain; none at all without one. */
export class VoiceStore {
  constructor(
    private readonly file: string,
    private readonly sealer: VoiceSealer,
  ) {}

  get canSave(): boolean {
    return this.sealer.available();
  }

  load(): SavedVoice[] {
    if (!this.canSave || !existsSync(this.file)) return [];
    try {
      const parsed = JSON.parse(this.sealer.open(readFileSync(this.file))) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.flatMap((item) => {
        const v = (item ?? {}) as Record<string, unknown>;
        if (typeof v.id !== 'string' || typeof v.name !== 'string' || !Array.isArray(v.print) || typeof v.lines !== 'number') return [];
        if (!v.print.every((x) => typeof x === 'number' && Number.isFinite(x))) return [];
        return [{ id: v.id, name: v.name.slice(0, MAX_NAME_CHARS), print: v.print as number[], lines: v.lines }];
      });
    } catch {
      return [];
    }
  }

  save(saved: readonly SavedVoice[]): void {
    if (!this.canSave) return;
    if (!saved.length) {
      rmSync(this.file, { force: true });
      return;
    }
    mkdirSync(path.dirname(this.file), { recursive: true });
    const partial = `${this.file}.partial`;
    writeFileSync(partial, this.sealer.seal(JSON.stringify(saved)), { mode: 0o600 });
    renameSync(partial, this.file);
  }
}

// --- the model ---------------------------------------------------------------------------------------

/**
 * The speaker model: a line's sound in, its voice print out. It runs in the
 * recogniser's thread (hearingWorker.ts), which works out each finished
 * line's print as the line ends, so nothing is computed in this process.
 */
export class SpeakerModel {
  private preparing: Promise<void> | null = null;

  constructor(
    private readonly folder: string,
    private readonly hearing: Hearing,
  ) {}

  get ready(): boolean {
    return this.hearing.tellsVoices;
  }

  prepare(progress?: (fraction: number) => void): Promise<void> {
    if (this.ready) return Promise.resolve();
    this.preparing ??= this.load(progress).finally(() => {
      this.preparing = null;
    });
    return this.preparing;
  }

  /**
   * The print of a line a channel that keeps its audio just finished (the
   * sound its listener was given), or null with too little speech in it.
   */
  print(audio: Float32Array): Float32Array | null {
    return this.hearing.printOf(audio);
  }

  private async load(progress?: (fraction: number) => void): Promise<void> {
    const dir = path.join(this.folder, SPEAKER_MODEL_NAME);
    const file = path.join(dir, 'speaker.onnx');
    if (!existsSync(file)) {
      await downloadChecked(SPEAKER_BASE, SPEAKER_PARTS, this.folder, SPEAKER_MODEL_NAME, 'voice recognition', progress);
    }
    await this.hearing.loadVoices(file);
  }
}
