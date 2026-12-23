/**
 * The tray's menu, made from what it shows.
 *
 * Everything in the menu that can change is in TrayState, and the menu is made
 * from that and nothing else. So main.ts makes a new menu only when the state
 * differs from the one the menu on show was made from (it is asked to after
 * every word heard, and a menu is not cheap to make).
 */
import { isDeepStrictEqual } from 'node:util';

import type { MenuItemConstructorOptions } from 'electron';

import { type Appearance, FRAMES, SIZES } from '../lib/appearance';
import { type Choice, CHOICES, Providers, type Task } from './mind/providers';

export interface TrayState {
  appearance: Appearance;
  /** She is on the screen. */
  visible: boolean;
  signedIn: boolean;
  liveTalk: boolean;
  /** Her voice is on (false: words only). */
  voice: boolean;
  /** Listening in on a call. */
  listening: boolean;
  /** Call notes are written when listening stops. */
  notes: boolean;
  /** Where the looks run while she watches the screen ("Codex"); null when she is not watching. */
  watching: string | null;
  /** How many people's voices they have named. */
  savedVoices: number;
  /** "Her AI": what each task is set to, and where it would run now ('' when nowhere). */
  ai: { task: Task; choice: Choice; where: string }[];
  /** Their own command for her AI, '' when not set. */
  custom: string;
}

/** What the menu's items do. */
export interface TrayActs {
  settings?(): void;
  modules?(): void;
  providers?(): void;
  studio?(): void;
  setAppearance(next: Appearance): void;
  models(): void;
  showHer(): void;
  hideHer(): void;
  typeToHer(): void;
  toggleLiveTalk(): void;
  toggleVoice(): void;
  toggleListen(): void;
  toggleNotes(): void;
  openNotes(): void;
  look(): void;
  startWatching?(): void;
  stopWatching(): void;
  setAi(task: Task, choice: Choice): void;
  /** Opens the settings file for their own command. */
  ownCommand(): void;
  /** On a call: the next thing said is for her. */
  talkToHer(): void;
  forgetVoices(): void;
  website(): void;
  signIn(): void;
  signOut(): void;
  quit(): void;
  /**
   * Runs the click of an item with a tick (a checkbox, a radio choice). The
   * menu changes the tick by itself on a click, whatever comes of it, so
   * afterwards it may not show its state any more and is made again.
   */
  ticked(act: () => void): void;
}

const TASK_LABELS: Record<Task, string> = {
  vision: 'Looking at your screen',
  attention: 'Deciding when to speak up',
  notes: 'Call notes and memories',
};

/** The menu on show was made from `shown`: does `now` need another? */
export function sameTray(shown: TrayState | null, now: TrayState): boolean {
  return shown !== null && isDeepStrictEqual(shown, now);
}

/** "Her AI": where each task runs. */
function aiMenu(state: TrayState, acts: TrayActs): MenuItemConstructorOptions[] {
  const tasks: MenuItemConstructorOptions[] = state.ai.map(({ task, choice: chosen, where }) => ({
    label: `${TASK_LABELS[task]}${where ? ` (now: ${where})` : ''}`,
    submenu: CHOICES.map((choice) => ({
      label: Providers.label(choice, state.custom),
      type: 'radio' as const,
      checked: chosen === choice,
      enabled: choice !== 'custom' || state.custom.trim() !== '',
      click: () => acts.ticked(() => acts.setAi(task, choice)),
    })),
  }));
  return [
    ...tasks,
    { type: 'separator' },
    { label: 'Set your own command… (opens the settings file)', click: () => acts.ownCommand() },
  ];
}

export function trayToolTip(state: TrayState): string {
  return state.signedIn ? 'HeySimp' : 'HeySimp: not signed in';
}

/** Native popup from the name on the overlay. A name is display text, never an identifier. */
export function characterMenu(
  choices: readonly { id: string; name: string }[],
  active: string | null,
  choose: (id: string) => void,
): MenuItemConstructorOptions[] {
  return choices.map(({ id, name }) => ({
    label: name.replaceAll('&', '&&'),
    type: 'checkbox',
    checked: id === active,
    click: () => choose(id),
  }));
}

function connections(acts: TrayActs): MenuItemConstructorOptions[] {
  return [
    ...(acts.studio ? [{ label: 'Character studio…', click: () => acts.studio?.() }] : []),
    ...(acts.providers ? [{ label: 'AI && voice…', click: () => acts.providers?.() }] : []),
    ...(acts.modules ? [{ label: 'Modules and stories…', click: () => acts.modules?.() }] : []),
  ];
}

/** Popup menu for the overlay's 👀 eye button: one screenshot or continuous 10s watching. */
export function lookMenu(
  watching: string | null,
  acts: { look(): void; startWatching(): void; stopWatching(): void },
): MenuItemConstructorOptions[] {
  return [
    { label: 'Screenshot (look once)', click: () => acts.look() },
    watching !== null
      ? { label: `Stop continuous watch (${watching})`, click: () => acts.stopWatching() }
      : { label: 'Continuous watch (every 10s)', click: () => acts.startWatching() },
  ];
}

