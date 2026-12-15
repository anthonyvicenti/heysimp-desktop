/**
 * A piece of state that others can follow. The controllers the phone and the
 * desktop share (lib/hubSession.ts, pcSends.ts, textChat.ts, pcNews.ts) each
 * keep theirs in one.
 *
 * `get()` returns the same object until something in it changes, which is
 * what React's useSyncExternalStore asks of a store; the desktop's main
 * process follows it with `subscribe` alone.
 */
export class StateHolder<T extends object> {
  private state: T;
  private readonly listeners = new Set<() => void>();

  constructor(initial: T) {
    this.state = initial;
  }

  readonly get = (): T => this.state;

  /** Hear every change. Returns the way to stop hearing them. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Changes the parts given. Nobody is told when none of them differs. */
  set(change: Partial<T>): void {
    const keys = Object.keys(change) as (keyof T)[];
    if (keys.every((key) => change[key] === this.state[key])) return;
    this.state = { ...this.state, ...change };
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // The others must still hear it.
      }
    }
  }
}
