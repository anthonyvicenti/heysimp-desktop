import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';

import { MemoryStore } from '../../../engine/core/testing/memoryStore.ts';
import { addPreset, AvatarLibrary, type Core, WorkerError } from '../../shared/index.ts';

import type { Appearance } from '../../src/lib/appearance';
import { classifyHardware } from '../../src/lib/hardware';
import type { AppMode, SettingsSnapshot, SkydiveSettings } from '../../src/lib/settingsModal';
import { Connections } from '../../src/main/connections';
import { LocalCompanion } from '../../src/main/localCompanion';
import { LocalLlm } from '../../src/main/localLlm';
import { encodeWavPcm16, PocketTts } from '../../src/main/pocketTts';
import { SettingsHub, type SettingsHubDeps } from '../../src/main/settingsHub';
import { Welcome } from '../../src/main/welcome';

function setupHub(t: TestContext, skydive?: SkydiveSettings, overrides: Partial<SettingsHubDeps> = {}) {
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
  const clips: string[] = [];
  const copy = (text: string) => {
    clips.push(text);
    return true;
  };
  const welcome = new Welcome({
    folder: path.join(root, 'local'),
    speech,
    push: () => undefined,
    copy,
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
    copy,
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
    getSkydive: () => skydive,
    setSkydive: (enabled, speak) => { skydive = { enabled, speak, status: enabled ? 'Waiting for Skydive' : '' }; },
    copySetup: copy,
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
    ...overrides,
  });

  t.after(() => {
    hub.close();
    connections.close(true);
    welcome.close();
    local.close();
    llm.close();
    pocket.close();
  });

  return { root, hub, local, pocket, welcome, connections, clips, pushed, speechCalls, getMode: () => mode, getStarterCalls: () => starterCalls };
}

test('SettingsHub suggests a model for the PC, and keeps one that is already installed', async (t) => {
  const { hub, root } = setupHub(t);
  const model = async (): Promise<string> => {
    const { snapshot } = await hub.act({ type: 'snapshot' });
    return snapshot.engine.local.setupBundle.items.find((i) => i.id === 'llm')!.detail;
  };
  const { snapshot } = await hub.act({ type: 'snapshot' });
  assert.equal(snapshot.engine.local.recommendation?.modelId, 'gemma4-e4b');
  assert.equal(snapshot.engine.local.recommendation?.gamingModelId, 'gemma4-e2b');
  assert.match(await model(), /Gemma 4 E4B/);

  mkdirSync(path.join(root, 'models', 'llm'), { recursive: true });
  writeFileSync(path.join(root, 'models', 'llm', 'Qwen3.5-4B-Q4_K_M.gguf'), 'stub');
  assert.match(await model(), /Qwen3\.5 4B/);
});

/** Settings signed in to an account that has one character with a tagline and traits. */
async function setupAccountHub(t: TestContext) {
  const store = new MemoryStore();
  const row = await store.createCharacter({
    name: 'Mika', tagline: 'Always first to the arcade', personality: 'Loud and loyal.', backstory: 'Grew up by the sea.',
    speakingStyle: 'Short sentences.', traits: ['playful', 'slangy'], voice: 'elowen', avatar: 'ayaka',
  });
  const core = {
    store,
    worker: {
      listVoices: async () => [],
      spending: async () => null,
      pro2d: async () => ({ jobs: [], avatars: [] }),
      avatars: { catalog: async () => ({ imports: [], models: [] }) },
    },
  } as unknown as Core;
  const { hub } = setupHub(t, undefined, {
    getMode: () => 'heysimp',
    getSignIn: () => ({ signedIn: true, email: 'user@example.com', busy: false, note: '' }),
    accountCore: () => core,
    accountCharacterId: () => row.id,
  });
  const { snapshot } = await hub.act({ type: 'snapshot' });
  return { hub, row, draft: snapshot.personality!.draft, saved: async () => (await store.listCharacters()).find((c) => c.id === row.id)! };
}

test('renaming an account character keeps her voice, look and personality', async (t) => {
  const { hub, row, draft, saved } = await setupAccountHub(t);
  const result = await hub.act({ type: 'savePersonality', draft: { ...draft, name: 'Mio' }, createNew: false });
  assert.equal(result.snapshot.error, '');
  const after = await saved();
  assert.equal(after.name, 'Mio');
  assert.equal(after.voice, row.voice);
  assert.equal(after.avatar, row.avatar);
  assert.equal(after.personality, row.personality);
  assert.equal(after.backstory, row.backstory);
});

