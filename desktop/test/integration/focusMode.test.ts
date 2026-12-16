import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ChatMessage } from '../../shared/index.ts';
import type { ModuleOverlayView } from '../../src/lib/ipc';
import {
  buildDeterministicMatchSummary,
  FocusSession,
  parseEmotionPrefix,
  splitFocusSentences,
} from '../../src/main/focusMode';

function modState(overrides: Partial<ModuleOverlayView> = {}): ModuleOverlayView {
  return {
    runId: 'run-1',
    revision: 1,
    title: 'Battlegrounds',
    source: 'Hearthstone · Game Log (Power.log)',
    status: 'running',
    mode: 'active',
    muted: false,
    caption: '',
    notes: ['Rival tiers seen: Tier 2', 'Brann Bronzebeard: Battlecries trigger twice.'],
    facts: { phase: 'recruit', turn: '5', tier: '3', gold: '7', hp: '32', players: '7' },
    rows: {
      warband: ['Brann Bronzebeard 2/4', 'Rockpool Hunter 4/5'],
      shop: ['Murloc Warleader 3/3', 'Alleycat 1/1'],
    },
    canNext: false,
    canAsk: true,
    canCorrect: true,
    adviserLabel: 'Codex',
    hasExternalAdviser: true,
    ...overrides,
  };
}

test('parseEmotionPrefix extracts valid emotions and aliases while keeping plain text intact', () => {
  assert.deepEqual(parseEmotionPrefix('[excited] Level to 3 right now!'), {
    text: 'Level to 3 right now!',
    emotion: 'excited',
  });
  assert.deepEqual(parseEmotionPrefix('[thinking] Maybe freeze the Brann.'), {
    text: 'Maybe freeze the Brann.',
    emotion: 'curious',
  });
  assert.deepEqual(parseEmotionPrefix('[worried] We are at 8 HP.'), {
    text: 'We are at 8 HP.',
    emotion: 'concerned',
  });
  assert.deepEqual(parseEmotionPrefix('Buy Rockpool Hunter.'), {
    text: 'Buy Rockpool Hunter.',
    emotion: 'neutral',
  });
  assert.deepEqual(parseEmotionPrefix('[notamood] Keep brackets'), {
    text: '[notamood] Keep brackets',
    emotion: 'neutral',
  });
});

test('splitFocusSentences splits multi-sentence Focus Mode answers cleanly', () => {
  assert.deepEqual(splitFocusSentences('Level to 2 here. Hold the pair! What do you think?'), [
    'Level to 2 here.',
    'Hold the pair!',
    'What do you think?',
  ]);
});

test('FocusSession auto-enters Focus Mode, pauses continuous watch, and routes directly to Codex', async () => {
  let entered = 0;
  let exited = 0;
  const asked: string[] = [];
  let fallbackCalls = 0;
  const focus = new FocusSession({
    askModule: async (msg) => {
      asked.push(msg);
      return { status: 'answered', answer: '[playful] Grab Murloc Warleader to buff your board!' };
    },
    summarizeMatch: async () => '',
    setLastMatchSummary: () => undefined,
    fallbackChat: async () => {
      fallbackCalls += 1;
      return 'should not be called';
    },
    persona: () => ({ name: 'Alya', personality: 'Playful', speakingStyle: 'Concise', userName: 'Anthony' }),
    saveEpisode: async () => undefined,
    onEnterFocus: () => { entered += 1; },
    onExitFocus: () => { exited += 1; },
  });

  assert.equal(focus.active, false);
  focus.onModuleState(modState());
  assert.equal(focus.active, true);
  assert.equal(entered, 1);

  const reply = await focus.reply('Should I buy the Warleader?');
  assert.deepEqual(asked, ['Should I buy the Warleader?']);
  assert.equal(fallbackCalls, 0);
  assert.deepEqual(reply, { text: 'Grab Murloc Warleader to buff your board!', emotion: 'playful' });

  // Live Talk adapter yields sentences without saving general chat history.
  const stream = focus.asLiveTalkReply('What about Alleycat?');
  assert.ok(stream);
  const yielded: string[] = [];
  for await (const sentence of stream!) {
    yielded.push(`${sentence.emotion}:${sentence.text}`);
  }
  const done = await stream!.done;
  assert.equal(done.answer, null);
  assert.deepEqual(yielded, ['playful:Grab Murloc Warleader to buff your board!']);

  focus.onModuleState(null);
  assert.equal(focus.active, false);
  assert.equal(exited, 1);
});

test('FocusSession without external adviser uses match-only fallbackChat with Board & notes', async () => {
  const sentMessages: ChatMessage[][] = [];
  const focus = new FocusSession({
    askModule: async () => ({ status: 'no-board' }),
    summarizeMatch: async () => '',
    setLastMatchSummary: () => undefined,
    fallbackChat: async (messages) => {
      sentMessages.push([...messages]);
      return '[curious] Your notes mention Brann doubles Battlecries — grab Rockpool!';
    },
    persona: () => ({ name: 'Alya', personality: 'Sharp', speakingStyle: 'Short lines', userName: 'Anthony' }),
    saveEpisode: async () => undefined,
  });

  focus.onModuleState(modState({ hasExternalAdviser: false, adviserLabel: 'Offline reader' }));
  focus.recordCallout('[happy] Buy Brann this turn.');
  const reply = await focus.reply('What is in the notes?');
  assert.equal(sentMessages.length, 1);
  const system = sentMessages[0]![0]!.content;
  assert.match(system, /Activity Focus Mode/);
  assert.match(system, /Brann Bronzebeard: Battlecries trigger twice/);
  assert.match(system, /Buy Brann this turn/);
  assert.deepEqual(reply, {
    text: 'Your notes mention Brann doubles Battlecries — grab Rockpool!',
    emotion: 'curious',
  });
});

