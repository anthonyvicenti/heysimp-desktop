/**
 * Unified OS routing for listen-in system audio capture:
 * - Linux: PipeWire / PulseAudio recorder (`AppSound`)
 * - Windows: per-app loopback (`CallAppSound`) with 90s silent-call fallback to all-system or renderer loopback
 * - macOS / fallback: renderer `getDisplayMedia` loopback (`app-sound` IPC event)
 */
import type { AppSound } from './appSound';
import type { CallAppSound } from './callAppSound';
import type { Hearing } from './hearing';
import type { ListenView } from './mind/callSense';

const CALL_SOUND_CHECK_MS = 90_000;

export interface ListenAudioDeps {
  appSound: Pick<AppSound, 'start' | 'stop'>;
  callAppSound: Pick<CallAppSound, 'start' | 'stop'>;
  isActive: () => boolean;
  view: () => ListenView;
  setWindowLoopback: (on: boolean) => void;
  onFailedToStart: () => void;
  notice: (text: string) => void;
  log: (...parts: unknown[]) => void;
}

export class ListenAudioRouter {
  private checkTimer: NodeJS.Timeout | null = null;
  private callAppOnly = false;
  private generation = 0;

  constructor(private readonly deps: ListenAudioDeps) {}

  async start(hearing: Pick<Hearing, 'ready' | 'prepare'>, sameAccount: () => boolean, onReady: () => void): Promise<void> {
    const generation = ++this.generation;
    const wanted = () => generation === this.generation && sameAccount();
    this.clearCheck();
    try {
      if (!hearing.ready) {
        await hearing.prepare((f) => {
          if (wanted()) this.deps.notice(`Getting her ears ready… ${Math.round(f * 100)}%`);
        });
      }
    } catch (failure) {
      if (!wanted()) return;
      this.deps.log('listen-in: preparing hearing failed', failure);
      this.deps.notice(failure instanceof Error ? failure.message : "Couldn't get her ears ready.");
      return;
    }
    if (!wanted()) return;
    onReady();
    this.checkTimer = setTimeout(() => {
      this.checkTimer = null;
      if (!wanted() || !this.deps.isActive()) return;
      const view = this.deps.view();
      this.deps.log(`listen-in check: call heard ${view.heardCall}, mic heard ${view.heardYou}`);
      if (!view.heardCall && view.heardYou && this.callAppOnly) {
        // The call app's own sound gave nothing: perhaps the call is elsewhere (a browser). Everything but ours, then.
        this.callAppOnly = false;
        this.deps.callAppSound.stop();
        void this.deps.callAppSound.start(true).then((source) => {
          if (!wanted()) return;
          if (!this.deps.isActive()) this.deps.callAppSound.stop();
          else if (source) {
            this.deps.log('listen-in: nothing from the call app; hearing all sound but ours');
            this.deps.notice("👂 I couldn't hear the call through the call app, so I'm listening to everything on this computer now.");
          } else this.deps.setWindowLoopback(true);
        });
        return;
      }
      if (!view.heardCall && view.heardYou) {
        this.deps.notice(
          "👂 I can hear you but not the call. Is its sound playing on this computer (not only in headphones plugged into something else)?",
        );
      }
    }, CALL_SOUND_CHECK_MS);

    if (process.platform === 'linux') {
      const started = await this.deps.appSound.start();
      if (!wanted()) return;
      if (!started) {
        this.deps.onFailedToStart();
        this.deps.log('listen-in: no recorder started');
        this.deps.notice("Couldn't hear this computer's sound: listen-in needs PipeWire (pw-record) or PulseAudio (parec).");
        return;
      }
      this.deps.log('listen-in: started');
      this.deps.notice('👂 Listening in. She stays quiet unless it matters.');
      return;
    }

    const source = process.platform === 'win32' ? await this.deps.callAppSound.start() : null;
    if (!wanted()) return;
    if (!this.deps.isActive()) {
      this.deps.callAppSound.stop();
      return;
    }
    this.callAppOnly = source?.kind === 'app';
    if (source?.kind === 'app') {
      this.deps.log(`listen-in: hearing ${source.name} only`);
      this.deps.notice(`👂 Listening in on ${source.name} only (games and music left out). She stays quiet unless it matters.`);
    } else if (source) {
      this.deps.log('listen-in: no call app found; hearing all sound but ours');
      this.deps.notice(
        "👂 Listening in to everything playing on this computer (I didn't find Discord or another call app, so games and music will be heard too).",
      );
    } else {
      this.deps.log('listen-in: per-app capture unavailable; using the window loopback');
      this.deps.setWindowLoopback(true);
      this.deps.notice('👂 Listening in. She stays quiet unless it matters.');
    }
  }

  stop(): void {
    this.generation += 1;
    this.deps.appSound.stop();
    this.deps.callAppSound.stop();
    this.deps.setWindowLoopback(false);
    this.clearCheck();
    this.callAppOnly = false;
  }

  private clearCheck(): void {
    if (this.checkTimer) clearTimeout(this.checkTimer);
    this.checkTimer = null;
  }
}