test(
  'renaming an account character keeps her tagline and traits',
  { todo: 'Renaming is fixed with the character work of a later release' },
  async (t) => {
    const { hub, row, draft, saved } = await setupAccountHub(t);
    await hub.act({ type: 'savePersonality', draft: { ...draft, name: 'Mio' }, createNew: false });
    const after = await saved();
    assert.equal(after.name, 'Mio');
    assert.equal(after.tagline, row.tagline);
    assert.deepEqual(after.traits, row.traits);
  },
);

test('Skydive requires a Windows host and separate opt-in for speech', async (t) => {
  const unsupported = setupHub(t).hub;
  const follow = { type: 'setSkydive', enabled: true, speak: false } as const;
  const rejected = await unsupported.act(follow);
  assert.match(rejected.snapshot.error, /Windows/);
  assert.equal(rejected.snapshot.skydive, undefined);

  const off = { enabled: false, speak: false, status: '' };
  const { hub, clips, pushed } = setupHub(t, off);
  const on = await hub.act(follow);
  assert.deepEqual(on.snapshot.skydive, { enabled: true, speak: false, status: 'Waiting for Skydive' });
  assert.deepEqual(pushed.at(-1)?.skydive, on.snapshot.skydive);
  const invalid = await hub.act({ ...follow, speak: 'false' as unknown as boolean });
  assert.match(invalid.snapshot.error, /Invalid Skydive/);
  assert.equal(invalid.snapshot.skydive?.speak, false);
  await hub.act({ type: 'copySkydiveInstruction' });
  assert.equal(clips.length, 0);

  const speech = await hub.act({ ...follow, speak: true });
  assert.equal(speech.snapshot.skydive?.speak, true);
  await hub.act({ type: 'copySkydiveInstruction' });
  assert.match(clips[0], /HeySimp says:/);
  const disabled = await hub.act({ type: 'setSkydive', enabled: false, speak: true });
  assert.deepEqual(disabled.snapshot.skydive, off);
});

