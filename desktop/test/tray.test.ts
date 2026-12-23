import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { MenuItemConstructorOptions } from 'electron';

import { appearanceMenu, characterMenu, lookMenu, sameTray, simpleTrayMenu, type TrayActs, trayMenu, type TrayState, trayToolTip } from '../src/main/tray';

const STATE: TrayState = {
  appearance: { frame: 'full', size: 100 },
  visible: true,
  signedIn: true,
  liveTalk: false,
  voice: true,
  listening: false,
  notes: true,
  watching: null,
  savedVoices: 0,
  ai: [
    { task: 'vision', choice: 'auto', where: 'ollama' },
    { task: 'attention', choice: 'server', where: 'HeySimp' },
    { task: 'notes', choice: 'auto', where: '' },
  ],
  custom: '',
};

/** Acts that write down what was done. */
function acts(): { done: string[]; acts: TrayActs } {
  const done: string[] = [];
  const act = (name: string) => () => void done.push(name);
  return {
    done,
    acts: {
      setAppearance: ({ frame, size }) => void done.push(`show ${frame} ${size}`),
      models: act('models'),
      showHer: act('show'),
      hideHer: act('hide'),
      typeToHer: act('type'),
      toggleLiveTalk: act('live talk'),
      toggleVoice: act('voice'),
      toggleListen: act('listen'),
      toggleNotes: act('notes'),
      openNotes: act('open notes'),
      look: act('look'),
      stopWatching: act('stop watching'),
      setAi: (task, choice) => void done.push(`ai ${task} ${choice}`),
      ownCommand: act('own command'),
      talkToHer: act('talk to her'),
      forgetVoices: act('forget voices'),
      website: act('website'),
      signIn: act('sign in'),
      signOut: act('sign out'),
      quit: act('quit'),
      ticked: (run) => {
        done.push('ticked');
        run();
        done.push('made again if need be');
      },
    },
  };
}

/** The menu as someone reads it: each item's words, with its tick and whether it can be clicked. */
function read(items: MenuItemConstructorOptions[], indent = ''): string[] {
  return items.flatMap((item) => {
    if (item.type === 'separator') return [`${indent}---`];
    const tick = item.type === 'checkbox' ? (item.checked ? '[x] ' : '[ ] ') : item.type === 'radio' ? (item.checked ? '(o) ' : '( ) ') : '';
    const line = `${indent}${tick}${item.label}${item.enabled === false ? ' (off)' : ''}`;
    return [line, ...(Array.isArray(item.submenu) ? read(item.submenu, `${indent}  `) : [])];
  });
}

function click(items: MenuItemConstructorOptions[], label: string): void {
  const item = items.find((i) => i.label === label);
  assert.ok(item?.click, `no item "${label}"`);
  (item.click as () => void)();
}

test('the overlay menu checks and selects by id even when names match or contain a menu mnemonic', () => {
  const picked: string[] = [];
  const choices = [{ id: 'mine', name: 'A & B' }, { id: 'other', name: 'A & B' }, { id: 'preset:tohru', name: 'Tohru' }];
  const menu = characterMenu(choices, 'other', (id) => picked.push(id));
  assert.deepEqual(read(menu), ['[ ] A && B', '[x] A && B', '[ ] Tohru']);
  click(menu, 'A && B');
  click(menu, 'Tohru');
  assert.deepEqual(picked, ['mine', 'preset:tohru']);
});

// --- when the menu is made again -----------------------------------------------------------------------

test('the same state again is the same menu: it is not made again', () => {
  assert.equal(sameTray(STATE, { ...STATE, ai: STATE.ai.map((a) => ({ ...a })) }), true);
});

test('with no menu made yet, one is made', () => {
  assert.equal(sameTray(null, STATE), false);
});

