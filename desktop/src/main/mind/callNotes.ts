/**
 * A call kept: word for word (the transcript, saved beside the notes when
 * notes are on), summarised as it goes (her memory of the whole call, and the
 * notes at the end), and remembered in her account once it's over.
 *
 * Nothing is capped away: the call is summarised in stretches of
 * SUMMARY_PART_CHARS, each folded into the notes so far, on the notes
 * provider (their own AI first, then the server).
 *
 * Each call has its own notes, its own work still to do, and its owner (the
 * account and character it started with). Writing a call's notes can take
 * minutes after it ends, and by then another call may be under way or someone
 * else signed in: nothing of one call is ever shared with the next, and her
 * memory of a call goes only to whoever it was a call of.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { type ContextSection, RANK } from '../../../shared/context.ts';
import type { MindLine } from '../../../shared/prompts.ts';
import type { Providers } from './providers';
import { type Labeller, type Moment, noLabel } from './timeline';

export type NotesState = 'none' | 'writing' | 'saved' | 'failed';

/**
 * Each stretch this long (five to ten minutes of talk) is folded into the
 * summary so far.
 */
export const SUMMARY_PART_CHARS = 6_000;
/** The summary so far, at most (the server takes 12,000). */
const SUMMARY_MAX_CHARS = 11_000;
/** Only past this (a day or more of non-stop talk) do the oldest lines of the transcript go. */
const TRANSCRIPT_MAX_CHARS = 2_000_000;
/** With notes on, the transcript file is brought up to date this often during the call. */
export const TRANSCRIPT_SAVE_MS = 60_000;
/** Too little was said for notes below this. */
const NOTES_MIN_CHARS = 600;
const NOTES_MIN_MS = 2 * 60_000;
/**
 * For her prompt, when there is room: the last of the call word for word
 * (the rest she has as the running summary). Pressed for room (the context
 * plan), the summary gives way first, then the older of the last words,
 * down to CONTEXT_FLOOR_CHARS.
 */
const CONTEXT_CHARS = 3000;
const CONTEXT_SUMMARY_CHARS = 6000;
const CONTEXT_FLOOR_CHARS = 1500;
/** Less of the summary than this is not worth its heading. */
const CONTEXT_SUMMARY_LEAST = 300;

export function notesFileName(startedAt: number): string {
  const d = new Date(startedAt);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())} call notes.md`;
}

export function transcriptFileName(startedAt: number): string {
  return notesFileName(startedAt).replace(/ call notes\.md$/, ' call transcript.md');
}

/** The whole call, word for word, as heard: one line each, with the time. */
export function transcriptOf(lines: readonly Moment[], startedAt: number, name: string, label: Labeller = noLabel): string {
  const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const body = lines.map((l) => `**${time(l.at)} ${l.who === 'you' ? name || 'You' : label(l) || 'Call'}:** ${l.text}`).join('\n\n');
  const told = lines.some((l) => l.who === 'them' && label(l));
  const key = told
    ? '"Voice 1", "Voice 2"... are voices told apart automatically, and names are guesses from voices you named; "Call" is a line too short to tell.'
    : '"Call" is everyone else on the call.';
  return `# Call transcript, ${new Date(startedAt).toLocaleString()}\n\n_Automatic transcript; words may be misheard. ${key}_\n\n${body}\n`;
}

function toNotesLines(lines: readonly Moment[], label: Labeller): MindLine[] {
  // The server takes up to 4,000 lines of up to 2,000 characters each.
  return lines.slice(-4000).map((l) => {
    const line: MindLine = { who: l.who, text: l.text.slice(0, 2000), ago: 0 };
    const speaker = l.who === 'them' ? label(l) : '';
    return speaker ? { ...line, speaker } : line;
  });
}

/** Whose call it is: the account signed in, and her character on stage, when it started. */
export interface CallOwner {
  /** False once that account has signed out: nothing more is made or kept for it. */
  present: () => boolean;
  /** Keeps a short memory of the call in that account, for that character, so she can bring it up later on any device. */
  remember: (brief: string, startedAt: number, endedAt: number) => Promise<void>;
}

export interface CallNotesDeps {
  providers: Pick<Providers, 'notes' | 'brief'>;
  name: () => string;
  character: () => string;
  label: Labeller;
  /** Whether files are saved: the notes and the transcript, in notesFolder. */
  notesWanted: () => boolean;
  notesFolder: () => string;
  /**
   * Asked once, as a call starts: whose it is. Her memory of the call goes
   * there and nowhere else, whoever is signed in by the time its notes are
   * written. Null (or left out): nobody to remember it for.
   */
  owner?: () => CallOwner | null;
  onState: (state: NotesState, path: string) => void;
  log?: (text: string) => void;
  now?: () => number;
}

