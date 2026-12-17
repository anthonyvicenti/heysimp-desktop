import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';

import { MemoryStore } from '../../../engine/core/testing/memoryStore.ts';
import { addPreset, AvatarLibrary, type Core, WorkerError } from '../../shared/index.ts';

import type { Appearance } from '../../src/lib/appearance';
import { classifyHardware } from '../../src/lib/hardware';
import type { AppMode, SettingsSnapshot } from '../../src/lib/settingsModal';
import { Connections } from '../../src/main/connections';
import { LocalCompanion } from '../../src/main/localCompanion';
import { LocalLlm } from '../../src/main/localLlm';
import { encodeWavPcm16, PocketTts } from '../../src/main/pocketTts';
import { SettingsHub } from '../../src/main/settingsHub';
import { Welcome } from '../../src/main/welcome';

function setupHub(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), 'heysimp-settingshub-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  let mode: AppMode = 'local';
  let appearance: Appearance = { frame: 'full', size: 100 };
  let voiceEnabled = true;
  let localCfg = {
    backend: 'llama_server' as 'ollama' | 'llama_server' | 'compatible' | 'agent',
    tier: 'moderate_gpu' as 'no_gpu' | 'weak_gpu' | 'moderate_gpu' | 'strong_gpu',
    model: '',
    ollamaUrl: 'http://127.0.0.1:11434',
    gameFriendlySleep: true,
  };
  const pushed: SettingsSnapshot[] = [];

  const pocket = new PocketTts(path.join(root, 'models'), path.join(root, 'voices'));
  const llm = new LocalLlm(path.join(root, 'models'), {
    request: async (url) => {
      if (String(url).endsWith('/api/tags')) {
        return Response.json({ models: [{ name: 'gemma4:e4b', size: 5_000_000_000 }] });
      }
      return new Response('ok');
    },
  });
  const local = new LocalCompanion({
    folder: path.join(root, 'local'),
    replyStream: async () => 'Hi!',
  });
  const speechCalls: { text: string; name?: string }[] = [];
  const speech = {
    speak: async (text: string, _signal?: AbortSignal, name?: string) => {
      speechCalls.push({ text, name });
      return Buffer.from('RIFFfake').toString('base64');
    },
    transcribe: async () => '',
    prepare: async () => undefined,
    close: () => undefined,
    voices: async () => ['Microsoft Zira Desktop', 'Microsoft David Desktop'],
  };
  const welcome = new Welcome({
    folder: path.join(root, 'local'),
    speech,
    push: () => undefined,
    copy: () => true,
    connect: async () => undefined,
    back: () => undefined,
    modules: () => undefined,
  });
  const vault = {
    available: () => true,
    seal: (p: string) => Buffer.from(p),
    open: (b: Buffer) => b.toString(),
  };
  const connections = new Connections(root, null, vault, {
    speech,
    pocket,
    copy: () => true,
    notice: () => undefined,
    modules: () => undefined,
    welcome: () => welcome,
    character: () => local.characterName,
    canChange: () => true,
  });

  const wavSamplePath = path.join(root, 'sample.wav');
  writeFileSync(wavSamplePath, encodeWavPcm16(new Float32Array(24_000), 24_000));
  const vrmSamplePath = path.join(root, 'custom.vrm');
  writeFileSync(vrmSamplePath, Buffer.from('glTF\x02\x00\x00\x00'));

  let whisperReady = false;
  let starterCalls = 0;

  const hub = new SettingsHub({
    getMode: () => mode,
    isFirstRun: () => false,
    setMode: async (next) => { mode = next; },
    getSignIn: () => ({ signedIn: false, email: '', busy: false, note: '' }),
    signInGoogle: async () => undefined,
    signInPassword: async () => undefined,
    signInCancel: () => undefined,
    signOut: async () => undefined,
    getAppearance: () => appearance,
    setAppearance: (next) => { appearance = next; },
    getVoiceEnabled: () => voiceEnabled,
    setVoiceEnabled: (v) => { voiceEnabled = v; },
    accountCore: () => null,
    accountLibrary: () => null,
    accountCharacterId: () => null,
    accountChooseCharacter: async () => undefined,
    accountEditedCharacter: () => undefined,
    accountRefreshModel: async () => undefined,
    accountCleanup: () => null,
    localCompanion: () => local,
    ensureStarterBundle: async () => {
      starterCalls += 1;
      return { cached: false, reason: 'auth_required' };
    },
    whisperInstalled: () => whisperReady,
    prepareWhisper: async (progress) => {
      progress(0.5);
      whisperReady = true;
      progress(1);
    },
    pocketTts: () => pocket,
    localLlm: () => llm,
    probeHardware: async () => classifyHardware({
      platform: 'win32', arch: 'x64', cpuModel: 'Ryzen 7', cpuCores: 16,
      ramGb: 32, gpuName: 'NVIDIA GeForce RTX 4060', vramGb: 8, freeDiskGb: 150,
    }),
    getLocalLlmConfig: () => localCfg,
    saveLocalLlmConfig: (patch) => { localCfg = { ...localCfg, ...patch }; },
    connections: () => connections,
    systemVoices: async () => ['Microsoft Zira Desktop', 'Microsoft David Desktop'],
    modules: () => ({
      snapshot: () => ({ runningTitle: null, runningMode: null, modules: [], notice: '' }),
      open: () => undefined,
      startModule: async () => ({ runningTitle: null, runningMode: null, modules: [], notice: '' }),
      stopModule: async () => ({ runningTitle: null, runningMode: null, modules: [], notice: '' }),
      installStarter: async () => ({ runningTitle: null, runningMode: null, modules: [], notice: '' }),
      installFile: async () => ({ runningTitle: null, runningMode: null, modules: [], notice: '' }),
      installGithub: async () => ({ runningTitle: null, runningMode: null, modules: [], notice: '' }),
      removeModule: async () => ({ runningTitle: null, runningMode: null, modules: [], notice: '' }),
    }),
    pickModelFile: async () => vrmSamplePath,
    pickPhotoFile: async () => null,
    pickAudioFile: async () => wavSamplePath,
    pickCardFile: async () => null,
    pickCardExport: async () => null,
    confirmDeleteModel: async () => true,
    push: (snap) => { pushed.push(snap); },
    close: () => undefined,
  });

  t.after(() => {
    hub.close();
    connections.close(true);
    welcome.close();
    local.close();
    llm.close();
    pocket.close();
  });

  return { hub, local, pocket, pushed, speechCalls, getMode: () => mode, getStarterCalls: () => starterCalls };
}

