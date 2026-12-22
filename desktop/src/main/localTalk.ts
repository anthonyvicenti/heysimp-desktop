/**
 * What to do with each thing the microphone hears in Local live talk. While she
 * is quiet it is the next message. While she is answering it is either them
 * talking over her, which stops her and becomes the next message, or her own
 * voice coming back from the speakers, which is left alone.
 */
import { judgeBargeIn, theirWords } from '../../shared/index.ts';

export interface LocalTalkDeps {
  /** She is thinking, or her voice is due or playing. */
  answering(): boolean;
  /** Her words in this answer so far, '' before the first. */
  herWords(): string;
  /** Stop her answer and her voice. */
  stop(): void;
  say(text: string): Promise<void>;
  view(phase: 'listening' | 'thinking', heard: string): void;
}

export class LocalTalk {
  /** They cut in, and their sentence is not finished: what she had said by then. */
  private cutIn: { her: string } | null = null;
  /** What she is answering now. */
  private asked = '';
  private turn = 0;
  private closed = false;

  constructor(private readonly deps: LocalTalkDeps) {}

  hear(words: string, isFinal: boolean): void {
    if (this.closed) return;
    let text = words.trim();
    if (this.cutIn) {
      text = theirWords(text, this.cutIn.her);
      if (isFinal) this.finish(text, this.cutIn.her);
      else if (text) this.deps.view('listening', text);
      return;
    }
    if (!this.deps.answering()) {
      this.asked = '';
      if (!isFinal) this.deps.view('listening', text);
      else if (text) this.ask(text);
      return;
    }
    const her = this.deps.herWords();
    const verdict = judgeBargeIn(text, isFinal, her);
    if (!verdict.bargeIn) return;
    this.turn += 1;
    this.deps.stop();
    if (isFinal) {
      this.finish(verdict.theirs, her);
      return;
    }
    this.cutIn = { her };
    this.deps.view('listening', verdict.theirs);
  }

  close(): void {
    this.closed = true;
    this.cutIn = null;
  }

  private finish(text: string, her: string): void {
    this.cutIn = null;
    // She had not said a word yet: they were still talking, so it is all one message.
    const whole = her ? text : `${this.asked} ${text}`.trim();
    if (whole) this.ask(whole);
    else this.deps.view('listening', '');
  }

  private ask(text: string): void {
    this.asked = text;
    this.turn += 1;
    const turn = this.turn;
    this.deps.view('thinking', '');
    void this.deps.say(text).finally(() => {
      if (!this.closed && turn === this.turn) this.deps.view('listening', '');
    });
  }
}
