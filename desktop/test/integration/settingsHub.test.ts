import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';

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