test('FocusSession saves adviser session summary on roundEnded, resets for next round, and falls back deterministically', async () => {
  const episodes: string[] = [];
  const lastSummaries: string[] = [];
  let summarizeReturn = 'Played Shudderwock Murlocs and finished 2nd after tripling Brann on Turn 8.';
  const focus = new FocusSession({
    askModule: async () => ({ status: 'answered', answer: 'ok' }),
    summarizeMatch: async () => summarizeReturn,
    setLastMatchSummary: (s) => lastSummaries.push(s),
    fallbackChat: async () => null,
    persona: () => ({ name: 'Alya' }),
    saveEpisode: async (summary) => { episodes.push(summary); },
  });

  focus.onModuleState(modState());
  focus.recordCallout('Triple Brann next turn.');
  // A field named phase='end' alone does NOT end the round unless the module declared roundEnd (roundEnded: true).
  focus.onModuleState(modState({ facts: { phase: 'end', turn: '11', tier: '5', hp: '0', players: '2' }, roundEnded: false }));
  await new Promise((r) => setImmediate(r));
  assert.equal(episodes.length, 0);

  // Round 1 ends via manifest-driven roundEnded
  focus.onModuleState(modState({ facts: { phase: 'end', turn: '11', tier: '5', hp: '0', players: '2' }, roundEnded: true }));
  await new Promise((r) => setImmediate(r));
  assert.equal(focus.active, true);
  assert.equal(episodes.length, 1);
  assert.match(episodes[0]!, /^\[Battlegrounds session\] Played Shudderwock Murlocs/);
  assert.equal(lastSummaries.at(-1), summarizeReturn);

  // Round 2 starts, then ends with adviser offline -> deterministic fallback summary
  summarizeReturn = '';
  focus.onModuleState(modState({ facts: { phase: 'recruit', turn: '2', tier: '1', gold: '4', hp: '30', players: '8' }, roundEnded: false }));
  focus.onModuleState(modState({ facts: { phase: 'end', turn: '9', tier: '4', hp: '0', players: '4' }, roundEnded: true }));
  await new Promise((r) => setImmediate(r));
  assert.equal(episodes.length, 2);
  assert.match(episodes[1]!, /^\[Battlegrounds session\] Session: Battlegrounds/);
  assert.match(episodes[1]!, /Brann Bronzebeard 2\/4/);
  assert.ok(buildDeterministicMatchSummary(modState(), ['Nice play']).includes('Nice play'));
});

test('buildDeterministicMatchSummary uses manifest factOrder and factLabels for any module', () => {
  const league = modState({
    title: 'League Coach',
    facts: { status: 'finished', kda: '8/2/5', cs: '185', gold: '11200' },
    factOrder: ['kda', 'cs', 'gold', 'status'],
    factLabels: { kda: 'KDA', cs: 'CS', gold: 'Gold' },
    rows: { items: ['Infinity Edge', 'Phantom Dancer'] },
  });
  const summary = buildDeterministicMatchSummary(league, ['Take Baron after bot push.']);
  assert.match(summary, /^Session: League Coach \(KDA 8\/2\/5, CS 185, Gold 11200, status finished\)\./);
  assert.match(summary, /Final items: Infinity Edge, Phantom Dancer\./);
  assert.match(summary, /Take Baron after bot push\./);
});

test('FocusSession in offline mode never calls remote fallbackChat or saveEpisode', async () => {
  let fallbackCalls = 0;
  let episodeCalls = 0;
  const asked: string[] = [];
  const localSummaries: string[] = [];
  const focus = new FocusSession({
    askModule: async (msg) => {
      asked.push(msg);
      return { status: 'answered', answer: 'Local offline answer.' };
    },
    summarizeMatch: async () => '',
    setLastMatchSummary: (s) => localSummaries.push(s),
    fallbackChat: async () => {
      fallbackCalls += 1;
      return 'Should never touch remote Worker';
    },
    persona: () => ({ name: 'Alya', personality: 'Warm', userName: 'Anthony' }),
    saveEpisode: async () => {
      episodeCalls += 1;
    },
  });

  focus.onModuleState(modState({
    title: 'Cooking together',
    hasExternalAdviser: false,
    offline: true,
    adviserLabel: 'Offline reader',
    facts: { phase: 'prep', step: '2' },
    rows: {},
  }));
  const reply = await focus.reply('What step is next?');
  assert.deepEqual(asked, ['What step is next?']);
  assert.equal(fallbackCalls, 0);
  assert.deepEqual(reply, { text: 'Local offline answer.', emotion: 'neutral' });
  const liveReply = focus.asLiveTalkReply('What step is next?');
  assert.equal(liveReply?.offline, true);

  focus.onModuleState(modState({
    title: 'Cooking together',
    hasExternalAdviser: false,
    offline: true,
    facts: { phase: 'end', step: '5' },
    roundEnded: true,
    rows: {},
  }));
  await new Promise((r) => setImmediate(r));
  assert.equal(episodeCalls, 0);
  // Offline summaries stay strictly inside FocusSession and are never pushed to shared host adviser context.
  assert.deepEqual(localSummaries, []);
  assert.match(focus.summary, /^Session: Cooking together/);
});