test('SettingsHub serves 5 starter bodies, local character switching, local VRM import, Pocket TTS voice cloning, and 4-tier hardware detection', async (t) => {
  const { hub, local, getMode } = setupHub(t);

  const initial = await hub.act({ type: 'snapshot' });
  assert.equal(initial.snapshot.mode, 'local');
  assert.equal(initial.snapshot.tab, 'overview');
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

  // Local Mode defaults straight to built-in Pocket TTS with Fantine on Pocket 18M as the default voice.
  const initial = await hub.act({ type: 'snapshot' });
  assert.equal(initial.snapshot.voice.provider, 'pocket');
  assert.equal(initial.snapshot.voice.selectedVoiceId, 'pocket18m-fantine');
  assert.ok(initial.snapshot.voice.voices.some((v) => v.id === 'fantine' && v.gender === 'female'));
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

test('SettingsHub switches uploaded & generated models reliably (even if detail fails), cancels stale previews, caches session thumbnails, and applies directly on double-click', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'heysimp-settingshub-switch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const uploadSlug = 'u_' + 'a'.repeat(32);
  const generatedSlug = 'custom_yuki_99';
  const validPortrait = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';
  let appliedSlug = '';
  let releaseSlowDetail!: () => void;
  const slowDetailGate = new Promise<void>((resolve) => { releaseSlowDetail = resolve; });

  const store = new MemoryStore();
  const ayakaRow = await addPreset(store, 'ayaka');
  const core = {
    store,
    worker: {
      listVoices: async () => [],
      spending: async () => null,
      pro2d: async (_method: string, reqPath: string) => {
        if (reqPath === '/v1/pro2d/jobs') return { jobs: [] };
        if (reqPath.endsWith('/tuning')) return { emotions: {}, body: {} };
        return null;
      },
      avatars: {
        catalog: async () => ({
          imports: ['vrm', 'pro2d'] as const,
          models: [
            {
              slug: 'ayaka', name: 'Ayaka', source: 'starter' as const, format: 'pro2d' as const,
              revision: 'ayaka-rev', mappingRevision: 0, size: 0, actions: ['preview', 'apply'] as const,
              modelPath: '/v1/pro2d/bundles/ayaka/ayaka-rev/model.json',
            },
            {
              slug: generatedSlug, name: 'Yuki', source: 'generated' as const, format: 'pro2d' as const,
              revision: 'yuki-rev', mappingRevision: 0, size: 0, actions: ['preview', 'apply', 'tune', 'edit'] as const,
              modelPath: `/v1/pro2d/bundles/${generatedSlug}/yuki-rev/model.json`,
            },
            {
              slug: uploadSlug, name: 'Uploaded VRM', source: 'uploaded' as const, format: 'vrm' as const,
              revision: 'vrm-rev', mappingRevision: 0, size: 128, actions: ['preview', 'apply', 'rename', 'delete'] as const,
            },
          ],
        }),
        detail: async () => {
          await slowDetailGate;
          throw new WorkerError('upstream', 'Transient detail failure');
        },
        access: async () => ({ url: 'https://heysimp-worker.anthony-6be.workers.dev/v1/avatars/content', grant: 'tok' }),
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
  const connections = new Connections(root, 'user-2', vault, {
    speech, pocket, copy: () => true, notice: () => undefined, modules: () => undefined,
    welcome: () => welcome, character: () => 'Ayaka', canChange: () => true,
  });
  const sharedPortraitCache = new Map<string, string>();

  const makeHub = () =>
    new SettingsHub({
      getMode: () => 'heysimp',
      isFirstRun: () => false,
      setMode: async () => undefined,
      getSignIn: () => ({ signedIn: true, email: 'user@example.com', busy: false, note: '' }),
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
      accountAppliedModel: (ch) => { appliedSlug = ch.avatar; },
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
      portraitCache: sharedPortraitCache,
      push: () => undefined,
      close: () => undefined,
    });

  const hub = makeHub();
  t.after(() => {
    hub.close();
    library.dispose();
    connections.close(true);
    welcome.close();
    local.close();
    llm.close();
    pocket.close();
  });

  await hub.act({ type: 'listModels', formats: ['pro2d', 'vrm'] });

  // 1. Concurrent preview race: user clicks slow uploaded VRM, then rapidly clicks generated Yuki.
  // Yuki wins and the late-resolving upload must NOT overwrite Yuki!
  const slowUploadPreview = hub.act({ type: 'previewModel', slug: uploadSlug });
  const fastYukiPreview = await hub.act({ type: 'previewModel', slug: generatedSlug });
  assert.equal(fastYukiPreview.snapshot.look.preview?.model.slug, generatedSlug);
  const yukiUrl = fastYukiPreview.snapshot.look.preview!.url!;
  releaseSlowDetail();
  await slowUploadPreview;
  assert.equal(hub.previewAssets.owns(yukiUrl), true);

  // 2. Now clicking the uploaded VRM directly falls back cleanly even though library.detail() throws!
  const uploadSnap = await hub.act({ type: 'previewModel', slug: uploadSlug });
  assert.equal(uploadSnap.snapshot.error, '');
  assert.equal(uploadSnap.snapshot.look.preview?.model.slug, uploadSlug);
  assert.equal(uploadSnap.snapshot.look.preview?.asset.packaged, true);
  assert.ok(uploadSnap.snapshot.look.preview?.url?.endsWith('/package'));

  // 3. Preparing a thumbnail uses ThumbnailAssets without clobbering previewAssets, and caching persists across hub reopens.
  const activePreviewUrl = uploadSnap.snapshot.look.preview!.url!;
  const prep = await hub.act({ type: 'prepareModelThumbnail', slug: generatedSlug });
  assert.ok(prep.thumbnailTarget?.token);
  assert.ok(prep.thumbnailTarget?.url?.startsWith('app://stage/thumb/'));
  assert.equal(hub.previewAssets.owns(activePreviewUrl), true);
  assert.equal(hub.thumbnailAssets.owns(prep.thumbnailTarget!.url!), true);

  await hub.act({
    type: 'releaseModelThumbnail',
    token: prep.thumbnailTarget!.token,
    slug: generatedSlug,
    revision: prep.thumbnailTarget!.revision,
    data: validPortrait,
  });
  assert.equal(hub.thumbnailAssets.owns(prep.thumbnailTarget!.url!), false);

  // Preparing again hits the session cache directly!
  const prepCached = await hub.act({ type: 'prepareModelThumbnail', slug: generatedSlug });
  assert.equal(prepCached.thumbnailTarget, null);
  assert.equal(prepCached.cachedThumbnail, validPortrait);

  // Reopening Settings (new SettingsHub sharing sessionPortraitCache) receives the thumbnail immediately in the snapshot!
  const reopened = makeHub();
  t.after(() => reopened.close());
  const reopenedSnap = await reopened.act({ type: 'listModels', formats: ['pro2d', 'vrm'] });
  assert.equal(reopenedSnap.snapshot.look.models.find((m) => m.slug === generatedSlug)?.thumbnail, validPortrait);

  // 4. Double-click apply (`useModel` directly on generatedSlug while previewing uploadSlug) updates wearing AND preview.
  const applied = await hub.act({ type: 'useModel', slug: generatedSlug });
  assert.equal(applied.snapshot.look.wearing, generatedSlug);
  assert.equal(applied.snapshot.look.preview?.model.slug, generatedSlug);
  assert.equal(appliedSlug, generatedSlug);

  // 5. Signing out clears the session portrait cache so private portraits never leak across accounts.
  await hub.act({ type: 'signOut' });
  assert.equal(sharedPortraitCache.size, 0);
});

test('SettingsHub filters legacy starters (Ahri, Ryuko, Maomao, etc.) from HeySimp Look & Models while keeping the 5 official starters in order and all user models', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'heysimp-settingshub-legacy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const store = new MemoryStore();
  // Existing character still wearing a legacy starter slug in Supabase should fall back to previewing ayaka cleanly.
  const legacyChar = await store.createCharacter({
    name: 'My Companion',
    avatar: 'ahri',
    voice: 'fantine',
    personality: 'Warm and friendly',
    backstory: '',
    speakingStyle: '',
    traits: [],
  });
  const uploadSlug = 'u_' + 'b'.repeat(32);

  const core = {
    store,
    worker: {
      listVoices: async () => [],
      spending: async () => null,
      pro2d: async (_method: string, reqPath: string) => {
        if (reqPath === '/v1/pro2d/jobs') return { jobs: [] };
        if (reqPath.endsWith('/tuning')) return { emotions: {}, body: {} };
        return null;
      },
      avatars: {
        catalog: async () => ({
          imports: ['vrm', 'pro2d'] as const,
          models: [
            { slug: 'ahri', name: 'Ahri', source: 'starter' as const, format: 'pro2d' as const, revision: 'r-ahri', mappingRevision: 0, size: 0, actions: ['preview', 'apply'] as const },
            { slug: 'ryuko', name: 'Ryuko', source: 'starter' as const, format: 'pro2d' as const, revision: 'r-ryuko', mappingRevision: 0, size: 0, actions: ['preview', 'apply'] as const },
            { slug: 'maomao', name: 'Maomao', source: 'starter' as const, format: 'pro2d' as const, revision: 'r-maomao', mappingRevision: 0, size: 0, actions: ['preview', 'apply'] as const },
            { slug: 'tohru', name: 'Tohru', source: 'starter' as const, format: 'pro2d' as const, revision: 'r-tohru', mappingRevision: 0, size: 0, actions: ['preview', 'apply'] as const },
            { slug: 'alya', name: 'Alya', source: 'starter' as const, format: 'pro2d' as const, revision: 'r-alya', mappingRevision: 0, size: 0, actions: ['preview', 'apply'] as const },
            { slug: 'amber', name: 'Amber', source: 'starter' as const, format: 'pro2d' as const, revision: 'r-amber', mappingRevision: 0, size: 0, actions: ['preview', 'apply'] as const },
            // Official starters intentionally out of order from Worker
            { slug: 'rei', name: 'Rei', source: 'starter' as const, format: 'pro2d' as const, revision: 'r-rei', mappingRevision: 0, size: 0, actions: ['preview', 'apply'] as const },
            { slug: 'yui', name: 'Yui', source: 'starter' as const, format: 'pro2d' as const, revision: 'r-yui', mappingRevision: 0, size: 0, actions: ['preview', 'apply'] as const },
            { slug: 'rin', name: 'Rin', source: 'starter' as const, format: 'pro2d' as const, revision: 'r-rin', mappingRevision: 0, size: 0, actions: ['preview', 'apply'] as const },
            { slug: 'hina', name: 'Hina', source: 'starter' as const, format: 'pro2d' as const, revision: 'r-hina', mappingRevision: 0, size: 0, actions: ['preview', 'apply'] as const },
            { slug: 'ayaka', name: 'Ayaka', source: 'starter' as const, format: 'pro2d' as const, revision: 'r-ayaka', mappingRevision: 0, size: 0, actions: ['preview', 'apply'] as const },
            // User's own models (must never be filtered out)
            { slug: 'my_ahri_copy', name: 'My Ahri Copy', source: 'generated' as const, format: 'pro2d' as const, revision: 'r-copy', mappingRevision: 0, size: 0, actions: ['preview', 'apply', 'edit'] as const },
            { slug: uploadSlug, name: 'Custom VRM', source: 'uploaded' as const, format: 'vrm' as const, revision: 'r-vrm', mappingRevision: 0, size: 256, actions: ['preview', 'apply', 'rename', 'delete'] as const },
          ],
        }),
        detail: async () => ({
          slug: uploadSlug, name: 'Custom VRM', source: 'uploaded' as const, format: 'vrm' as const,
          revision: 'r-vrm', mappingRevision: 0, size: 256, actions: ['preview', 'apply', 'rename', 'delete'] as const, mapping: null,
        }),
        access: async () => ({ url: 'https://heysimp-worker.anthony-6be.workers.dev/v1/avatars/content', grant: 'tok' }),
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
  const connections = new Connections(root, 'user-3', vault, {
    speech, pocket, copy: () => true, notice: () => undefined, modules: () => undefined,
    welcome: () => welcome, character: () => 'My Companion', canChange: () => true,
  });

  const hub = new SettingsHub({
    getMode: () => 'heysimp',
    isFirstRun: () => false,
    setMode: async () => undefined,
    getSignIn: () => ({ signedIn: true, email: 'user@example.com', busy: false, note: '' }),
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
    accountCharacterId: () => legacyChar.id,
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
  assert.deepEqual(
    snap.snapshot.look.models.map((m) => m.slug),
    ['ayaka', 'hina', 'rin', 'yui', 'rei', 'my_ahri_copy', uploadSlug],
  );
  // Wearing filtered legacy starter falls back cleanly to previewing Ayaka.
  assert.equal(snap.snapshot.look.preview?.model.slug, 'ayaka');
});

test('SettingsHub copies a one-line CLI agent prompt pointing to INSTRUCTIONS.md, reports live pairing status, and routes local chat through chatAgent', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { hub, welcome, connections, clips } = setupHub(t);
  await welcome.choose('local');

  const copied = await hub.act({ type: 'copyAgentPrompt' });
  assert.equal(copied.snapshot.error, '');
  assert.equal(clips.length, 1);
  assert.equal(clips[0]!.includes('\n'), false);
  const guidePath = copied.snapshot.engine.local.agentGuidePath;
  assert.ok(guidePath.endsWith('INSTRUCTIONS.md'));
  assert.ok(clips[0]!.includes(guidePath));
  assert.equal(existsSync(guidePath), true);
  assert.match(readFileSync(guidePath, 'utf8'), /request\.json/);
  assert.equal(copied.snapshot.engine.local.agentWaiting, true);
  assert.equal(copied.snapshot.engine.local.agentPaired, false);

  const room = path.dirname(guidePath);
  const setupReq = JSON.parse(readFileSync(path.join(room, 'request.json'), 'utf8')) as { id: string; type: string };
  assert.equal(setupReq.type, 'setup');
  writeFileSync(path.join(room, 'reply.json'), JSON.stringify({ id: setupReq.id, speech: true }));
  t.mock.timers.tick(200);

  const active = await hub.act({ type: 'setLocalBackend', backend: 'agent' });
  assert.equal(active.snapshot.engine.local.backend, 'agent');
  assert.equal(active.snapshot.engine.local.agentPaired, true);
  assert.equal(active.snapshot.engine.local.agentWaiting, false);
  assert.equal(active.snapshot.status.ok, true);
  assert.equal(active.snapshot.status.label, 'Local · CLI Agent');

  const replyPromise = connections.chatAgent(
    [{ role: 'user', content: 'Hello from local chat!' }],
    new AbortController().signal,
    { name: 'Ayaka', personality: 'Warm and bright.' },
  );
  const chatReq = JSON.parse(readFileSync(path.join(room, 'request.json'), 'utf8')) as {
    id: string; type: string; task?: string; name: string; text: string;
  };
  assert.equal(chatReq.type, 'chat');
  assert.equal(chatReq.task, undefined);
  assert.equal(chatReq.name, 'Ayaka');
  assert.equal(chatReq.text, 'Hello from local chat!');
  writeFileSync(path.join(room, 'reply.json'), JSON.stringify({ id: chatReq.id, text: 'Hey there!' }));
  t.mock.timers.tick(200);
  assert.equal(await replyPromise, 'Hey there!');
});
