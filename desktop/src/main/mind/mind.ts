/**
 * Her mind on this computer (core_plan.md): senses add moments to one
 * timeline; one attention loop decides whether she says something; everything
 * she says unasked goes through one voice-out queue; every model call names a
 * task and the providers decide where it runs (their own AI first).
 *
 * A new sense (another kind of thing she can follow) adds moments and a line
 * for her prompt; it needs no judge, pacing or prompt of its own.
 */
import type { ContextSection } from '../../../shared/context.ts';
import type { Mood } from '../../../shared/prompts.ts';
import { type Kind, VoiceOut } from '../../../shared/voiceOut.ts';
import { Attention } from './attention';
import { CallNotes, type CallNotesDeps, type CallOwner } from './callNotes';
import { CallSense, type CallSenseDeps, type ListenView } from './callSense';
import { Face } from './face';
import { type Choice, Providers, type ProvidersDeps } from './providers';
import { ScreenSense, type ScreenPicture, type WatchView } from './screenSense';
import { type Moment, Timeline } from './timeline';

export interface MindDeps {
  ai: ProvidersDeps;
  name: () => string;
  character: () => string;
  /** Has her say this (a note for her prompt) now; resolves with her words, or null if she could not. */
  say: (note: string, aloud: boolean, signal?: AbortSignal) => Promise<string | null>;
  mood: (m: Mood) => void;
  /** She is speaking or busy answering them. */
  herBusy?: () => boolean;
  /** The call: hearing channels, voices, her voice playing (callSense.ts). */
  call: Pick<CallSenseDeps, 'them' | 'you' | 'herVoice' | 'voices' | 'othersSpoke'>;
  /** Keeping the call (callNotes.ts). */
  notes: Required<Pick<CallNotesDeps, 'notesWanted' | 'notesFolder' | 'owner'>>;
  onListenView: (view: ListenView) => void;
  /** Their screen, for watching. */
  capture: () => Promise<ScreenPicture | null>;
  onWatchView: (view: WatchView) => void;
  /** She is answering a line of theirs live talk missed. */
  answeringLate?: () => void;
  /** Optional Focus Mode handler for direct mic lines while a game module is active. */
  answerFocus?: (words: string, signal: AbortSignal) => Promise<string | null>;
  log?: (text: string) => void;
  now?: () => number;
}

export class Mind {
  readonly providers: Providers;
  readonly timeline = new Timeline();
  readonly voice: VoiceOut;
  readonly face: Face;
  readonly attention: Attention;
  /** Her line of live talk as last told here, for telling how much of it is new. */
  private talkTold: { id: string; text: string } | null = null;
  readonly call: CallSense;
  readonly screen: ScreenSense;
  private readonly notes: CallNotes;
  /** Originating account owner when screen watching began; screenshots never cross account switches. */
  private watchOwner: CallOwner | null = null;
  /** Monotonic counter invalidating pending watch starts on stop, replacement or account reset. */
  private watchGen = 0;
  /** Aborted whenever the signed-in account changes or signs out, cancelling in-flight account-scoped work. */
  private accountAbort = new AbortController();