/** One call: what was said, her notes on it so far, the work still to do on it, and whose it is. */
interface Call {
  /** Counted up from one call to the next. */
  readonly seq: number;
  readonly startedAt: number;
  readonly owner: CallOwner | null;
  lines: Moment[];
  linesChars: number;
  partLines: Moment[];
  partChars: number;
  totalChars: number;
  earlierNotes: string;
  /** This call's summarising and saving, one step after another. Never rejects. */
  chain: Promise<void>;
  lastSavedAt: number;
}

function newCall(seq: number, startedAt: number, owner: CallOwner | null): Call {
  return {
    seq,
    startedAt,
    owner,
    lines: [],
    linesChars: 0,
    partLines: [],
    partChars: 0,
    totalChars: 0,
    earlierNotes: '',
    chain: Promise.resolve(),
    lastSavedAt: startedAt,
  };
}

export class CallNotes {
  /** The call being followed, or the last one that was. */
  private call: Call = newCall(0, 0, null);
  /** Calls that have ended with notes still being written. */
  private readonly finishing = new Set<Call>();
  /** The newest call to have said how its notes went: an older one, done later, does not replace that. */
  private reported = 0;
  private state: NotesState = 'none';
  private path = '';

  constructor(private readonly deps: CallNotesDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  get count(): number {
    return this.call.lines.length;
  }

  heard(who: 'you' | 'them'): boolean {
    return this.call.lines.some((l) => l.who === who);
  }

  /** A new call: nothing of the one before it, whose notes may still be on their way. */
  begin(): void {
    this.call = newCall(this.call.seq + 1, this.now(), this.deps.owner?.() ?? null);
    this.show('none', '');
  }

  add(moment: Moment): void {
    const call = this.call;
    call.lines.push(moment);
    call.linesChars += moment.text.length;
    while (call.linesChars > TRANSCRIPT_MAX_CHARS && call.lines.length > 1) call.linesChars -= call.lines.shift()!.text.length;
    call.partLines.push(moment);
    call.partChars += moment.text.length;
    call.totalChars += moment.text.length;
    // Summarised as it goes, notes or not: it is her memory of the call.
    if (call.partChars >= SUMMARY_PART_CHARS) this.notePart(call);
  }

  /** Now and then during the call: the transcript on disk, so a crash loses at most a minute. */
  tick(): void {
    const call = this.call;
    if (this.now() - call.lastSavedAt >= TRANSCRIPT_SAVE_MS && this.longEnough(call)) this.saveTranscript(call);
  }

  private longEnough(call: Call): boolean {
    return this.now() - call.startedAt >= NOTES_MIN_MS && call.totalChars >= NOTES_MIN_CHARS;
  }

  /**
   * The call for her prompt: the summary so far, and the last of it word for
   * word, so both "what did he just say?" and "what did we decide earlier?"
   * work. Null with nothing said yet.
   */
  section(): ContextSection | null {
    const call = this.call;
    if (!call.lines.length) return null;
    const text = this.told(call, CONTEXT_SUMMARY_CHARS, CONTEXT_CHARS);
    return {
      name: 'call',
      rank: RANK.following,
      text,
      floor: Math.min(text.length, CONTEXT_FLOOR_CHARS),
      shorten: (chars) => {
        // Less of the summary first, then none of it, then fewer of the last words.
        const summary = Math.min(call.earlierNotes.trim().length, CONTEXT_SUMMARY_CHARS) - (text.length - chars);
        if (summary >= CONTEXT_SUMMARY_LEAST) return this.told(call, summary, CONTEXT_CHARS);
        const words = this.told(call, 0, CONTEXT_CHARS);
        return words.length <= chars ? words : this.told(call, 0, Math.max(0, chars - this.told(call, 0, 0).length));
      },
    };
  }

  /** The call as she is told it, with this much of the summary and of the last words. */
  private told(call: Call, summaryChars: number, lastChars: number): string {
    const summary = call.earlierNotes.trim().slice(0, Math.max(0, summaryChars));
    let text = '';
    for (let i = call.lines.length - 1; i >= 0; i -= 1) {
      const line = call.lines[i]!;
      const next = `${line.who === 'you' ? 'Them (the user)' : this.deps.label(line) || 'Others on the call'}: ${line.text}\n${text}`;
      if (next.length > lastChars) break;
      text = next;
    }
    const minutes = Math.max(1, Math.round((this.now() - call.startedAt) / 60_000));
    return `[Listening in] You are quietly listening in on a voice call on their computer, at their request (${minutes} min so far). The others on the call cannot hear you.${summary ? `\nYour running notes on the call so far:\n${summary}\n` : ''}\nWhat was said most recently (automatic transcript, may have misheard words; "Them (the user)" is the person you talk with; other people are named or numbered by their voice, automatically, so a name can be wrong):\n${text.trim()}`;
  }

  /**
   * The call is over. A call long enough to note leaves its transcript and
   * notes (with notes on) and a memory of it in its owner's account. Resolves
   * once all that is done or has failed.
   */
  end(): Promise<void> {
    const call = this.call;
    if (this.longEnough(call)) this.finish(call);
    else {
      // Too short to keep: the summary goes with the call.
      call.partLines = [];
      call.partChars = 0;
      call.chain = call.chain.then(() => {
        call.earlierNotes = '';
      });
    }
    call.lines = [];
    call.linesChars = 0;
    const done = call.chain;
    this.finishing.add(call);
    void done.then(() => this.finishing.delete(call));
    return done;
  }

  /** Waits on any notes still being written, of this call and of the ones before it. */
  settled(): Promise<void> {
    return Promise.all([this.call, ...this.finishing].map((call) => call.chain)).then(() => undefined);
  }

  private saveTranscript(call: Call): void {
    if (!this.deps.notesWanted() || !call.lines.length) return;
    try {
      const folder = this.deps.notesFolder();
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, transcriptFileName(call.startedAt)), transcriptOf(call.lines, call.startedAt, this.deps.name(), this.deps.label));
      call.lastSavedAt = this.now();
    } catch {
      // Tried again in a minute, and at the end.
    }
  }

  /** Notes for the stretch so far, folded into the call's earlier notes; the stretch is then let go. */
  private notePart(call: Call): void {
    // Labelled and named now: the voices are let go when the next call starts,
    // and by the time this runs someone else may be signed in.
    const part = toNotesLines(call.partLines, this.deps.label);
    const name = this.deps.name();
    call.partLines = [];
    call.partChars = 0;
    call.chain = call.chain.then(async () => {
      if (!part.length) return;
      try {
        call.earlierNotes = (
          await this.deps.providers.notes(
            {
              lines: part,
              ...(name ? { name } : {}),
              ...(call.earlierNotes ? { earlier: call.earlierNotes.slice(0, SUMMARY_MAX_CHARS) } : {}),
            },
            this.accountOf(call),
          )
        ).slice(0, SUMMARY_MAX_CHARS);
      } catch (failure) {
        // This stretch goes unnoted; the rest still will be.
        this.deps.log?.(`call notes: a stretch went unnoted (${failure instanceof Error ? failure.message : String(failure)})`);
      }
    });
  }

  /**
   * Whether the server may be asked about a call, as of when it is asked: only
   * while the account it was a call of is still the one signed in. Their own
   * tools are tried first and can take minutes; someone else may have signed
   * in by the time they fail, and a call is never sent as them.
   */
  private accountOf(call: Call): () => boolean {
    return () => this.deps.owner === undefined || (call.owner?.present() ?? false);
  }

  /** The transcript now, then (once the last stretch is summarised) the notes and her memory of it. */
  private finish(call: Call): void {
    const endedAt = this.now();
    const name = this.deps.name();
    const character = this.deps.character();
    const files = this.deps.notesWanted();
    this.saveTranscript(call);
    if (call.partLines.length) this.notePart(call);
    if (files) this.report(call, 'writing', '');
    call.chain = call.chain.then(async () => {
      const notes = call.earlierNotes;
      call.earlierNotes = '';
      if (files) this.writeNotes(call, notes, endedAt, name, character);
      // Her memory of it is for whoever it was a call of, while they are still signed in.
      const owner = call.owner;
      if (!notes || !owner?.present()) return;
      try {
        const brief = await this.deps.providers.brief({ notes, ...(name ? { name } : {}) }, this.accountOf(call));
        if (owner.present()) await owner.remember(brief, call.startedAt, endedAt);
      } catch {
        // The notes and transcript (if any) are still on disk; she just won't recall this one.
      }
    });
  }

  private writeNotes(call: Call, notes: string, endedAt: number, name: string, character: string): void {
    if (!notes) {
      this.report(call, 'failed', '');
      return;
    }
    try {
      const folder = this.deps.notesFolder();
      mkdirSync(folder, { recursive: true });
      const file = path.join(folder, notesFileName(call.startedAt));
      const minutes = Math.max(1, Math.round((endedAt - call.startedAt) / 60_000));
      const heading = `# Call notes, ${new Date(call.startedAt).toLocaleString()} (${minutes} min)\n\n_Written by ${character || 'HeySimp'} from an automatic transcript${name ? ` for ${name}` : ''}; names and words may be misheard._\n\n`;
      writeFileSync(file, heading + notes.trim() + '\n');
      this.report(call, 'saved', file);
    } catch {
      this.report(call, 'failed', '');
    }
  }

  /** How a call's notes went, for the view: unless a newer call has already said how its own went. */
  private report(call: Call, state: NotesState, file: string): void {
    if (call.seq < this.reported) {
      this.deps.log?.(`call notes: an earlier call's notes ${state === 'saved' ? 'were saved' : state === 'failed' ? 'could not be written' : 'are being written'}`);
      return;
    }
    this.reported = call.seq;
    this.show(state, file);
  }

  private show(state: NotesState, file: string): void {
    this.state = state;
    this.path = file;
    this.deps.onState(this.state, this.path);
  }
}
