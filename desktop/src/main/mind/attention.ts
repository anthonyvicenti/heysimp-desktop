/**
 * Attention (core_plan.md, part 3): one loop that decides whether she says
 * something, for everything she follows (a call, their screen).
 *
 * It wakes on moments, behind free filters, and asks one question (shared
 * prompt, mind/prompts.ts) of whichever model the providers pick:
 *
 * - 'asked': someone on the call seemed to ask them something (a question,
 *   their name) and they said nothing for ANSWER_GRACE_MS: maybe a nudge.
 * - 'you': they said something live talk didn't take as hers, but it might
 *   have been (her name heard loosely, a question, right after her words).
 * - 'screen': a look at their screen showed something, and they asked her to
 *   watch it.
 * - 'routine': a good stretch of new talk on the call: maybe a comment, maybe a
 *   missed question.
 *
 * Decisions go to voice-out (pacing, priorities) and her face. One check at a
 * time; one asked meanwhile waits its turn (the most pressing first). Each
 * kind has its hourly budget.
 */
import type { Mood } from '../../../shared/prompts.ts';
import type { VoiceOut } from '../../../shared/voiceOut.ts';
import { namedLoosely } from '../addressing';
import { soundsAimedAt } from './cues';
import type { Face } from './face';
import type { AttentionOwner, Providers } from './providers';
import { type Labeller, linesForCheck, type Moment, type Timeline } from './timeline';

export type Why = 'you' | 'asked' | 'screen' | 'routine';

/** After a question to them, this long to answer before she nudges. */
export const ANSWER_GRACE_MS = 8_000;
/** A line of theirs that might have been to her is checked this soon after it (live talk may take it first). */
export const YOU_CHECK_MS = 1_500;
/** Their line comes this soon after her own words (with nobody else speaking in between): maybe carrying on with her. */
const AFTER_HER_MS = 12_000;
/** Minimum gap between speculative late-answers in listen-in mode so she doesn't chatter over a call. */
const ANSWER_LATE_GAP_MS = 12_000;
/** At least this much new talk, and this long, between routine checks. */
const ROUTINE_MIN_CHARS = 150;
const ROUTINE_EVERY_MS = 45_000;
const ROUTINE_TICK_MS = 15_000;
const MIN_CHECK_GAP_MS = 20_000;
/** Words of theirs this recent mean they are talking. */
export const THEY_ARE_TALKING_MS = 1_500;

/** Checks an hour, by why. */
export const CHECKS_PER_HOUR = 60;
export const YOU_CHECKS_PER_HOUR = 90;
export const SCREEN_CHECKS_PER_HOUR = 120;
const BUDGET: Record<Why, { key: string; perHour: number }> = {
  you: { key: 'you', perHour: YOU_CHECKS_PER_HOUR },
  screen: { key: 'screen', perHour: SCREEN_CHECKS_PER_HOUR },
  asked: { key: 'call', perHour: CHECKS_PER_HOUR },
  routine: { key: 'call', perHour: CHECKS_PER_HOUR },
};
const URGENCY: Record<Why, number> = { you: 0, asked: 1, screen: 2, routine: 3 };

export interface AttentionDeps {
  timeline: Timeline;
  providers: Pick<Providers, 'attention'>;
  owner: (run: AbortSignal) => AttentionOwner | null;
  voice: VoiceOut;
  face: Face;
  name: () => string;
  character: () => string;
  /** What they asked her to keep an eye on. */
  requests: () => string[];
  label: Labeller;
  /** She is answering a line of theirs live talk missed: it may open a follow-up. */
  answeringLate?: () => void;
  /** Optional Focus Mode handler for direct mic lines while a game module is active. */
  answerFocus?: (words: string, signal: AbortSignal) => Promise<string | null>;
  log?: (text: string) => void;
  now?: () => number;
}

export class Attention {
  private run: AbortController | null = null;
  private checking: AttentionOwner | null = null;
  private pending: Why | null = null;
  private times = new Map<string, number[]>();
  private lastCheckAt = -Infinity;
  private lastAnswerLateAt = -Infinity;
  private lastRoutineAt = 0;
  private charsSinceCheck = 0;
  private youTalkingAt = -Infinity;
  private takenAt = -Infinity;
  private graceTimer: NodeJS.Timeout | null = null;
  private youTimer: NodeJS.Timeout | null = null;
  private routineTimer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: AttentionDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Something is being followed (a call, their screen). */
  start(): void {
    if (this.run) return;
    this.run = new AbortController();
    this.lastRoutineAt = this.now();
    this.charsSinceCheck = 0;
    this.routineTimer = setInterval(() => this.routine(), ROUTINE_TICK_MS);
  }

