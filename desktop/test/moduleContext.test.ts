import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RANK } from '../shared/context.ts';
import type { ModuleOverlayView } from '../src/lib/ipc';
import { formatModuleAskNote, looksLikeModuleQuestion, moduleContextSection } from '../src/main/moduleContext';

const base: ModuleOverlayView = {
  runId: 'run-1',
  revision: 3,
  title: 'Battlegrounds · One more round',
  source: 'Hearthstone',
  status: 'running',
  mode: 'active',
  muted: false,
  caption: 'Level to Tavern 3 now—you have 6 gold and a weak shop.',
  notes: ['Wrath Weaver: After you play a Demon, gain +2/+1.'],
  facts: { phase: 'recruit', tier: '2', gold: '6', levelCost: '5', hp: '30' },
  rows: {
    warband: ['Wrath Weaver 5/4', 'Mind Muck 3/2'],
    shop: ['Refreshing Anomaly 1/4', 'Pickled Slime 2/2'],
  },
  canNext: false,
  canAsk: true,
  canCorrect: true,
  adviserLabel: 'Codex',
  framesRead: 12,
};

test('returns null when no module is running or when stopped', () => {
  assert.equal(moduleContextSection(null), null);
  assert.equal(moduleContextSection({ ...base, status: 'stopped' }), null);
});

test('moduleContextSection stays slim (awareness only) and never dumps raw board rows or card notes', () => {
  const section = moduleContextSection(base);
  assert.ok(section);
  assert.equal(section.name, 'module');
  assert.equal(section.rank, RANK.following);
  assert.match(section.text, /Battlegrounds/);
  assert.match(section.text, /Adviser: Codex/);
  assert.match(section.text, /phase=recruit/);
  assert.match(section.text, /tier=2/);
  assert.match(section.text, /hp=30/);
  assert.match(section.text, /Latest adviser callout: "Level to Tavern 3 now/);
  // Raw rows and card notes belong to the connected module adviser, not core.reply.
  assert.doesNotMatch(section.text, /Wrath Weaver/);
  assert.doesNotMatch(section.text, /Refreshing Anomaly/);
  assert.match(section.text, /warband: 2, shop: 2/);
});

test('looksLikeModuleQuestion detects live game strategy and game check-in questions and ignores casual banter', () => {
  assert.equal(looksLikeModuleQuestion('Should I level?', base), true);
  assert.equal(looksLikeModuleQuestion('Which card should I pick here?', base), true);
  assert.equal(looksLikeModuleQuestion("What's the play this turn?", base), true);
  assert.equal(looksLikeModuleQuestion('Who looks ahead right now?', base), true);
  assert.equal(looksLikeModuleQuestion('Can you see my board?', base), true);
  assert.equal(looksLikeModuleQuestion('How do you feel about the game?', base), true);
  assert.equal(looksLikeModuleQuestion("How's the game going?", base), true);
  assert.equal(looksLikeModuleQuestion('How am I doing?', base), true);
  assert.equal(looksLikeModuleQuestion('What do you think of this match?', base), true);
  assert.equal(looksLikeModuleQuestion('Hey how are you doing today?', base), false);
  assert.equal(looksLikeModuleQuestion('Tell me a funny story', base), false);
  assert.equal(looksLikeModuleQuestion('Should I level?', null), false);
  assert.equal(looksLikeModuleQuestion('Should I level?', { ...base, status: 'stopped' }), false);
});

test('formatModuleAskNote relays adviser answers cleanly and handles no-board/unavailable states', () => {
  const answered = formatModuleAskNote('Should I level?', {
    status: 'answered',
    answer: 'Level to Tavern 3 now—you have 6 gold and a weak shop.',
    adviser: 'Codex',
  });
  assert.match(answered, /Active module coach \(Codex\)/);
  assert.match(answered, /Level to Tavern 3 now/);
  assert.match(answered, /Do not contradict it/);

  const noBoard = formatModuleAskNote('Should I level?', {
    status: 'no-board',
    reason: 'In menu, hero select, or lobby — waiting for a Battlegrounds board.',
    adviser: 'Codex',
  });
  assert.match(noBoard, /In menu, hero select, or lobby/);
  assert.match(noBoard, /instead of guessing/);

  const unavailable = formatModuleAskNote('Should I level?', {
    status: 'unavailable',
    reason: 'The adviser did not answer in time.',
    adviser: 'Codex',
  });
  assert.match(unavailable, /did not answer in time/);
});

test('moduleContextSection and looksLikeModuleQuestion work generically for non-Battlegrounds modules', () => {
  const cooking: ModuleOverlayView = {
    ...base,
    title: 'Cooking together · Whisk and fold',
    facts: { step: '2', technique: 'folding', timerSec: '45' },
    rows: { ingredients: ['Egg whites', 'Flour'] },
    notes: [],
  };
  const section = moduleContextSection(cooking);
  assert.ok(section);
  assert.match(section.text, /step=2/);
  assert.match(section.text, /technique=folding/);
  assert.match(section.text, /timerSec=45/);
  assert.equal(looksLikeModuleQuestion('What technique are they using right now?', cooking), true);
  assert.equal(looksLikeModuleQuestion('Which ingredients are left?', cooking), true);
});