test('anything the menu shows changing makes it again', () => {
  const changes: Partial<TrayState>[] = [
    { appearance: { frame: 'half', size: 100 } },
    { appearance: { frame: 'full', size: 50 } },
    { visible: false },
    { signedIn: false },
    { liveTalk: true },
    { voice: false },
    { listening: true },
    { notes: false },
    { watching: 'ollama' },
    { savedVoices: 2 },
    { custom: 'ollama run llava {image}' },
    { ai: [{ task: 'vision', choice: 'custom', where: 'ollama' }, STATE.ai[1]!, STATE.ai[2]!] },
    { ai: [{ task: 'vision', choice: 'auto', where: 'HeySimp' }, STATE.ai[1]!, STATE.ai[2]!] },
  ];
  for (const change of changes) {
    const now = { ...STATE, ...change };
    assert.equal(sameTray(STATE, now), false, JSON.stringify(change));
    // And each of them does show: the menu or its tooltip reads differently.
    assert.notDeepEqual([trayToolTip(now), ...read(trayMenu(now, acts().acts))], [trayToolTip(STATE), ...read(trayMenu(STATE, acts().acts))], JSON.stringify(change));
  }
});

test('where the watching looks run is told from not watching at all', () => {
  assert.equal(sameTray({ ...STATE, watching: '' }, { ...STATE, watching: null }), false);
});

// --- what the menu says ---------------------------------------------------------------------------------

test('the menu, signed in and at rest', () => {
  assert.equal(trayToolTip(STATE), 'HeySimp');
  assert.deepEqual(read(trayMenu(STATE, acts().acts)), [
    'Hide her',
    '---',
    'Type to her',
    'Live talk',
    '[x] Her voice',
    '---',
    '[ ] Listen in on calls',
    '[x] Write call notes when I stop listening',
    'Open call notes',
    'Look at my screen',
    'Appearance',
    '  Models…',
    '  ---',
    '  Framing (off)',
    '  (o) Full body',
    '  ( ) Waist up',
    '  ( ) Head only',
    '  ---',
    '  Size (off)',
    '  ( ) 50%',
    '  ( ) 75%',
    '  (o) 100%',
    '  ( ) 125%',
    '  ( ) 150%',
    'Screen and call AI',
    '  Looking at your screen (now: ollama)',
    '    (o) Automatic (your own AI first)',
    '    ( ) Your own command (not set) (off)',
    '    ( ) HeySimp (counts toward your daily limit)',
    '  Deciding when to speak up (now: HeySimp)',
    '    ( ) Automatic (your own AI first)',
    '    ( ) Your own command (not set) (off)',
    '    (o) HeySimp (counts toward your daily limit)',
    '  Call notes and memories',
    '    (o) Automatic (your own AI first)',
    '    ( ) Your own command (not set) (off)',
    '    ( ) HeySimp (counts toward your daily limit)',
    '  ---',
    '  Set your own command… (opens the settings file)',
    'Talk to her, not the call (Ctrl+Shift+J)',
    'No voices named yet (off)',
    '---',
    'Characters and settings (website)',
    'Sign out',
    'Quit',
  ]);
});

test('the menu in the middle of everything: hidden, talking, listening in, watching, with voices named and their own command', () => {
  const busy: TrayState = {
    ...STATE,
    visible: false,
    liveTalk: true,
    voice: false,
    listening: true,
    notes: false,
    watching: 'Claude Code',
    savedVoices: 3,
    ai: [
      { task: 'vision', choice: 'custom', where: 'Your command' },
      { task: 'attention', choice: 'server', where: 'HeySimp' },
      { task: 'notes', choice: 'auto', where: 'Codex' },
    ],
    custom: 'ollama run llava {image}',
  };
  const lines = read(trayMenu(busy, acts().acts));
  assert.deepEqual(lines.slice(0, 11), [
    'Show her',
    '---',
    'Type to her',
    'End live talk',
    '[ ] Her voice',
    '---',
    '[x] Listen in on calls',
    '[ ] Write call notes when I stop listening',
    'Open call notes',
    'Look at my screen',
    'Stop watching my screen (Claude Code)',
  ]);
  assert.ok(lines.includes('    (o) Your command: ollama run llava {image}'));
  assert.ok(lines.includes('Forget the 3 voices I named'));
  assert.ok(read(trayMenu({ ...busy, savedVoices: 1 }, acts().acts)).includes('Forget the 1 voice I named'));
});

