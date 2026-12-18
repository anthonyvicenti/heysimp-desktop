import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync, linkSync, mkdtempSync, readdirSync, readFileSync, rmSync,
  symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { openLocalAgent, type LocalAgentView } from '../src/main/localAgent.ts';

function fixture(t: TestContext, options: Omit<Parameters<typeof openLocalAgent>[0], 'root'> = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] });
  const root = mkdtempSync(join(tmpdir(), "HeySimp's $local mailbox "));
  const agent = openLocalAgent({ root, ...options });
  const room = join(root, readdirSync(root).find(file => file.startsWith('room-'))!);
  const request = join(room, 'request.json');
  const response = join(room, 'reply.json');
  const tick = () => t.mock.timers.tick(200);
  function read(): Record<string, unknown> {
    return JSON.parse(readFileSync(request, 'utf8'));
  }
  function respond(data: object): void {
    // PowerShell 5.1 writes a BOM with -Encoding UTF8.
    writeFileSync(response, '\ufeff' + JSON.stringify(data));
    tick();
  }
  t.after(() => {
    agent.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, room, request, response, read, respond, tick, agent };
}

test('the copied wait works with spaces and quotes, then a local agent pairs and responds in character', async t => {
  let preparations = 0;
  const views: LocalAgentView[] = [];
  const { agent, read, request, response, respond, root } = fixture(t, {
    character: { name: 'Em', personality: 'Friendly.' },
    setupSpeech: async () => { preparations++; },
    changed: view => views.push(view),
  });
  assert.equal(agent.view().status, 'waiting');
  await assert.rejects(agent.reply('before setup'), /Connect/);
  assert.equal(agent.instruction.includes('\n'), false);
  assert.ok(agent.instruction.includes(agent.instructionFile));
  assert.equal(existsSync(agent.instructionFile), true);
  const windows = process.platform === 'win32';
  const guide = readFileSync(agent.instructionFile, 'utf8');
  const command = guide.split('\n').find(row => row.startsWith(windows ? '$d=' : 'd='));
  assert.ok(command);
  const output = execFileSync(windows ? 'powershell.exe' : '/bin/sh',
    windows ? ['-NoProfile', '-NonInteractive', '-Command', command] : ['-c', command],
    { encoding: 'utf8', timeout: 10_000 });
  const setup = read();
  assert.deepEqual(JSON.parse(output), setup);
  assert.deepEqual(setup, { type: 'setup', id: setup.id, name: 'Em', personality: 'Friendly.' });
  respond({ id: setup.id, speech: true, name: 'Ivy', personality: 'Warm and kind.' });
  assert.equal(agent.view().speech, 'preparing');
  await Promise.resolve();
  assert.equal(agent.view().speech, 'ready');
  assert.equal(preparations, 1);
  const answer = agent.reply('What do you think?');
  const chat = read();
  assert.deepEqual(chat, {
    type: 'chat', id: chat.id, name: 'Ivy', personality: 'Warm and kind.', text: 'What do you think?',
  });
  assert.notEqual(chat.id, setup.id);
  await assert.rejects(agent.reply('busy'), /Wait/);
  respond({ id: chat.id, text: '🌻 Sounds lovely!', personality: 'Calm and quiet.' });
  assert.equal(await answer, '🌻 Sounds lovely!');
  assert.equal(agent.view().personality, 'Calm and quiet.');
  assert.deepEqual(views.map(view => view.status), ['ready', 'ready', 'responding', 'ready']);
  assert.equal(existsSync(request), false);
  assert.equal(existsSync(response), false);
  assert.doesNotMatch(readFileSync(join(root, 'binding.json'), 'utf8'), /lovely|What do you think/);
});

test('partial, oversized, linked or out-of-scope data cannot pair, change settings or issue commands', async t => {
  let preparations = 0;
  const { agent, root, read, respond, response, tick } = fixture(t, {
    setupSpeech: async () => { preparations++; },
  });
  const { id } = read();
  const untouched = agent.view();
  writeFileSync(response, '{"id":');
  tick();
  writeFileSync(response, ' '.repeat(70_000) + JSON.stringify({ id, speech: true }));
  tick();
  unlinkSync(response);
  const other = join(root, 'other.json');
  writeFileSync(other, JSON.stringify({ id, speech: true }));
  linkSync(other, response);
  tick();
  unlinkSync(response);
  if (process.platform !== 'win32') {
    symlinkSync(other, response);
    tick();
    unlinkSync(response);
  }
  respond({ id: 'stale', speech: true });
  respond({ id, speech: 'true' });
  respond({ id, name: 'no\ncontrol', speech: true });
  respond({ id, personality: 'x'.repeat(1025), speech: true });
  respond({ id, speech: true, command: 'unexpected' });
  assert.equal(preparations, 0);
  assert.deepEqual(agent.view(), untouched);
  respond({ id });
  assert.equal(agent.view().speech, 'off');
  await assert.rejects(agent.reply(' '));
  await assert.rejects(agent.reply('x'.repeat(4001)));
  assert.throws(() => agent.setCharacter('x'.repeat(49), 'Ok'));
  agent.setCharacter('x'.repeat(48), '');
  assert.equal(agent.view().personality, '');
  const turn = agent.reply('ok');
  const next = read();
  respond({ id: next.id, text: 'x'.repeat(4001) });
  respond({ id: next.id, text: 'ok', speech: true });
  respond({ id: next.id, text: 'ok', run: ['unexpected'] });
  assert.equal(agent.view().status, 'responding');
  assert.equal(preparations, 0);
  respond({ id: next.id, text: 'done' });
  assert.equal(await turn, 'done');
});