test('SettingsHub serves 5 starter bodies, local character switching, local VRM import, Pocket TTS voice cloning, and 4-tier hardware detection', async (t) => {
  const { hub, local, getMode } = setupHub(t);

  const initial = await hub.act({ type: 'snapshot' });
  assert.equal(initial.snapshot.mode, 'local');
  assert.equal(initial.snapshot.activeCharacterId, 'ayaka');
  assert.deepEqual(
    initial.snapshot.look.models.slice(0, 5).map((m) => m.slug),
    ['ayaka', 'hina', 'rin', 'yui', 'rei'],
  );
  assert.equal(initial.snapshot.engine.local.backend, 'llama_server');
  assert.equal(initial.snapshot.engine.local.hardware?.recommendedTier, 'moderate_gpu');
  assert.equal(initial.snapshot.engine.local.tiers.length, 4);
  assert.equal(initial.snapshot.engine.local.ollamaRunning, true);
  assert.deepEqual(initial.snapshot.engine.local.ollamaModels, ['gemma4:e4b']);

  const created = await hub.act({ type: 'createCharacter', name: 'Mina', personality: 'Witty game coach.' });
  assert.equal(local.characterName, 'Mina');
  assert.equal(created.snapshot.personality?.name, 'Mina');

  const imported = await hub.act({ type: 'pickModelFile' });
  assert.ok(imported.snapshot.look.models.some((m) => m.source === 'local'));
  const customSlug = imported.snapshot.look.models.find((m) => m.source === 'local')!.slug;
  const applied = await hub.act({ type: 'useModel', slug: customSlug });
  assert.equal(applied.snapshot.look.wearing, customSlug);

  const cloned = await hub.act({ type: 'cloneVoice', name: 'Mina Voice' });
  assert.ok(cloned.snapshot.voice.voices.some((v) => v.name === 'Mina Voice' && v.kind === 'pocket_custom'));

  // Advanced users can swap from default llama_server to Ollama and back.
  const swapped = await hub.act({ type: 'setLocalBackend', backend: 'ollama' });
  assert.equal(swapped.snapshot.engine.local.backend, 'ollama');
  const selected = await hub.act({ type: 'selectLocalModel', model: 'gemma4:e4b' });
  assert.equal(selected.snapshot.engine.local.selectedModel, 'gemma4:e4b');
  assert.equal(selected.snapshot.status.ok, true);
  const backToBuiltin = await hub.act({ type: 'setLocalBackend', backend: 'llama_server' });
  assert.equal(backToBuiltin.snapshot.engine.local.backend, 'llama_server');

  const cloud = await hub.act({ type: 'setMode', mode: 'heysimp' });
  assert.equal(getMode(), 'heysimp');
  assert.equal(cloud.snapshot.mode, 'heysimp');
  assert.equal(cloud.snapshot.signIn.signedIn, false);
});

