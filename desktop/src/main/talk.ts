/**
 * Live talk with her at the desk: the phone's call, run here. The call itself
 * (her turns, her voice sentence by sentence, the time limit, what is stored)
 * is the phone's own CallEngine, whose turn it is the phone's own `callTurns`,
 * and what is done around them (her voice on the stage, the timers) the
 * phone's own CallRunner, all unchanged. What is here is the desk's: what is
 * checked before it starts, the microphone (Hearing, on this computer), who
 * they are talking to while on a call with friends, and what the window shows.
 *
 * Her voice comes from the speakers and the microphone hears it, so while she
 * talks what is heard is only checked for them talking over her (the runner
 * tells her words from theirs), as on the website.
 */
import {
  CallRunner,
  type CallState,
  captionOf,
  type ConversationLine,
  type Core,
  type Emotion,
  type Replying,
  speakLine,
  type Turn,
  WorkerError,
} from '../../shared/index.ts';
import type { ExtraExpression } from '../../../engine/core/voice/expressions.ts';
import type { ClipFace } from '../lib/ipc';
import type { ContextSection } from '../../shared/context.ts';
import { Addressing, type Ears } from './addressing';
import type { Hearing } from './hearing';

export const CALL_PREFIX = 'talk-';

/** The overlay has a separate microphone transcript. A listening update can
 * repeat the last completed line from the call, even long after it ended. */
export function activeCaption(state: CallState | null): string {
  const current = state && captionOf(state);
  return current?.line.speaker === 'agent' && current.timing.kind !== 'heard' ? current.line.text : '';
}

export function clipFace(state: CallState | null): ClipFace | undefined {
  const current = state?.queue.current;
  if (!current) return;
  const { emotion, expression } = current.sentence;
  return { id: current.id, emotion, ...(expression ? { expression } : {}) };
}

export interface TalkView {
  wordsFace?: ClipFace;
  /** idle when there is no live talk. */
  phase: 'idle' | 'starting' | CallState['phase'];
  /** What she is saying now, for the caption. */
  caption: string;
  /** What they are saying now, as heard so far. */
  heard: string;
  muted: boolean;
  /** Who she takes as talking to her: everything, only with her name (on a call), or listening to them now. */
  ears: Ears;
  /** Her first name, for "say her name" on the badge. */
  herName: string;
  /** Why the last one ended or could not start, when there is something to say. */
  note: string;
}

export interface TalkDeps {
  core: () => Core | null;
  characterId: () => string | null;
  voice: () => string;
  hearing: Pick<Hearing, 'ready' | 'prepare' | 'restart' | 'setListener'>;
  /** More for her prompt at each turn: their computer, what she is following (the context plan's sections). */
  context: () => readonly ContextSection[];
  /**
   * The PC router's decision on what they said, as a note for her (see
   * ReplyOptions.messageNote). `turn` is that one thing heard, as the call made it.
   */
  route: (message: string, turn: Turn) => Promise<string>;
  /** A turn of theirs has its answer: a sentence of her reply to it was played. */
  answered: (turn: Turn) => void;
  /** Hand a clip to the stage; it reports back through `playback`. */
  play: (id: string, audio: string, face?: ClipFace) => void;
  expressions?: () => readonly ExtraExpression[];
  stopPlayback: () => void;
  /** The microphone in the window: on for the call. */
  microphone: (on: boolean) => void;
  /** She is also listening in on a call: only lines meant for her are hers (addressing.ts). */
  onACall: () => boolean;
  herName: () => string;
  /** A line of the call, for the conversation kept here: given again under the same id as it grows. */
  onLine: (line: ConversationLine) => void;
  /** A line of theirs that never went (she started talking over a half-said sentence). */
  onUnline?: (id: string) => void;
  /** Optional Focus Mode override: when non-null, routes spoken turns directly to the active module session. */
  focusReply?: (message: string, signal?: AbortSignal) => Replying | null;
  onView: (view: TalkView) => void;
}

type Outcome = { kind: string; reason?: string; refusal?: string; why?: string };