test('signed out: what needs an account is off, and the menu offers signing in', () => {
  const out = { ...STATE, signedIn: false };
  assert.equal(trayToolTip(out), 'HeySimp: not signed in');
  const lines = read(trayMenu(out, acts().acts));
  for (const off of ['Type to her (off)', 'Live talk (off)', '[ ] Listen in on calls (off)', 'Look at my screen (off)', 'Talk to her, not the call (Ctrl+Shift+J) (off)']) {
    assert.ok(lines.includes(off), off);
  }
  assert.ok(lines.includes('Sign in…'));
  assert.equal(lines.includes('Sign out'), false);
});

// --- what the items do ----------------------------------------------------------------------------------

test('the first item hides her when she is on the screen and shows her when she is not', () => {
  const shown = acts();
  click(trayMenu(STATE, shown.acts), 'Hide her');
  assert.deepEqual(shown.done, ['hide']);
  const hidden = acts();
  click(trayMenu({ ...STATE, visible: false }, hidden.acts), 'Show her');
  assert.deepEqual(hidden.done, ['show']);
});

test('plain items do their one thing', () => {
  const a = acts();
  const menu = trayMenu({ ...STATE, watching: 'Codex', savedVoices: 1 }, a.acts);
  for (const label of [
    'Type to her',
    'Live talk',
    'Open call notes',
    'Look at my screen',
    'Stop watching my screen (Codex)',
    'Talk to her, not the call (Ctrl+Shift+J)',
    'Forget the 1 voice I named',
    'Characters and settings (website)',
    'Sign out',
    'Quit',
  ]) {
    click(menu, label);
  }
  assert.deepEqual(a.done, ['type', 'live talk', 'open notes', 'look', 'stop watching', 'talk to her', 'forget voices', 'website', 'sign out', 'quit']);
});

test('every item with a tick is clicked through `ticked`, so the menu is made again whatever came of the click', () => {
  const a = acts();
  const menu = trayMenu(STATE, a.acts);
  const ticks = (items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] =>
    items.flatMap((item) => [...(item.type === 'checkbox' || item.type === 'radio' ? [item] : []), ...(Array.isArray(item.submenu) ? ticks(item.submenu) : [])]);
  const ticked = ticks(menu);
  // Three checkboxes, three cameras, five sizes and three choices for each of her three tasks.
  assert.equal(ticked.length, 3 + 3 + 5 + 3 * 3);
  for (const item of ticked) {
    a.done.length = 0;
    (item.click as () => void)();
    assert.equal(a.done.length, 3, String(item.label));
    assert.equal(a.done[0], 'ticked');
    assert.equal(a.done[2], 'made again if need be');
  }
  click(menu, 'Her voice');
  click(menu, 'Listen in on calls');
  click(menu, 'Write call notes when I stop listening');
  assert.deepEqual(a.done.filter((d) => !/ticked|made again/.test(d)).slice(-3), ['voice', 'listen', 'notes']);
});

test('both menus expose studio and providers', () => {
  const a = acts();
  const connections: TrayActs = {
    ...a.acts,
    studio: () => { a.done.push('studio'); },
    providers: () => { a.done.push('providers'); },
  };
  for (const menu of [trayMenu(STATE, connections), appearanceMenu(STATE.appearance, connections)]) {
    click(menu, 'Character studio…');
    click(menu, 'AI && voice…');
  }
  assert.deepEqual(a.done, ['studio', 'providers', 'studio', 'providers']);
});

test('the appearance menu changes framing and size independently', () => {
  const a = acts();
  const menu = appearanceMenu({ frame: 'half', size: 75 }, a.acts);
  assert.deepEqual(menu.filter((item) => item.checked).map((item) => item.label), ['Waist up', '75%']);
  click(menu, 'Models…');
  assert.deepEqual(a.done, ['models']);
  click(menu, 'Head only');
  click(menu, '150%');
  assert.deepEqual(a.done.filter((item) => item.startsWith('show ')), ['show face 75', 'show half 150']);
});

