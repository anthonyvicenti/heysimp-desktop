import assert from 'node:assert/strict';
import { test } from 'node:test';

import { quoteWindowsArg, runArgs, splitCommand, whyItFailed, withFolderOnPath } from '../../src/main/mind/localTools';
import { type AiSettings, DEFAULT_AI, FIND_AGAIN_MS, Providers, readAiSettings, REST_MS } from '../../src/main/mind/providers';
import type { Local, LocalTool } from '../../src/main/mind/localTools';

// --- their own local command, run once each ------------------------------------------------------

test('their own command: the picture where they put {image}, the prompt on stdin', () => {
  assert.deepEqual(splitCommand('ollama run "llava 7b" {image}'), ['ollama', 'run', 'llava 7b', '{image}']);
  const own = runArgs('custom', 'describe it', '/t/s.jpg', '', 'ollama run llava {image}');
  assert.deepEqual(own.args, ['run', 'llava', '/t/s.jpg']);
  assert.equal(own.stdin, 'describe it');
  // Without {image}, the prompt says where the picture is.
  assert.match(runArgs('custom', 'describe it', '/t/s.jpg', '', 'my-vision-cli --stdin').stdin, /The picture is the file \/t\/s\.jpg/);
});

test('a long prompt never goes on the command line', () => {
  const long = 'x'.repeat(50_000);
  const { args, stdin } = runArgs('custom', long, '', '/t/a.txt', 'ollama run llama3');
  assert.ok(args.join(' ').length < 500);
  assert.ok(stdin.includes(long));
});