/** Right-clicking the character and opening the tray offer the same choices. */
export function appearanceMenu(current: Appearance, acts: TrayActs, includeConnections = true): MenuItemConstructorOptions[] {
  const choose = (next: Appearance) => acts.ticked(() => acts.setAppearance(next));
  return [
    ...(includeConnections ? connections(acts) : []),
    { label: 'Models…', click: () => acts.models() },
    { type: 'separator' },
    { label: 'Framing', enabled: false },
    ...FRAMES.map(({ level, label }) => ({
      label, type: 'radio' as const, checked: level === current.frame,
      click: () => choose({ ...current, frame: level }),
    })),
    { type: 'separator' },
    { label: 'Size', enabled: false },
    ...SIZES.map((size) => ({
      label: `${size}%`, type: 'radio' as const, checked: size === current.size,
      click: () => choose({ ...current, size }),
    })),
  ];
}

export function simpleTrayMenu(
  state: {
    visible: boolean; mode: 'heysimp' | 'local'; voice: boolean; liveTalk: boolean; character: string;
    skydive?: { active: boolean; speak: boolean; status: string };
  },
  acts: {
    showHer(): void; hideHer(): void; openSettings(): void; toggleLiveTalk(): void; toggleVoice(): void; quit(): void;
    readCopied?(): void; openSkydive?(): void;
  },
): MenuItemConstructorOptions[] {
  const modeLabel = state.mode === 'heysimp' ? 'HeySimp' : 'Local';
  const name = (state.character || 'HeySimp').replace(/&/g, '&&');
  return [
    { label: `${name} · ${modeLabel}`, enabled: false },
    { type: 'separator' },
    { label: state.visible ? 'Hide' : 'Show', click: () => (state.visible ? acts.hideHer() : acts.showHer()) },
    { label: state.liveTalk ? 'End voice talk' : 'Voice talk', enabled: !state.skydive?.active, click: () => acts.toggleLiveTalk() },
    { label: 'Voice replies', type: 'checkbox', checked: state.voice, click: () => acts.toggleVoice() },
    ...(state.skydive ? [
      { type: 'separator' as const },
      { label: state.skydive.status, enabled: false },
      ...(state.skydive.speak ? [{
        label: 'Read copied reply', enabled: state.voice && !state.liveTalk, click: () => acts.readCopied?.(),
      }] : []),
      { label: 'Skydive settings…', click: () => acts.openSkydive?.() },
    ] : []),
    { type: 'separator' },
    { label: 'Settings…', click: () => acts.openSettings() },
    { label: 'Quit', click: () => acts.quit() },
  ];
}

export function trayMenu(state: TrayState, acts: TrayActs): MenuItemConstructorOptions[] {
  const { signedIn, savedVoices } = state;
  return [
    { label: state.visible ? 'Hide her' : 'Show her', click: () => (state.visible ? acts.hideHer() : acts.showHer()) },
    { type: 'separator' },
    { label: 'Type to her', enabled: signedIn, click: () => acts.typeToHer() },
    {
      label: state.liveTalk ? 'End live talk' : 'Live talk',
      enabled: signedIn,
      click: () => acts.toggleLiveTalk(),
    },
    {
      label: 'Her voice',
      type: 'checkbox',
      checked: state.voice,
      click: () => acts.ticked(() => acts.toggleVoice()),
    },
    { type: 'separator' },
    {
      label: 'Listen in on calls',
      type: 'checkbox',
      checked: state.listening,
      enabled: signedIn,
      click: () => acts.ticked(() => acts.toggleListen()),
    },
    {
      label: 'Write call notes when I stop listening',
      type: 'checkbox',
      checked: state.notes,
      click: () => acts.ticked(() => acts.toggleNotes()),
    },
    { label: 'Open call notes', click: () => acts.openNotes() },
    { label: 'Look at my screen', enabled: signedIn, click: () => acts.look() },
    ...(state.watching !== null
      ? [{ label: `Stop watching my screen (${state.watching})`, click: () => acts.stopWatching() }]
      : []),
    { label: 'Appearance', submenu: appearanceMenu(state.appearance, acts, false) },
    { label: 'Screen and call AI', submenu: aiMenu(state, acts) },
    { label: 'Talk to her, not the call (Ctrl+Shift+J)', enabled: signedIn, click: () => acts.talkToHer() },
    {
      label: savedVoices ? `Forget the ${savedVoices} voice${savedVoices === 1 ? '' : 's'} I named` : 'No voices named yet',
      enabled: savedVoices > 0,
      click: () => acts.forgetVoices(),
    },
    { type: 'separator' },
    ...connections(acts),
    { label: 'Characters and settings (website)', click: () => acts.website() },
    signedIn ? { label: 'Sign out', click: () => acts.signOut() } : { label: 'Sign in…', click: () => acts.signIn() },
    { label: 'Quit', click: () => acts.quit() },
  ];
}
