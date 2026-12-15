/**
 * The call sense: switched on, she follows a call on this computer (friends on
 * Discord, a meeting). The words are heard here (hearing.ts): "them" from the
 * computer's sound, "you" from the microphone; voices on the call are told
 * apart (voices.ts). Each finished line becomes a moment for the mind; the
 * call itself is kept by callNotes.ts.
 *
 * She does not speak into the call: whatever she says (attention.ts decides)
 * comes through this computer's speakers or headphones like always.
 */
import type { ContextSection } from '../../../shared/context.ts';
import type { Channel } from '../hearing';
import type { CallNotes, NotesState } from './callNotes';
import type { Moment } from './timeline';

export interface ListenView {
  on: boolean;
  /** Something being said on the call right now (not final). */
  hearing: string;
  lines: number;
  /** Anything heard from the call itself (not the microphone) since listening started. */
  heardCall: boolean;
  /** Anything heard from the microphone. */
  heardYou: boolean;
  notes: NotesState;
  notesPath: string;
}

export interface CallSenseDeps {
  them: Channel;
  you: Channel;
  notes: CallNotes;
  /** She is speaking (her voice is playing): the call's sound then has her in it. */
  herVoice: () => boolean;
  /** Telling the call's voices apart (voices.ts): absent, everyone else is just "the call". */
  voices?: {
    startCall(): void;
    /** A finished line's sound: a key for `label`, or null when there was too little to tell. */
    place(audio: Float32Array, text: string): number | null;
    label(line: number): string;
    endCall(): void;
  };
  /** A finished line. */
  onMoment: (moment: Moment) => void;
  /** They are saying something into the microphone (not finished). */
  onYouSpeaking: () => void;
  /** Someone on the call finished saying something. */
  othersSpoke?: () => void;
  onView: (view: ListenView) => void;
  now?: () => number;
}

const NOTES_TICK_MS = 15_000;

export class CallSense {
  private on = false;
  private hearingNow = '';
  private notesState: NotesState = 'none';
  private notesPath = '';
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: CallSenseDeps) {}

  get active(): boolean {
    return this.on;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Notes' progress, for the view (callNotes.ts reports it here). */
  notesChanged(state: NotesState, file: string): void {
    this.notesState = state;
    this.notesPath = file;
    this.push();
  }

  start(): void {
    if (this.on) return;
    this.on = true;
    this.hearingNow = '';
    this.deps.notes.begin();
    this.deps.voices?.startCall();
    this.deps.them.setListener((text, isFinal, audio) => this.heard('them', text, isFinal, audio));
    this.deps.you.setListener((text, isFinal) => this.heard('you', text, isFinal));
    this.timer = setInterval(() => this.deps.notes.tick(), NOTES_TICK_MS);
    this.push();
  }

  /** Stops following the call; resolves once it's saved and remembered (or that failed). */
  stop(): Promise<void> {
    if (!this.on) return this.deps.notes.settled();
    this.on = false;
    this.deps.them.setListener(null);
    this.deps.you.setListener(null);
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.hearingNow = '';
    const saved = this.deps.notes.end();
    // Named people's voice prints learn from this call.
    this.deps.voices?.endCall();
    this.push();
    return saved;
  }

  /** The call's sound. Dropped while she speaks (her own voice is in it). */
  hearThem(samples: Float32Array): void {
    if (!this.on || this.deps.herVoice()) return;
    this.deps.them.hear(samples);
  }

  hearYou(samples: Float32Array): void {
    if (!this.on || this.deps.herVoice()) return;
    this.deps.you.hear(samples);
  }

  /** The call she is listening in on, for her prompt: null with none, or nothing said yet. */
  section(): ContextSection | null {
    return this.on ? this.deps.notes.section() : null;
  }

  /** Who said a moment from the call: the voice's name or number, or '' when not told apart. */
  readonly label = (moment: Moment): string => (moment.voice === undefined ? '' : (this.deps.voices?.label(moment.voice) ?? ''));

  private heard(who: 'you' | 'them', text: string, isFinal: boolean, audio?: Float32Array): void {
    if (!this.on) return;
    if (who === 'you') this.deps.onYouSpeaking();
    if (!isFinal) {
      if (who === 'them') {
        this.hearingNow = text;
        this.push();
      }
      return;
    }
    const moment: Moment = { who, text, at: this.now() };
    if (who === 'them' && audio && this.deps.voices) {
      const voice = this.deps.voices.place(audio, text);
      if (voice !== null) moment.voice = voice;
    }
    this.deps.notes.add(moment);
    if (who === 'them') {
      this.hearingNow = '';
      this.deps.othersSpoke?.();
    }
    this.deps.onMoment(moment);
    this.push();
  }

  private push(): void {
    this.deps.onView({
      on: this.on,
      hearing: this.hearingNow,
      lines: this.deps.notes.count,
      heardCall: this.deps.notes.heard('them') || this.hearingNow !== '',
      heardYou: this.deps.notes.heard('you'),
      notes: this.notesState,
      notesPath: this.notesPath,
    });
  }
}