test('why a run failed, in plain words', () => {
  const run = (stderr: string) => ({ code: 1, stdout: '', stderr, timedOut: false });
  assert.match(whyItFailed('ollama', 'custom', run('Error: Not logged in')), /isn't signed in or authorized/);
  assert.match(whyItFailed('ollama', 'custom', run('429 rate limit')), /usage limit/);
  assert.match(whyItFailed('ollama', 'custom', { ...run(''), timedOut: true }), /too long/);
});

test('a prompt with quotes and newlines survives Windows command shims', () => {
  // Quoted, then caret-escaped twice (the shim hands it through cmd.exe again); the newline is a space.
  assert.equal(quoteWindowsArg('say "hi"\nnow'), '^^^"say^^^ \\^^^"hi\\^^^"^^^ now^^^"');
});

test("the tool's own folder goes first on PATH, under the name Windows gives it", () => {
  assert.deepEqual(withFolderOnPath({ Path: 'C:\\Windows', X: '1' }, 'C:\\npm', ';'), { Path: 'C:\\npm;C:\\Windows', X: '1' });
  assert.deepEqual(withFolderOnPath({}, '/nvm/bin', ':'), { PATH: '/nvm/bin' });
});

// --- where each task runs ------------------------------------------------------------------------

function rig(settings: Partial<AiSettings>, here: Partial<Record<LocalTool, (prompt: string) => string>>) {
  const r = {
    ran: [] as string[],
    clock: 1_000_000,
    server: true,
    settings: { ...DEFAULT_AI, custom: here.custom ? 'ollama run llava {image}' : '', ...settings } as AiSettings,
  };
  const server = {
    listenJudge: async () => {
      r.ran.push('server:judge');
      return { say: 'funny', about: 'lol', mood: 'happy' };
    },
    listenNotes: async () => {
      r.ran.push('server:notes');
      return 'server notes';
    },
    listenBrief: async () => 'server brief',
    look: async () => {
      r.ran.push('server:look');
      return 'server look';
    },
  };
  const providers = new Providers({
    settings: () => r.settings,
    server: () => (r.server ? server : null),
    find: (tool): Local | null => {
      const answer = here[tool];
      if (!answer) return null;
      return {
        tool,
        name: 'ollama',
        run: async (prompt) => {
          r.ran.push(tool);
          return answer(prompt);
        },
      };
    },
    now: () => r.clock,
  });
  return { r, providers };
}

const fail = (): string => {
  throw new Error('ollama timed out');
};

const owner = { account: () => true, signal: new AbortController().signal };

test('settings as stored are made whole and legacy codex/claude choices migrate safely', () => {
  assert.deepEqual(readAiSettings(undefined), DEFAULT_AI);
  assert.deepEqual(readAiSettings({ vision: 'custom', custom: 'ollama run llava {image}' }), {
    ...DEFAULT_AI,
    vision: 'custom',
    custom: 'ollama run llava {image}',
  });
  // Legacy subscription CLI choices are no longer supported and fall back to defaults.
  assert.deepEqual(readAiSettings({ vision: 'codex', attention: 'claude', notes: 'nonsense', custom: 7 }), DEFAULT_AI);
});

test('by default call notes try their configured local command first, and attention runs on the server', async () => {
  const { r, providers } = rig({}, { custom: () => 'local notes' });
  assert.equal(await providers.notes({ lines: [{ who: 'them', text: 'hi', ago: 0 }] }), 'local notes');
  await providers.attention({ lines: [{ who: 'them', text: 'hi', ago: 0 }] }, owner);
  assert.deepEqual(r.ran, ['custom', 'server:judge']);
});

test("the server's old \"funny\" is a comment", async () => {
  const { providers } = rig({}, {});
  assert.deepEqual(await providers.attention({ lines: [] }, owner), { say: 'comment', about: 'lol', mood: 'happy', by: 'HeySimp' });
});

test('attention on their own local command reads the same answer the server would give', async () => {
  const { providers } = rig(
    { attention: 'custom' },
    { custom: (p) => (p.includes('Them: are you coming?') ? 'NUDGE: Jake asked if you are coming\nMOOD: curious' : 'NONE') },
  );
  const judged = await providers.attention({ lines: [{ who: 'them', text: 'are you coming?', ago: 2 }] }, owner);
  assert.deepEqual(judged, { say: 'nudge', about: 'Jake asked if you are coming', mood: 'curious', by: 'ollama' });
});

test('a local command that fails rests, falls back to the server for notes, and is tried again later', async () => {
  let shouldFail = true;
  const { r, providers } = rig({}, {
    custom: () => {
      if (shouldFail) return fail();
      return 'recovered local notes';
    },
  });
  assert.equal(await providers.notes({ lines: [] }), 'server notes');
  assert.equal(await providers.notes({ lines: [] }), 'server notes');
  assert.deepEqual(r.ran, ['custom', 'server:notes', 'server:notes']);
  shouldFail = false;
  r.clock += REST_MS + 1;
  r.ran = [];
  assert.equal(await providers.notes({ lines: [] }), 'recovered local notes');
  assert.deepEqual(r.ran, ['custom']);
});

test('a one-off look may fall back to the server; watching may not', async () => {
  const { r, providers } = rig({}, {});
  assert.equal((await providers.look(Buffer.from('x'), { question: 'what is this' }, true)).by, 'HeySimp');
  await assert.rejects(providers.look(Buffer.from('x'), { watching: 'watch me' }, false), /no local vision command/);
  assert.deepEqual(r.ran, ['server:look']);
  assert.equal(providers.where('vision', false), '');
});

test('a missing local command is looked for again only once a minute', async () => {
  let looked = 0;
  const providers = new Providers({
    settings: () => ({ ...DEFAULT_AI, custom: 'ollama run llava {image}' }),
    server: () => null,
    find: () => {
      looked += 1;
      return null;
    },
    now: () => clock,
  });
  let clock = 0;
  for (let i = 0; i < 50; i += 1) providers.where('vision', false);
  assert.equal(looked, 1);
  clock += FIND_AGAIN_MS + 1;
  providers.where('vision', false);
  assert.equal(looked, 2);
});

test('their own command runs only once they set it', async () => {
  const { r, providers } = rig({ vision: 'custom', custom: '' }, { custom: () => 'ollama saw a game' });
  await assert.rejects(providers.look(Buffer.from('x'), {}, false));
  r.settings = { ...r.settings, custom: 'ollama run llava {image}' };
  assert.deepEqual(await providers.look(Buffer.from('x'), {}, false), { text: 'ollama saw a game', by: 'ollama' });
});

test('async discovery never blocks where(), deduplicates probes, notifies onFound, and awaits in run()', async () => {
  let probes = 0;
  let notified = 0;
  const providers = new Providers({
    settings: () => ({ ...DEFAULT_AI, custom: 'ollama run llava {image}' }),
    server: () => null,
    findAsync: async (tool) => {
      probes += 1;
      await Promise.resolve();
      return tool === 'custom' ? { tool: 'custom', name: 'ollama', run: async () => 'saw a cat' } : null;
    },
    onFound: () => {
      notified += 1;
    },
  });
  assert.equal(providers.where('vision', false), '');
  assert.equal(providers.where('vision', false), '');
  assert.deepEqual(await providers.look(Buffer.from('x'), {}, false), { text: 'saw a cat', by: 'ollama' });
  assert.equal(probes, 1);
  assert.equal(notified, 1);
  assert.equal(providers.where('vision', false), 'ollama');
});

test('look() never sends account A screenshots to account B after async discovery or cancellation', async () => {
  let activeAccount = 'account-a';
  const serverLooks: string[] = [];
  let releaseProbe!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseProbe = resolve;
  });
  const providers = new Providers({
    settings: () => ({ ...DEFAULT_AI, custom: 'ollama run llava {image}' }),
    server: () => ({
      listenJudge: async () => ({ say: 'none', about: '' }),
      listenNotes: async () => '',
      listenBrief: async () => '',
      look: async () => {
        serverLooks.push(activeAccount);
        return 'leaked';
      },
    }),
    findAsync: async () => {
      await gate;
      return null;
    },
  });

  const pending = providers.look(
    Buffer.from('secret-a'),
    { question: 'what is on my screen' },
    true,
    undefined,
    () => activeAccount === 'account-a',
  );
  activeAccount = 'account-b';
  releaseProbe();
  await assert.rejects(pending, /can't run anywhere/);
  assert.deepEqual(serverLooks, [], 'account B worker must never receive account A screenshot');

  const abort = new AbortController();
  abort.abort();
  await assert.rejects(
    providers.look(Buffer.from('secret-b'), {}, true, abort.signal, () => true),
    /cancelled/,
  );
  assert.deepEqual(serverLooks, []);
});