test('AI Assist accepts a long draft without sending history or allowing character changes', async t => {
  const { agent, read, respond } = fixture(t);
  const original = 'a'.repeat(5000);
  agent.setCharacter('Juno', original);
  respond({ id: read().id });
  const prompt = 'x'.repeat(6000);
  const result = agent.assist(prompt, new AbortController().signal);
  const request = read();
  assert.deepEqual(request, { type: 'chat', task: 'enhance-personality', id: request.id, text: prompt });
  respond({ id: request.id, text: 'Edited', name: 'Other' });
  assert.equal(agent.view().status, 'responding');
  respond({ id: request.id, text: 'I run a bookshop.' });
  assert.equal(await result, 'I run a bookshop.');
  assert.equal(agent.view().name, 'Juno');
  assert.equal(agent.view().personality, original);
  const reply = agent.reply('Hello');
  assert.equal(read().personality, original);
  respond({ id: read().id, text: 'Welcome!' });
  assert.equal(await reply, 'Welcome!');
});

test('cancel, a preset change and timeout discard the old turn and ignore late replies', async t => {
  const { agent, read, respond, request, response } = fixture(t);
  const old = read();
  agent.setCharacter('Joy', 'Cheerful.');
  respond({ id: old.id });
  assert.equal(agent.view().status, 'waiting');
  respond({ id: read().id });
  await assert.rejects(agent.reply('never', AbortSignal.abort()), /cancelled/);
  const controller = new AbortController();
  const first = agent.reply('discard', controller.signal);
  const previous = read();
  controller.abort();
  await assert.rejects(first, /cancelled/);
  assert.equal(existsSync(request), false);
  respond({ id: previous.id, text: 'arrived after stop' });
  assert.equal(existsSync(response), false);
  const second = agent.reply('discard on change');
  agent.setCharacter('Ed', 'Sincere.');
  await assert.rejects(second, /changed/);
  const third = agent.reply('expired');
  t.mock.timers.tick(120_000);
  await assert.rejects(third, /two minutes/);
  assert.equal(existsSync(request), false);
  const last = agent.reply('current');
  const current = read();
  assert.equal(current.name, 'Ed');
  respond({ id: previous.id, text: 'late', name: 'Ghost' });
  assert.equal(agent.view().status, 'responding');
  assert.equal(agent.view().name, 'Ed');
  respond({ id: current.id, text: 'here' });
  assert.equal(await last, 'here');
});

test('normal quit preserves the pairing location, fresh setup rejects old ids, and disconnect revokes it', async t => {
  const { agent, root, room, request, response, read, respond } = fixture(t);
  const firstSetup = read();
  respond({ id: firstSetup.id, name: 'Kit', personality: 'Funny' });
  const turn = agent.reply('private');
  const firstChat = read();
  agent.close(true);
  await assert.rejects(turn, /disconnected/);
  assert.deepEqual(readdirSync(room), []);
  writeFileSync(response, JSON.stringify({ id: firstChat.id, text: 'late reply' }));
  writeFileSync(request, JSON.stringify(firstChat));
  const next = openLocalAgent({ root });
  t.after(() => next.close());
  assert.equal(next.instruction, agent.instruction);
  assert.equal(existsSync(next.instructionFile), true);
  assert.equal(next.view().name, 'Kit');
  assert.equal(existsSync(response), false);
  assert.notEqual(read().id, firstSetup.id);
  assert.equal(read().type, 'setup');
  assert.equal(read().text, undefined);
  respond({ id: firstSetup.id });
  assert.equal(next.view().status, 'waiting');
  respond({ id: read().id });
  assert.equal(next.view().status, 'ready');
  next.close();
  next.close();
  assert.equal(existsSync(room), false);
  await assert.rejects(next.reply('after close'), /Connect/);
  const fresh = openLocalAgent({ root });
  assert.notEqual(fresh.instruction, next.instruction);
  fresh.close();
});

test('a speech setup failure stays local and does not prevent a text reply', async t => {
  const { agent, read, respond } = fixture(t, {
    setupSpeech: async () => { throw new Error('private device error'); },
  });
  respond({ id: read().id, speech: true });
  await Promise.resolve();
  assert.equal(agent.view().speech, 'failed');
  assert.doesNotMatch(JSON.stringify(agent.view()), /device/);
  const answer = agent.reply('Hello');
  respond({ id: read().id, text: 'Hi' });
  assert.equal(await answer, 'Hi');
});

test('late speech completion cannot reactivate the agent or push a view after disconnect', async t => {
  let finish!: () => void;
  const setup = new Promise<void>(resolve => { finish = resolve; });
  const views: LocalAgentView[] = [];
  const { agent, read, respond } = fixture(t, {
    setupSpeech: () => setup,
    changed: view => views.push(view),
  });
  respond({ id: read().id, speech: true });
  assert.equal(agent.view().speech, 'preparing');
  agent.close();
  const closed = agent.view();
  finish();
  await Promise.resolve();
  assert.deepEqual(agent.view(), closed);
  assert.deepEqual(views.map(view => view.status), ['ready', 'closed']);
});