test('SettingsHub downloadLocalBundle downloads checked local items and gracefully marks auth-gated starters without blocking', async (t) => {
  const { hub, getStarterCalls } = setupHub(t);

  const before = await hub.act({ type: 'snapshot' });
  const ids = before.snapshot.engine.local.setupBundle.items.map((i) => i.id);
  assert.deepEqual(ids, ['whisper', 'llm', 'pocket_tts', 'starters']);
  assert.deepEqual(
    before.snapshot.engine.local.setupBundle.items.slice(0, 3).map((i) => i.label),
    ['Speech to text', 'LLM', 'Text to speech'],
  );
  assert.equal(before.snapshot.engine.local.setupBundle.items.find((i) => i.id === 'whisper')?.installed, false);

  const after = await hub.act({
    type: 'downloadLocalBundle',
    items: ['whisper', 'starters'],
    tier: 'moderate_gpu',
  });
  const whisperItem = after.snapshot.engine.local.setupBundle.items.find((i) => i.id === 'whisper');
  const startersItem = after.snapshot.engine.local.setupBundle.items.find((i) => i.id === 'starters');
  assert.equal(whisperItem?.installed, true);
  assert.equal(whisperItem?.status, 'ready');
  assert.equal(startersItem?.status, 'needs_signin');
  assert.equal(getStarterCalls(), 1);
  assert.equal(after.snapshot.engine.local.setupBundle.running, false);
});