  constructor(private readonly deps: MindDeps) {
    const log = deps.log;
    const now = deps.now;
    this.providers = new Providers(deps.ai);
    this.face = new Face({ mood: deps.mood, ...(now ? { now } : {}) });
    this.voice = new VoiceOut({
      say: deps.say,
      theyTalking: () => this.attention.theyTalking(),
      asked: () => this.screen.active,
      ...(deps.herBusy ? { herBusy: deps.herBusy } : {}),
      ...(now ? { now } : {}),
      ...(log ? { log } : {}),
    });
    const label = (m: Moment) => this.call.label(m);
    this.attention = new Attention({
      timeline: this.timeline,
      providers: this.providers,
      owner: (run) => {
        const owner = deps.notes.owner();
        if (!owner || (this.screen.active && !this.watchOwner?.present())) return null;
        // Checks about a call can include a watch's goal and observations too.
        const signals = [this.accountAbort.signal, run];
        if (this.screen.active) signals.push(this.screen.signal);
        return { account: () => owner.present(), signal: AbortSignal.any(signals) };
      },
      voice: this.voice,
      face: this.face,
      name: deps.name,
      character: deps.character,
      requests: () => (this.screen.request ? [this.screen.request] : []),
      label,
      ...(deps.answeringLate ? { answeringLate: deps.answeringLate } : {}),
      ...(deps.answerFocus ? { answerFocus: deps.answerFocus } : {}),
      ...(log ? { log } : {}),
      ...(now ? { now } : {}),
    });
    this.notes = new CallNotes({
      providers: this.providers,
      name: deps.name,
      character: deps.character,
      label,
      ...deps.notes,
      onState: (state, file) => this.call?.notesChanged(state, file),
      ...(log ? { log } : {}),
      ...(now ? { now } : {}),
    });
    this.call = new CallSense({
      ...deps.call,
      notes: this.notes,
      onMoment: (moment) => this.moment(moment),
      onYouSpeaking: () => this.attention.youSpeaking(),
      onView: deps.onListenView,
      ...(now ? { now } : {}),
    });
    this.screen = new ScreenSense({
      capture: deps.capture,
      describe: (jpeg, watching, earlier, signal) => {
        const owner = this.watchOwner;
        const sameAccount = () => owner?.present() ?? false;
        const combined = AbortSignal.any([signal, this.accountAbort.signal]);
        return this.providers.look(jpeg, { watching, earlier }, false, combined, sameAccount);
      },
      onMoment: (moment) => {
        if (this.watchOwner?.present()) this.moment(moment);
      },
      onFirstLook: (seen) => {
        if (!this.watchOwner?.present()) return;
        this.timeline.add({ who: 'screen', text: seen, at: this.now() });
        void this.voice.speak(
          'answer',
          `[Watching their screen] Continuous screen watching just started (${this.screen.request.slice(0, 300)}). What's on it now: ${seen}. Give your first reaction, briefly, as a friend watching along would (you see it yourself; never mention screenshots, pictures or tools).`,
          { about: seen.slice(0, 200), signal: this.screen.signal },
        );
      },
      onStopped: (note) => {
        const present = this.watchOwner?.present();
        this.watchOwner = null;
        this.watchChanged();
        this.following();
        if (present) void this.voice.speak('report', note, { signal: this.screen.signal });
      },
      onView: deps.onWatchView,
      ...(log ? { log } : {}),
      ...(now ? { now } : {}),
    });
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** A finished moment from a sense: onto the timeline, her face, and attention. */
  private moment(moment: Moment): void {
    this.timeline.add(moment);
    if (moment.who === 'them') this.face.react(moment.text, this.deps.name());
    this.attention.heard(moment);
  }

  /** Attention runs while anything is followed. */
  private following(): void {
    if (this.call.active || this.screen.active) this.attention.start();
    else {
      this.attention.stop();
      this.face.reset();
    }
  }

  // --- the call ---------------------------------------------------------------------------------

  startListening(): void {
    this.timeline.forget(['you', 'them']);
    this.call.start();
    this.following();
  }

  /** Resolves once the call is saved and remembered (or that failed). */
  stopListening(): Promise<void> {
    const saved = this.call.stop();
    this.timeline.forget(['you', 'them']);
    this.following();
    return saved;
  }

  /**
   * A line of live talk: hers, or theirs that live talk took as said to her.
   * A line is told again under the same `id` as it grows (hers a sentence at
   * a time), so only what is new of hers becomes a moment.
   */
  talkLine(speaker: 'user' | 'agent', text: string, id = ''): void {
    if (speaker === 'user') {
      this.attention.taken();
      return;
    }
    const told = this.talkTold;
    const fresh = id && told?.id === id && text.startsWith(told.text) ? text.slice(told.text.length) : text;
    this.talkTold = id ? { id, text } : null;
    if (fresh.trim()) this.timeline.add({ who: 'her', text: fresh.trim().slice(0, 600), at: this.now() });
  }

  // --- the screen --------------------------------------------------------------------------------

  private watchChanged(): void {
    this.timeline.forget(['screen']);
    this.attention.watchChanged();
  }

  /**
   * They asked her to watch their screen. `tool`: the one they named ("watch
   * with Claude"), which becomes vision's choice. Returns where the looks will
   * run, or '' when nowhere can (none of their tools is here).
   */
  async watch(goal: string, tool: Choice | null, choose: (choice: Choice) => void): Promise<string> {
    const gen = ++this.watchGen;
    const owner = this.deps.notes.owner();
    if (!owner?.present()) return '';
    const accountSignal = this.accountAbort.signal;
    await this.providers.resolve('vision', tool);
    if (gen !== this.watchGen || accountSignal.aborted || !owner.present()) return '';
    if (tool && tool !== 'auto') {
      // Named, but not on this computer: nothing changes.
      if (tool !== 'server' && !this.providers.available().includes(tool)) return '';
      choose(tool);
    }
    const where = this.providers.where('vision', false);
    if (!where) return '';
    if (gen !== this.watchGen || accountSignal.aborted || !owner.present()) return '';
    this.watchOwner = owner;
    this.screen.start(goal, where);
    this.watchChanged();
    this.following();
    return where;
  }

  stopWatching(): boolean {
    this.watchGen += 1;
    this.watchOwner = null;
    if (!this.screen.active) return false;
    this.screen.stop();
    this.watchChanged();
    this.following();
    return true;
  }

  /**
   * Drops all account-scoped state and cancels pending account-bound operations
   * (screen watching, timeline, voice-out history, attention loop) when the
   * signed-in user signs out or switches accounts.
   */
  resetAccount(): void {
    this.accountAbort.abort();
    this.accountAbort = new AbortController();
    if (this.call.active) void this.call.stop();
    this.attention.resetAccount();
    this.resetCharacter();
  }

  /** Screen observations and speech belong to the current conversation. Keep the account's hourly budgets. */
  resetCharacter(): void {
    this.stopWatching();
    this.face.reset();
    this.timeline.clear();
    this.voice.reset();
    this.talkTold = null;
  }

  // --- for the rest of the app ------------------------------------------------------------------

  /**
   * What she is following, as sections of her prompt (the context plan
   * shares one budget among these and everything else she is shown). A new
   * sense adds its section here.
   */
  sections(): ContextSection[] {
    return [this.call.section(), this.screen.section()].filter((section): section is ContextSection => section !== null);
  }

  /** Something to say unasked (news from their computer, say), in turn with everything else. */
  speak(kind: Kind, note: string, aloud = true): Promise<string | null> {
    return this.voice.speak(kind, note, { aloud });
  }

  /** A picture of their screen described, for a one-off look (👀): may go to the server when none of theirs can. */
  async look(jpeg: Buffer, question: string, account?: () => boolean, signal?: AbortSignal): Promise<{ text: string; by: string }> {
    const combined = signal ? AbortSignal.any([signal, this.accountAbort.signal]) : this.accountAbort.signal;
    return this.providers.look(jpeg, question ? { question } : {}, true, combined, account);
  }
}