export class LiveTalk {
  /** The call itself: the phone's runner, with this computer's ears and stage. */
  private readonly runner: CallRunner;
  private attempt = 0;
  private starting = false;
  private note = '';
  private heard = '';
  /** Her turn: what is heard is only checked for them talking over her. */
  private held = false;
  private readonly addressing: Addressing;
  private earsTimer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: TalkDeps) {
    this.addressing = new Addressing({ gated: () => deps.onACall(), name: () => deps.herName() });
    this.runner = new CallRunner({
      prefix: CALL_PREFIX,
      ears: {
        listen: () => this.listen(),
        hold: () => this.stopListening(true),
        stop: () => this.stopListening(false),
      },
      stage: {
        play: (id, audio) => deps.play(id, audio, clipFace(this.runner.state)),
        stop: () => deps.stopPlayback(),
      },
      // On a call, only what is said to her (her name, a follow-up, the shortcut).
      takes: (text, isFinal) => {
        if (this.addressing.take(text, isFinal)) return true;
        if (this.heard) {
          this.heard = '';
          this.push();
        }
        return false;
      },
      // On a call, talking to friends over her doesn't stop her; her name or "stop" does.
      stops: (text) => this.addressing.stops(text),
      onListening: () => {
        this.addressing.herTurnEnded();
        this.pushEars();
      },
      onHeard: (text, isFinal) => {
        this.heard = isFinal ? '' : text;
      },
      onLine: (line) => deps.onLine(line),
      onUnline: (id) => deps.onUnline?.(id),
      onState: () => this.push(),
      onOver: (outcome, ended) => this.over(outcome, ended),
    });
  }

  /** The shortcut while on a call: the next thing they say is for her. */
  nextLineIsHers(): void {
    this.addressing.nextLine();
    this.pushEars();
  }

  /** She is answering a line of theirs that the name check missed (listening.ts): it may have a follow-up. */
  answeringLate(): void {
    this.addressing.answeringLate();
  }

  /** Someone on the call spoke: until they say her name, it is their conversation again. */
  othersSpoke(): void {
    this.addressing.othersSpoke();
    this.pushEars();
  }

  /** Listen-in started or stopped: who she listens to changed. */
  refreshEars(): void {
    this.runner.setListeningIn(this.deps.onACall());
    this.pushEars();
  }

  /** The badge, now and again when a window to talk to her closes. */
  private pushEars(): void {
    this.push();
    if (this.earsTimer) clearTimeout(this.earsTimer);
    this.earsTimer = null;
    if (this.addressing.ears === 'open') this.earsTimer = setTimeout(() => this.pushEars(), 1000);
  }

  get active(): boolean {
    return this.runner.state !== null || this.starting;
  }

  /** Her turn is theirs and she is quiet: a good moment to bring something up. */
  sayUpdate(note: string, outcome?: (said: boolean) => void, signal?: AbortSignal): boolean {
    return this.runner.sayUpdate(note, outcome, signal);
  }

  async start(progress: (text: string) => void): Promise<void> {
    if (this.active) return;
    const attempt = ++this.attempt;
    const wanted = () => attempt === this.attempt;
    this.starting = true;
    this.note = '';
    this.push();
    try {
      const core = this.deps.core();
      const characterId = this.deps.characterId();
      if (!core || !characterId) throw new Error('Sign in first.');
      if (!this.deps.hearing.ready) {
        progress('Preparing Whisper on this PC…');
        await this.deps.hearing.prepare((f) => progress(`Getting her ears ready… ${Math.round(f * 100)}%`));
      }
      if (!wanted()) return;
      const spending = await core.worker.spending();
      if (spending.capUsd !== null && spending.spentUsd >= spending.capUsd) {
        throw new Error("She's out of words for today. Talk tomorrow?");
      }
      if (!wanted()) return;
      this.deps.microphone(true);
      const offlineTurns = new WeakSet<AbortSignal>();
      this.runner.start({
        answered: (turn) => this.deps.answered(turn),
        reply: (options, asked) => {
          if (asked && this.deps.focusReply) {
            const focused = this.deps.focusReply(options.message ?? '', options.signal) as (Replying & { offline?: boolean }) | null;
            if (focused) {
              if (focused.offline && options.signal) offlineTurns.add(options.signal);
              return focused;
            }
          }
          // A turn of theirs goes to the router as it came from the call, with the words it carries.
          const messageNote = asked ? this.deps.route(options.message ?? '', asked) : undefined;
          return core.reply({
            ...options,
            characterId,
            expressions: this.deps.expressions?.() ?? [],
            context: this.deps.context,
            ...(messageNote ? { messageNote } : {}),
          });
        },
        speak: (text: string, emotion: Emotion, signal: AbortSignal) => {
          if (offlineTurns.has(signal)) return Promise.reject(new Error('Offline activity captions only.'));
          return speakLine(core.worker, this.deps.voice(), text, { feature: 'call', emotion, signal });
        },
        canStart: async () => undefined,
        addCall: (ended) => core.store.addCall(characterId, ended),
        readDue: () => void core.readDue().catch(() => []),
      });
      this.runner.setListeningIn(this.deps.onACall());
    } catch (failure) {
      if (!wanted()) return;
      this.note =
        failure instanceof WorkerError && failure.kind === 'not_invited'
          ? 'Not invited: ask whoever sent you the app to add your address.'
          : failure instanceof Error && failure.message
            ? failure.message
            : "Live talk couldn't start. Try again.";
    } finally {
      if (attempt === this.attempt) this.starting = false;
      this.push();
    }
  }

  end(): void {
    this.attempt += 1;
    if (this.starting) this.starting = false;
    if (this.runner.state) this.runner.hangUp();
    else this.push();
  }

  toggleMute(): void {
    this.runner.toggleMute();
  }

  interrupt(): void {
    this.runner.interrupt();
  }

  /** The stage says how one of her clips went. False when it was not a call clip. */
  playback(id: string, status: 'started' | 'ended' | 'failed', durationSeconds?: number): boolean {
    return this.runner.playback(id, status, durationSeconds);
  }

  // --- the recogniser ------------------------------------------------------------------

  private readonly onHeard = (text: string, isFinal: boolean): void => {
    if (this.held) this.runner.heardOverHer(text, isFinal);
    else this.runner.heard(text, isFinal);
  };

  private listen(): void {
    this.held = false;
    this.deps.hearing.setListener(this.onHeard);
  }

  private stopListening(keep: boolean): void {
    this.heard = '';
    if (keep) {
      // Her turn: the microphone stays on, and what it hears is only checked for them talking over her.
      this.held = true;
      this.deps.hearing.setListener(this.onHeard);
      this.deps.hearing.restart();
      return;
    }
    this.held = false;
    this.deps.hearing.setListener(null);
  }

  /** The call is over, and the runner has let go of it: what is the desk's goes with it. */
  private over(outcome: Outcome | null, ended: CallState): void {
    this.deps.microphone(false);
    this.addressing.reset();
    if (this.earsTimer) clearTimeout(this.earsTimer);
    this.earsTimer = null;
    this.note = outcome ? endNoteFor(outcome, ended.ready?.maxSeconds ?? null) : '';
    this.push();
  }

  private push(): void {
    const state = this.runner.state;
    this.deps.onView({
      phase: state ? state.phase : this.starting ? 'starting' : 'idle',
      caption: activeCaption(state),
      ...(state?.queue.current?.mode === 'words' ? { wordsFace: clipFace(state) } : {}),
      heard: state && !this.held ? this.heard : '',
      muted: state?.muted ?? false,
      ears: this.addressing.ears,
      herName: this.deps.herName().trim().split(/\s+/)[0] ?? '',
      note: this.note,
    });
  }
}

function endNoteFor(outcome: Outcome, maxSeconds: number | null): string {
  if (outcome.kind === 'dropped') return 'Live talk dropped. You can start it again.';
  if (outcome.kind === 'failed') {
    return outcome.why === 'stopped_hearing' ? 'The microphone stopped, so live talk ended.' : "She didn't pick up. Try again.";
  }
  if (outcome.kind === 'refused') {
    if (outcome.refusal === 'daily_limit') return "She's out of words for today. Talk tomorrow?";
    if (outcome.refusal === 'not_invited') return 'Not invited: ask whoever sent you the app to add your address.';
    return "Live talk couldn't start. Try again.";
  }
  if (outcome.kind !== 'ended') return '';
  switch (outcome.reason) {
    case 'time_limit':
      return maxSeconds ? `Live talk ended after ${Math.round(maxSeconds / 60)} minutes outside Listen-in.` : 'Live talk time is up.';
    case 'silence':
      return 'Live talk ended: it went quiet.';
    case 'daily_limit':
      return "She's out of words for today. Talk tomorrow?";
    default:
      return 'Live talk ended.';
  }
}
