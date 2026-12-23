/**
 * Decides when she reads out what a running module has written on its board.
 * Each board line is spoken once, and not while a question to the module is
 * being answered.
 */
import type { ModuleOverlayView } from '../lib/ipc';
import type { FocusReply } from './focusMode';

export interface ModuleCalloutDeps {
  /** True while callouts should stay unspoken: a question is being answered, or Skydive is on. */
  held: () => boolean;
  /** Reads the feeling off a line and keeps it for Focus Mode's memory of the match. */
  parse: (caption: string) => FocusReply;
  speak: (callout: FocusReply, state: ModuleOverlayView) => void;
}

const lineKey = (state: Pick<ModuleOverlayView, 'runId'>, text: string): string => `${state.runId}:${text}`;

export class ModuleCallouts {
  private spokenKey = '';

  constructor(private readonly deps: ModuleCalloutDeps) {}

  /** The module's board changed, or the module ended (null). */
  changed(state: ModuleOverlayView | null): void {
    if (!state || state.status !== 'running') {
      this.reset();
      return;
    }
    const caption = state.caption.trim();
    if (!caption || this.deps.held()) return;
    const key = lineKey(state, caption);
    if (key === this.spokenKey) return;
    this.spokenKey = key;
    const parsed = this.deps.parse(caption);
    if (parsed.text) this.deps.speak(parsed, state);
  }

  /** She is answering a question about the module, so the line on its board is not read out as well. */
  answered(state: Pick<ModuleOverlayView, 'runId' | 'caption'>, reply: string): void {
    this.spokenKey = lineKey(state, state.caption.trim() || reply);
  }

  reset(): void {
    this.spokenKey = '';
  }
}