test('choosing where a task runs sets that task to that choice', () => {
  const a = acts();
  const ai = trayMenu(STATE, a.acts).find((item) => item.label === 'Screen and call AI')!.submenu as MenuItemConstructorOptions[];
  const vision = ai[0]!.submenu as MenuItemConstructorOptions[];
  click(vision, 'HeySimp (counts toward your daily limit)');
  click(ai, 'Set your own command… (opens the settings file)');
  assert.deepEqual(a.done, ['ticked', 'ai vision server', 'made again if need be', 'own command']);
});

test('the eye button menu offers screenshot and continuous watch, or stop while watching', () => {
  const done: string[] = [];
  const handlers = {
    look: () => void done.push('look'),
    startWatching: () => void done.push('start'),
    stopWatching: () => void done.push('stop'),
  };
  const idle = lookMenu(null, handlers);
  assert.deepEqual(read(idle), ['Screenshot (look once)', 'Continuous watch (every 10s)']);
  click(idle, 'Screenshot (look once)');
  click(idle, 'Continuous watch (every 10s)');

  const active = lookMenu('HeySimp', handlers);
  assert.deepEqual(read(active), ['Screenshot (look once)', 'Stop continuous watch (HeySimp)']);
  click(active, 'Stop continuous watch (HeySimp)');

  assert.deepEqual(done, ['look', 'start', 'stop']);
});

test('simpleTrayMenu offers concise Show/Hide, Voice talk, Voice replies, Settings, and Quit', () => {
  const done: string[] = [];
  const handlers = {
    showHer: () => void done.push('show'),
    hideHer: () => void done.push('hide'),
    openSettings: () => void done.push('settings'),
    toggleLiveTalk: () => void done.push('talk'),
    toggleVoice: () => void done.push('voice'),
    quit: () => void done.push('quit'),
  };
  const local = simpleTrayMenu(
    { visible: true, mode: 'local', voice: true, liveTalk: false, character: 'Alya & Friends' },
    handlers,
  );
  assert.deepEqual(read(local), [
    'Alya && Friends · Local (off)',
    '---',
    'Hide',
    'Voice talk',
    '[x] Voice replies',
    '---',
    'Settings…',
    'Quit',
  ]);
  click(local, 'Hide');
  click(local, 'Voice talk');
  click(local, 'Voice replies');
  click(local, 'Settings…');
  click(local, 'Quit');

  const cloudHidden = simpleTrayMenu(
    { visible: false, mode: 'heysimp', voice: false, liveTalk: true, character: 'Amber' },
    handlers,
  );
  assert.deepEqual(read(cloudHidden), [
    'Amber · HeySimp (off)',
    '---',
    'Show',
    'End voice talk',
    '[ ] Voice replies',
    '---',
    'Settings…',
    'Quit',
  ]);
  click(cloudHidden, 'Show');
  assert.deepEqual(done, ['hide', 'talk', 'voice', 'settings', 'quit', 'show']);

  const follow = { active: true, speak: false, status: 'Following Skydive.' };
  const state = { visible: true, mode: 'local' as const, voice: true, liveTalk: false, character: 'Ayaka', skydive: follow };
  const silent = read(simpleTrayMenu(state, handlers));
  assert.ok(silent.includes('Voice talk (off)'));
  assert.ok(!silent.includes('Read copied reply'));
  const enabled = { ...state, skydive: { ...follow, speak: true } };
  const spoken = simpleTrayMenu(enabled, {
    ...handlers,
    readCopied: () => void done.push('read'),
    openSkydive: () => void done.push('skydive'),
  });
  assert.ok(read(spoken).includes('Read copied reply'));
  assert.ok(read(simpleTrayMenu({ ...enabled, voice: false }, handlers)).includes('Read copied reply (off)'));
  click(spoken, 'Read copied reply');
  click(spoken, 'Skydive settings…');
  assert.deepEqual(done.slice(-2), ['read', 'skydive']);
});