  /** Nothing is followed any more. */
  stop(): void {
    this.run?.abort();
    this.run = null;
    this.checking = null;
    for (const timer of [this.graceTimer, this.youTimer]) if (timer) clearTimeout(timer);
    if (this.routineTimer) clearInterval(this.routineTimer);
    this.graceTimer = this.youTimer = this.routineTimer = null;
    this.pending = null;
  }

  resetAccount(): void {
    this.stop();
    this.times.clear();
    this.lastCheckAt = this.lastAnswerLateAt = this.youTalkingAt = this.takenAt = -Infinity;
  }

  /** Drop only work that used the previous watch. A call still has its own timers and pending questions. */
  watchChanged(): void {
    if (this.pending === 'screen') this.pending = null;
    if (!this.checking?.signal.aborted) return;
    this.checking = null;
    const next = this.pending;
    this.pending = null;
    if (next) void this.check(next);
  }

  /** They are saying something (heard so far, or finished). */
  youSpeaking(): void {
    this.youTalkingAt = this.now();
  }

  theyTalking(): boolean {
    return this.now() - this.youTalkingAt < THEY_ARE_TALKING_MS;
  }

  /** Live talk took a line of theirs as said to her: she is answering it already. */
  taken(): void {
    this.takenAt = this.now();
  }

  /** A finished moment, from any sense. */
  heard(moment: Moment): void {
    if (!this.run) return;
    if (moment.who === 'you' || moment.who === 'them') this.charsSinceCheck += moment.text.length;
    if (moment.who === 'you') {
      this.youSpeaking();
      // They answered: no nudge for what came before.
      if (this.graceTimer) clearTimeout(this.graceTimer);
      this.graceTimer = null;
      this.maybeForHer(moment);
    } else if (moment.who === 'them' && soundsAimedAt(moment.text, this.deps.name())) {
      if (this.graceTimer) clearTimeout(this.graceTimer);
      const asked = moment.at;
      this.graceTimer = setTimeout(() => {
        this.graceTimer = null;
        // Not if they have answered, or started to.
        if (this.youTalkingAt <= asked) void this.check('asked');
      }, ANSWER_GRACE_MS);
    } else if (moment.who === 'screen' && this.deps.requests().length) {
      void this.check('screen');
    }
  }

  /**
   * Their line wasn't taken by live talk: only check if it sounded like her name
   * or came right after her own words with nobody else on the call speaking in
   * between. General questions (`?`) on the mic are for the call or themselves,
   * not for her.
   */
  private maybeForHer(moment: Moment): void {
    const lastHer = this.deps.timeline.last('her')?.at ?? -Infinity;
    const lastThem = this.deps.timeline.last('them')?.at ?? -Infinity;
    const rightAfterHer = lastHer > lastThem && moment.at - lastHer < AFTER_HER_MS;
    const maybe = namedLoosely(moment.text, this.deps.character()) || rightAfterHer;
    if (!maybe) return;
    if (this.youTimer) clearTimeout(this.youTimer);
    this.youTimer = setTimeout(() => {
      this.youTimer = null;
      // Live talk took it after all (her name, a follow-up, the shortcut): she is answering it.
      if (this.takenAt >= moment.at - YOU_CHECK_MS) return;
      void this.check('you');
    }, YOU_CHECK_MS);
  }

  private routine(): void {
    const now = this.now();
    if (now - this.lastRoutineAt < ROUTINE_EVERY_MS || this.charsSinceCheck < ROUTINE_MIN_CHARS) return;
    this.lastRoutineAt = now;
    void this.check('routine');
  }

  private withinBudget(why: Why, now: number): boolean {
    const { key, perHour } = BUDGET[why];
    const times = (this.times.get(key) ?? []).filter((t) => now - t < 3_600_000);
    this.times.set(key, times);
    return times.length < perHour;
  }