test('SettingsHub adapts local voice list and previews to the active voice provider (Pocket TTS vs System vs Compatible)', async (t) => {
  const { hub, speechCalls } = setupHub(t);

  // Local Mode defaults straight to built-in Pocket TTS with real Kyutai presets.
  const initial = await hub.act({ type: 'snapshot' });
  assert.equal(initial.snapshot.voice.provider, 'pocket');
  assert.equal(initial.snapshot.voice.selectedVoiceId, 'alba');
  assert.ok(initial.snapshot.voice.voices.some((v) => v.id === 'alba' && v.gender === 'female'));
  assert.ok(initial.snapshot.voice.voices.some((v) => v.id === 'marius' && v.gender === 'male'));

  // Switching to System Voice swaps the list to OS voices and previews the clicked voice name.
  const sys = await hub.act({ type: 'saveVoiceAdvanced', provider: 'system', systemVoice: 'Microsoft Zira Desktop' });
  assert.equal(sys.snapshot.voice.provider, 'system');
  assert.deepEqual(
    sys.snapshot.voice.voices.map((v) => v.id),
    ['Microsoft Zira Desktop', 'Microsoft David Desktop'],
  );
  await hub.act({ type: 'previewVoice', voiceId: 'Microsoft David Desktop' });
  assert.equal(speechCalls.at(-1)?.name, 'Microsoft David Desktop');

  const selectedSys = await hub.act({ type: 'selectVoice', voiceId: 'Microsoft David Desktop' });
  assert.equal(selectedSys.snapshot.voice.selectedVoiceId, 'Microsoft David Desktop');

  // Switching to OpenAI-compatible TTS surfaces the configured endpoint voice.
  const compat = await hub.act({
    type: 'saveVoiceAdvanced',
    provider: 'compatible',
    compatible: { url: 'http://127.0.0.1:8880/v1', model: 'kokoro', voice: 'af_heart' },
  });
  assert.equal(compat.snapshot.voice.provider, 'compatible');
  assert.equal(compat.snapshot.voice.voices.length, 1);
  assert.equal(compat.snapshot.voice.voices[0]?.id, 'af_heart');
});

