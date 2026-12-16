/**
 * Everything the overlay page may ask of the main process. Nothing else: no
 * network, no files, no token. The page draws; the main process decides.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

import type { AudioSource, DragPhase, HistoryLine, LiveAction, ModuleOverlayCommand, OverlayBridge, OverlayEvent, PlaybackStatus } from '../lib/ipc';

const bridge: OverlayBridge = {
  ready: (): void => ipcRenderer.send('desk:ready'),
  characters: (): Promise<void> => ipcRenderer.invoke('desk:characters'),
  appearance: (): void => ipcRenderer.send('desk:appearance'),
  openSettings: (tab?: string): void => ipcRenderer.send('desk:open-settings', typeof tab === 'string' ? tab : ''),
  expressions: (model, revision, list) => ipcRenderer.send('desk:expressions', model, revision, list),
  retryModel: () => ipcRenderer.send('desk:retry-model'),
  setHot: (rects: unknown): void => ipcRenderer.send('desk:hot', rects),
  setHover: (inside: boolean): void => ipcRenderer.send('desk:hover', inside === true),
  drag: (phase: DragPhase): void => ipcRenderer.send('desk:drag', String(phase)),
  talk: (open: boolean): void => ipcRenderer.send('desk:talk', open === true),
  say: (message: string): void => ipcRenderer.send('desk:say', String(message)),
  /** The conversation: the latest messages, or those before a message id. Null if it couldn't be read. */
  history: (before?: string): Promise<HistoryLine[] | null> =>
    ipcRenderer.invoke('desk:history', before ? String(before) : undefined) as Promise<HistoryLine[] | null>,
  hush: (): void => ipcRenderer.send('desk:hush'),
  live: (what: LiveAction): void => ipcRenderer.send('desk:live', what === 'mute' ? 'mute' : 'toggle'),
  /**
   * Sound for her to hear: 16 kHz mono samples. `source` is 'mic', or 'app' for
   * the computer's own sound while listening in (Windows, macOS).
   */
  audio: (samples: Float32Array, source?: AudioSource): void => {
    if (samples instanceof Float32Array) ipcRenderer.send('desk:audio', samples, source === 'app' ? 'app' : 'mic');
  },
  listen: (): void => ipcRenderer.send('desk:listen'),
  stopWatching: (): void => ipcRenderer.send('desk:stop-watching'),
  /** Name a voice on the call she is listening to (kept on this computer for next time). */
  nameVoice: (id: number, name: string): void => ipcRenderer.send('desk:name-voice', Number(id), String(name).slice(0, 40)),
  look: (): void => ipcRenderer.send('desk:look'),
  lookMenu: (): void => ipcRenderer.send('desk:look-menu'),
  openNotes: (): void => ipcRenderer.send('desk:open-notes'),
  playback: (id: string, status: PlaybackStatus, duration: number): void =>
    ipcRenderer.send('desk:playback', String(id), String(status), Number(duration)),
  undoSend: (id: string): void => ipcRenderer.send('desk:undo-send', String(id)),
  answerAsk: (id: string, answer: string): void => ipcRenderer.send('desk:answer-ask', String(id), String(answer)),
  dismissAsk: (id: string): void => ipcRenderer.send('desk:dismiss-ask', String(id)),
  toggleVoice: (): void => ipcRenderer.send('desk:voice'),
  openModules: (): void => ipcRenderer.send('desk:open-modules'),
  moduleAction: (command: ModuleOverlayCommand): void => ipcRenderer.send('desk:module-action', command),
  hide: (): void => ipcRenderer.send('desk:hide'),
  signIn: (): void => ipcRenderer.send('desk:sign-in'),
  onEvent: (handler: (event: OverlayEvent) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: OverlayEvent): void => handler(payload);
    ipcRenderer.on('desk:event', listener);
    return () => {
      ipcRenderer.removeListener('desk:event', listener);
    };
  },
};

contextBridge.exposeInMainWorld('desk', bridge);