  private async check(why: Why): Promise<void> {
    if (!this.run) return;
    if (this.checking) {
      // One at a time: the most pressing waits its turn.
      if (this.pending === null || URGENCY[why] < URGENCY[this.pending]) this.pending = why;
      return;
    }
    const now = this.now();
    if (why === 'routine' && now - this.lastCheckAt < MIN_CHECK_GAP_MS) return;
    // A look that could only lead to a comment, when a comment wouldn't be said: not asked.
    if (why === 'screen' && !this.deps.voice.commentAllowed()) return;
    if (!this.withinBudget(why, now)) return;
    const owner = this.deps.owner(this.run.signal);
    if (!owner || owner.signal.aborted || !owner.account()) return;
    const lines = linesForCheck(this.deps.timeline.all(), now, this.deps.label);
    const needed = why === 'you' ? 'you' : why === 'screen' ? 'screen' : 'them';
    if (!lines.some((l) => l.who === needed)) return;
    this.checking = owner;
    this.lastCheckAt = now;
    this.times.get(BUDGET[why].key)!.push(now);
    this.charsSinceCheck = 0;
    try {
      const name = this.deps.name();
      const character = this.deps.character();
      const asks = this.deps.requests();
      const judged = await this.deps.providers.attention({
        lines,
        ...(name ? { name } : {}),
        ...(character ? { character } : {}),
        recent: this.deps.voice.recent(),
        asks,
      }, owner);
      if (this.checking !== owner || owner.signal.aborted || !owner.account()) return;
      this.deps.face.setBase(judged.mood);
      if (judged.say === 'none') return;
      // Only a mic-triggered 'you' check may trigger a late answer: routine/asked checks must never hijack casual mic talk.
      if (judged.say === 'answer' && why !== 'you') return;
      this.deps.log?.(`attention: ${judged.say} (${why}, on ${judged.by})`);
      if (judged.say === 'answer') await this.answerLate(owner);
      else if (judged.say === 'nudge') {
        await this.deps.voice.speak(
          'nudge',
          `[Listening in] On their call, someone spoke to them and they haven't answered: ${judged.about}. Let them know, quietly and in a few words (the others can't hear you), so they can answer. Don't add anything else.`,
          { about: judged.about, signal: owner.signal },
        );
      } else {
        const asked = asks[0];
        const note =
          why === 'screen' && asked
            ? `[Watching their screen] They asked you: "${asked.slice(0, 300)}". Worth a word now: ${judged.about}. Say it in your own words, briefly, as a friend watching along would (you see it yourself; never mention screenshots, pictures or tools).`
            : `[Listening in] Something funny just happened on their call: ${judged.about}. React the way a friend listening along would, in a few words (the others can't hear you). Keep it short; skip it entirely if you can't make it land.`;
        await this.deps.voice.speak('comment', note, { about: judged.about, signal: owner.signal });
      }
    } catch {
      // A check that failed is just a moment she stayed quiet.
    } finally {
      if (this.checking === owner) {
        this.checking = null;
        const next = this.pending;
        this.pending = null;
        if (next && !owner.signal.aborted && owner.account()) void this.check(next);
      }
    }
  }

  /** What they said to her that live talk missed (her name misheard, say): she answers it now. */
  private async answerLate(owner: AttentionOwner): Promise<void> {
    const startedAt = this.now();
    if (startedAt - this.lastAnswerLateAt < ANSWER_LATE_GAP_MS) return;
    const lastHer = this.deps.timeline.last('her')?.at ?? -Infinity;
    const since = Math.max(lastHer, this.takenAt, startedAt - 60_000);
    const theirs = this.deps.timeline
      .all()
      .filter((m) => m.who === 'you' && m.at > since)
      .slice(-3);
    if (!theirs.length || owner.signal.aborted || !owner.account()) return;
    const words = theirs.map((m) => m.text).join(' ');
    this.takenAt = startedAt;
    this.lastAnswerLateAt = startedAt;
    this.deps.answeringLate?.();
    let spoken: string | null = null;
    if (this.deps.answerFocus) {
      spoken = await this.deps.answerFocus(words.slice(0, 600), owner.signal).catch(() => null);
    }
    if (spoken === null && !owner.signal.aborted && owner.account()) {
      spoken = await this.deps.voice.speak(
        'answer',
        `[Listening in] They just said this to you on the microphone (their friends on the call can't hear you): "${words.slice(0, 600)}". Answer it now, as you would if you had heard it straight away, briefly and naturally. Don't mention any delay.`,
        { signal: owner.signal },
      );
    }
    const finishedAt = this.now();
    this.takenAt = finishedAt;
    if (spoken) {
      this.lastAnswerLateAt = finishedAt;
      // Record her reply when Live Talk isn't active so later checks know those mic lines were already answered.
      if ((this.deps.timeline.last('her')?.at ?? -Infinity) < startedAt) {
        this.deps.timeline.add({ who: 'her', text: spoken.trim().slice(0, 600), at: finishedAt });
      }
    }
  }
}

export type { Mood };