test('SettingsHub in HeySimp mode loads Ayaka and starters from cached folders or Worker when no built-in character is embedded', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'heysimp-settingshub-cloud-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const startersRoot = path.join(root, 'local', 'starters');
  for (const [slug, hash] of [['ayaka', '3f9df1017751'], ['hina', 'eb03f3656c0f']] as const) {
    const dir = path.join(startersRoot, slug);
    mkdirSync(path.join(dir, 'layers'), { recursive: true });
    writeFileSync(path.join(dir, 'model.json'), JSON.stringify({ assetHash: hash }));
  }

  const store = new MemoryStore();
  const ayakaRow = await addPreset(store, 'ayaka');
  const core = {
    store,
    worker: {
      listVoices: async () => [],
      spending: async () => null,
      pro2d: async (_method: string, reqPath: string) => {
        if (reqPath === '/v1/pro2d/jobs') return { jobs: [] };
        if (reqPath === '/v1/pro2d/avatars') {
          return {
            avatars: [
              { slug: 'ayaka', name: 'Ayaka', asset_hash: '3f9df1017751', model_path: '/v1/pro2d/bundles/ayaka/3f9df1017751/model.json', owned: false },
              { slug: 'hina', name: 'Hina', asset_hash: 'eb03f3656c0f', model_path: '/v1/pro2d/bundles/hina/eb03f3656c0f/model.json', owned: false },
              { slug: 'rin', name: 'Rin', asset_hash: '3ce36714d2c9', model_path: '/v1/pro2d/bundles/rin/3ce36714d2c9/model.json', owned: false },
            ],
          };
        }
        if (reqPath.endsWith('/tuning')) return { emotions: {}, body: {} };
        return null;
      },
      avatars: {
        // Simulate /v1/avatars returning an upstream error; desktopCatalog should fall back to /v1/pro2d/avatars.
        catalog: async () => { throw new WorkerError('upstream', 'Unreadable avatar response'); },
      },
    },
  } as unknown as Core;
  const library = new AvatarLibrary(core.worker);
  const local = new LocalCompanion({ folder: path.join(root, 'local'), replyStream: async () => 'Hi!' });
  const pocket = new PocketTts(path.join(root, 'models'), path.join(root, 'voices'));
  const llm = new LocalLlm(path.join(root, 'models'));
  const speech = { speak: async () => '', transcribe: async () => '', prepare: async () => undefined, close: () => undefined, voices: async () => [] };
  const welcome = new Welcome({ folder: path.join(root, 'local'), speech, push: () => undefined, copy: () => true, connect: async () => undefined, back: () => undefined, modules: () => undefined });
  const vault = { available: () => true, seal: (p: string) => Buffer.from(p), open: (b: Buffer) => b.toString() };
  const connections = new Connections(root, 'user-1', vault, {
    speech, pocket, copy: () => true, notice: () => undefined, modules: () => undefined,
    welcome: () => welcome, character: () => 'Ayaka', canChange: () => true,
  });

  const hub = new SettingsHub({
    getMode: () => 'heysimp',
    isFirstRun: () => false,
    setMode: async () => undefined,
    getSignIn: () => ({ signedIn: true, email: 'u@example.com', busy: false, note: '' }),
    signInGoogle: async () => undefined,
    signInPassword: async () => undefined,
    signInCancel: () => undefined,
    signOut: async () => undefined,
    getAppearance: () => ({ frame: 'full', size: 100 }),
    setAppearance: () => undefined,
    getVoiceEnabled: () => true,
    setVoiceEnabled: () => undefined,
    accountCore: () => core,
    accountLibrary: () => library,
    accountCharacterId: () => ayakaRow.id,
    accountChooseCharacter: async () => undefined,
    accountEditedCharacter: () => undefined,
    accountRefreshModel: async () => undefined,
    accountCleanup: () => null,
    localCompanion: () => local,
    pocketTts: () => pocket,
    localLlm: () => llm,
    probeHardware: async () => classifyHardware({
      platform: 'win32', arch: 'x64', cpuModel: 'CPU', cpuCores: 8, ramGb: 16, gpuName: 'RTX', vramGb: 8, freeDiskGb: 100,
    }),
    getLocalLlmConfig: () => ({ backend: 'llama_server', tier: 'moderate_gpu', model: '', ollamaUrl: 'http://127.0.0.1:11434', gameFriendlySleep: true }),
    saveLocalLlmConfig: () => undefined,
    connections: () => connections,
    systemVoices: async () => [],
    modules: () => null,
    pickModelFile: async () => null,
    pickPhotoFile: async () => null,
    pickAudioFile: async () => null,
    pickCardFile: async () => null,
    pickCardExport: async () => null,
    confirmDeleteModel: async () => true,
    builtInAvailable: false,
    push: () => undefined,
    close: () => undefined,
  });
  t.after(() => {
    hub.close();
    library.dispose();
    connections.close(true);
    welcome.close();
    local.close();
    llm.close();
    pocket.close();
  });

  const snap = await hub.act({ type: 'listModels', formats: ['pro2d', 'vrm'] });
  // Deduplicated Ayaka + Hina + Rin (no duplicate 'ayaka' entry).
  assert.deepEqual(snap.snapshot.look.models.map((m) => m.slug), ['ayaka', 'hina', 'rin']);
  // Ayaka loads from the cached starter folder (real model URL, never null!).
  assert.ok(snap.snapshot.look.preview?.url?.endsWith('/model.json'));
  const ayakaRes = await hub.previewAssets.serve(new Request(snap.snapshot.look.preview!.url!));
  assert.equal(ayakaRes.status, 200);
  assert.deepEqual(await ayakaRes.json(), { assetHash: '3f9df1017751' });

  // Hina loads from the cached starter folder too.
  const hinaSnap = await hub.act({ type: 'previewModel', slug: 'hina' });
  assert.ok(hinaSnap.snapshot.look.preview?.url?.endsWith('/model.json'));
  const hinaRes = await hub.previewAssets.serve(new Request(hinaSnap.snapshot.look.preview!.url!));
  assert.equal(hinaRes.status, 200);
  assert.deepEqual(await hinaRes.json(), { assetHash: 'eb03f3656c0f' });

  // Uncached Rin gets a Worker bundle URL cleanly.
  const rinSnap = await hub.act({ type: 'previewModel', slug: 'rin' });
  assert.ok(rinSnap.snapshot.look.preview?.url?.endsWith('/model.json'));
});