test('account server permission does not suppress local call notes while still gating server fallback', async () => {
  let localCalls = 0;
  let serverCalls = 0;
  const providers = new Providers({
    settings: () => ({ ...DEFAULT_AI, notes: 'auto', custom: 'ollama run llama3' }),
    server: () => ({
      listenJudge: async () => ({ say: 'none', about: '' }),
      listenNotes: async () => {
        serverCalls += 1;
        return 'server notes';
      },
      listenBrief: async () => 'brief',
      look: async () => 'server look',
    }),
    find: (tool) =>
      tool === 'custom'
        ? {
            tool: 'custom',
            name: 'ollama',
            run: async () => {
              localCalls += 1;
              return 'local notes';
            },
          }
        : null,
  });

  const result = await providers.notes(
    { name: 'Tony', lines: [{ who: 'you', text: 'hi', ago: 0 }] },
    () => false,
  );
  assert.equal(result, 'local notes');
  assert.equal(localCalls, 1);
  assert.equal(serverCalls, 0);

  const providersFail = new Providers({
    settings: () => ({ ...DEFAULT_AI, notes: 'auto', custom: 'ollama run llama3' }),
    server: () => ({
      listenJudge: async () => ({ say: 'none', about: '' }),
      listenNotes: async () => {
        serverCalls += 1;
        return 'server notes';
      },
      listenBrief: async () => 'brief',
      look: async () => 'server look',
    }),
    find: (tool) =>
      tool === 'custom'
        ? {
            tool: 'custom',
            name: 'ollama',
            run: async () => {
              throw new Error('local boom');
            },
          }
        : null,
  });
  await assert.rejects(
    providersFail.notes(
      { name: 'Tony', lines: [{ who: 'you', text: 'hi', ago: 0 }] },
      () => false,
    ),
    /local boom/,
  );
  assert.equal(serverCalls, 0, 'signed-out call notes must never fall back to server');
});

test('losing ownership during discovery stops attention before either a local or server attempt', async () => {
  let run = 0;
  let server = 0;
  let present = true;
  const providers = new Providers({
    settings: () => ({ ...DEFAULT_AI, attention: 'auto', custom: 'ollama run llama3' }),
    findAsync: async (tool) => ({
      tool,
      name: 'ollama',
      run: async () => {
        run += 1;
        return 'NONE';
      },
    }),
    server: () => {
      server += 1;
      return null;
    },
  });
  const pending = providers.attention({ lines: [] }, { account: () => present, signal: owner.signal });
  present = false;
  await assert.rejects(pending);
  assert.equal(run, 0);
  assert.equal(server, 0);
});

test('losing ownership after a local failure blocks every fallback even without an abort notification', async () => {
  let present = true;
  const { providers, r } = rig({ attention: 'auto' }, {
    custom: () => {
      present = false;
      return fail();
    },
  });
  await assert.rejects(providers.attention({ lines: [] }, { account: () => present, signal: owner.signal }));
  assert.deepEqual(r.ran, ['custom']);
  // A cancellation must not put their local tool on its ten-minute failure cooldown.
  await providers.attention({ lines: [] }, owner);
  assert.deepEqual(r.ran, ['custom', 'custom', 'server:judge']);
});
