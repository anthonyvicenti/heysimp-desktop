import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { blankDraft, renderPersona } from '../src/lib/studio.ts';
import { Welcome } from '../src/main/welcome.ts';

function setup(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'heysimp-welcome-'));
  const calls = { accounts: 0, copies: 0, speech: 0, clipboard: true, available: true };
  const ports = {
    folder,
    push() {},
    back() {},
    modules() {},
    copy() { calls.copies++; return calls.clipboard; },
    async connect() { calls.accounts++; },
    speech: {
      async prepare() {
        calls.speech++;
        if (!calls.available) throw Error('Speech unavailable');
      },
      async transcribe() { return 'Hello'; },
      async speak() { return ''; },
      close() {},
    },
  };
  const instances: Welcome[] = [];
  function start() {
    const controller = new Welcome(ports);
    instances.push(controller);
    controller.resume();
    return controller;
  }
  t.after(() => {
    for (const instance of instances) instance.close();
    rmSync(folder, { recursive: true, force: true });
  });
  return { start, calls, binding: join(folder, 'agent', 'binding.json') };
}

test('Local Only resumes the chosen preset without opening an account or copying again', async t => {
  const { start, calls, binding } = setup(t);
  const app = start();
  assert.equal(app.view().mode, 'home');
  await app.act('copy');
  await app.choose('local');
  assert.equal(calls.copies, 0);
  assert.equal(calls.speech, 0);
  assert.equal(await app.act('copy'), true);
  await app.act('character', 'Luna', 'Gentle');
  await app.act('mute', true);
  app.close();

  const reopened = start();
  assert.equal(reopened.view().mode, 'local');
  assert.equal(reopened.view().muted, true);
  assert.equal(reopened.view().name, 'Luna');
  assert.equal(reopened.view().agent, 'waiting');
  assert.equal(existsSync(binding), true);
  assert.equal(calls.copies, 1);
  await reopened.choose('home');
  assert.equal(existsSync(binding), false);
  assert.equal(start().view().mode, 'home');
  assert.equal(calls.accounts, 0);
});

test('long local cards keep the selected look and opening across restarts without an account', async t => {
  const { start, calls } = setup(t);
  const app = start();
  await app.choose('local');
  const draft = blankDraft('Juno', 'a'.repeat(4500));
  draft.description = 'b'.repeat(6500);
  draft.firstMessage = 'Hi, I’m {{char}}!';
  draft.alternateGreetings = ['Come inside.'];
  draft.look = 'Luna';
  draft.traits = ['Curious'];
  draft.switches.initiative = true;
  app.edit(draft);
  assert.equal(app.view().personality, renderPersona(draft));
  assert.equal(app.view().greeting, 'Hi, I’m Juno!');
  assert.equal(app.view().look, 'Luna');
  assert.throws(() => app.edit({ ...draft, description: 'x'.repeat(12000), examples: 'y'.repeat(9000) }));
  assert.deepEqual(app.draft(), draft);
  app.close();
  const reopened = start();
  assert.deepEqual(reopened.draft(), draft);
  assert.equal(reopened.view().personality, renderPersona(draft));
  assert.equal(calls.accounts, 0);
});

test('a failed clipboard retry revokes the old pairing and stays on setup after restart', async t => {
  const { start, calls, binding } = setup(t);
  const app = start();
  await app.choose('local');
  assert.equal(await app.act('copy'), true);
  calls.clipboard = false;
  assert.equal(await app.act('copy'), false);
  assert.equal(existsSync(binding), false);
  assert.match(app.view().note, /clipboard/);
  app.close();
  assert.equal(start().view().copied, false);
  assert.equal(existsSync(binding), false);
});

test('voice setup can recover locally and never transcribes while unavailable', async t => {
  const { start, calls } = setup(t);
  const app = start();
  await app.choose('local');
  calls.available = false;
  await app.act('speech');
  assert.equal(app.view().speech, 'failed');
  const clip = new Float32Array([0.3]);
  assert.equal(await app.act('transcribe', clip), '');
  calls.available = true;
  await app.act('speech');
  assert.equal(await app.act('transcribe', clip), 'Hello');
  assert.equal(calls.accounts, 0);
});

test('account setup only persists once connected and ignores local setup requests', async t => {
  const { start, calls } = setup(t);
  const app = start();
  await app.choose('account');
  assert.equal(calls.accounts, 1);
  assert.equal(start().view().mode, 'home');
  await app.act('copy');
  await app.act('speech');
  app.connected();
  assert.equal(start().view().mode, 'account');
  assert.equal(calls.copies, 0);
  assert.equal(calls.speech, 0);
});
