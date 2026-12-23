/**
 * Measures Local Mode without anyone at the keyboard: speed, answers, Screen
 * Look and voice, for every installed local model. It runs the app's own
 * LocalLlm, LocalCompanion, PocketTts and LocalSpeech, with no window, no
 * microphone and no screenshot of the real desktop. Usage: bench/README.md.
 *
 * It only reads the app's folder. Characters and chats live in a temporary
 * folder, and every request that is not to this computer is refused unless
 * --download asked for a model.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { findModelOptionByGguf, findModelOptionById, type HardwareModelOption } from '../src/lib/hardware';
import { LocalCompanion } from '../src/main/localCompanion';
import { lightVoice, LightVoices } from '../src/main/lightVoices';
import { LocalLlm } from '../src/main/localLlm';
import { LocalSpeech } from '../src/main/localSpeech';
import { parseWavMono, PocketTts } from '../src/main/pocketTts';
import { LOOK_MAX_TOKENS, lookMessages, lookReply } from '../src/main/screenLook';
import { renderReport } from './report';
import { CHAT, PICTURES, SPEED_TURNS, VOICE_LINES } from './scenarios';
import { type Check, formatMetric, median, type Metric, regressions, styleChecks, wordErrorRate } from './score';

export interface Turn {
  id: string;
  kind: 'speed' | 'chat' | 'look' | 'question';
  asked: string;
  reply: string;
  /** Seconds from asking to the first words on screen, the first sound, and the end of the text. */
  firstText: number | null;
  firstAudio: number | null;
  /** The longest silence between two spoken pieces of one reply. */
  pause: number | null;
  done: number;
  promptTokens: number | null;
  cachedTokens: number | null;
  replyTokens: number | null;
  promptMs: number | null;
  tokensPerSecond: number | null;
  /** Null: nothing to get right. */
  correct: boolean | null;
  style: Check[];
}

export interface ModelResult {
  file: string;
  name: string;
  vision: boolean;
  loadSeconds: number;
  vramGb: number | null;
  error: string | null;
  metrics: Metric[];
  turns: Turn[];
  regressions: string[];
}

export interface VoiceResult {
  metrics: Metric[];
  lines: { text: string; heard: string; errorRate: number; seconds: number; audioSeconds: number }[];
}

export interface BenchResult {
  at: string;
  commit: string;
  machine: { cpu: string; ramGb: number; gpu: string; vramBusyGb: number | null };
  repeats: number;
  /** The graphics card was switched off for the model. */
  cpuOnly?: boolean;
  /** Ran at the speed Windows gives an app with a window. Missing in runs from before this was handled. */
  fullSpeed?: boolean;
  /** Missing in runs from before a voice could be chosen: the character's own. */
  voiceId?: string;
  /** What else was using the PC, in the tester's words. Missing when nothing was. */
  condition?: string;
  comparedWith: string | null;
  models: ModelResult[];
  voice: VoiceResult | null;
}

interface Timings { prompt_n?: number; prompt_ms?: number; cache_n?: number; predicted_n?: number; predicted_per_second?: number }

const root = path.resolve(__dirname, '../..');
const { values: args } = parseArgs({
  options: {
    data: { type: 'string' },
    models: { type: 'string' },
    repeats: { type: 'string', default: '3' },
    download: { type: 'string' },
    voice: { type: 'string' },
    cpu: { type: 'boolean', default: false },
    while: { type: 'string' },
    list: { type: 'boolean', default: false },
  },
});

function appFolder(): string {
  const candidates = args.data ? [args.data] : [
    path.join(process.env.LOCALAPPDATA ?? '', 'Programs/HeySimp-Local/Data/Profile'),
    path.join(process.env.APPDATA ?? path.join(os.homedir(), '.config'), 'heysimp-desktop'),
    path.join(os.homedir(), 'Library/Application Support/heysimp-desktop'),
  ];
  const found = candidates.find((folder) => existsSync(path.join(folder, 'models', 'llm')));
  if (!found) throw new Error(`No local models found. Pass --data with the app's profile folder. Looked in:\n${candidates.join('\n')}`);
  return found;
}

function gpu(): { name: string; usedGb: number } | null {
  try {
    const line = execFileSync('nvidia-smi', ['--query-gpu=name,memory.used', '--format=csv,noheader,nounits'], { encoding: 'utf8', windowsHide: true });
    const [name = '', used = ''] = (line.split('\n')[0] ?? '').split(',');
    return { name: name.trim(), usedGb: Number(used) / 1024 };
  } catch {
    return null;
  }
}

/** The timings llama-server puts in the last event of each reply, read from a copy of the app's own stream. */
let timings: Promise<Timings> = Promise.resolve({});

const request: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== '127.0.0.1' && !args.download) throw new Error(`The benchmark stays offline (${url.hostname}).`);
  const response = await fetch(input, init);
  if (!url.pathname.endsWith('/chat/completions') || !response.ok || !response.body) return response;
  const [mine, theirs] = response.body.tee();
  timings = new Response(mine).text().then((text) => {
    const line = text.split('\n').filter((l) => l.includes('"timings"')).at(-1);
    return line ? (JSON.parse(line.slice(line.indexOf('{'))) as { timings: Timings }).timings : {};
  }).catch(() => ({}));
  return new Response(theirs, { status: response.status, headers: response.headers });
};

const seconds = (since: number): number => (performance.now() - since) / 1000;
const share = (passed: readonly boolean[]): number | null => (passed.length ? passed.filter(Boolean).length / passed.length : null);
const present = (values: readonly (number | null)[]): number[] => values.filter((v): v is number => v !== null);

async function serverNumbers(): Promise<Pick<Turn, 'promptTokens' | 'cachedTokens' | 'replyTokens' | 'promptMs' | 'tokensPerSecond'>> {
  const t = await timings;
  return {
    promptTokens: t.prompt_n ?? null,
    cachedTokens: t.cache_n ?? null,
    replyTokens: t.predicted_n ?? null,
    promptMs: t.prompt_ms ?? null,
    tokensPerSecond: t.predicted_per_second ?? null,
  };
}

/** A fresh conversation with the first starter character, exactly as Local Mode holds one. */
function conversation(llm: LocalLlm, voice: PocketTts | null, chosenVoice?: string) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'heysimp-bench-'));
  let started = 0;
  let firstText: number | null = null;
  let firstAudio: number | null = null;
  let done = 0;
  let pause: number | null = null;
  let quietFrom = 0;
  const companion = new LocalCompanion({
    folder,
    replyStream: async (messages, onDelta, signal) => {
      const reply = await llm.chatStreamLlamaServer(messages, { signal, onDelta });
      done = seconds(started);
      return reply;
    },
    ...(voice ? { speak: (sentence: string, voiceId: string, signal: AbortSignal) => voice.speak(sentence, { voiceId: chosenVoice ?? voiceId, signal }) } : {}),
    voiceOn: () => voice !== null,
    onWriting: (text) => { if (text) firstText ??= seconds(started); },
    onSaidChunk: (chunk) => {
      const now = seconds(started);
      const wav = Buffer.from(chunk.audio, 'base64');
      const length = (wav.length - 44) / wav.readUInt32LE(28);
      if (firstAudio === null) firstAudio = now;
      else pause = Math.max(pause ?? 0, now - quietFrom);
      quietFrom = Math.max(now, quietFrom) + length;
    },
  });
  return {
    async say(text: string): Promise<Omit<Turn, 'id' | 'kind' | 'correct' | 'style'>> {
      firstText = null;
      firstAudio = null;
      pause = null;
      quietFrom = 0;
      timings = Promise.resolve({});
      started = performance.now();
      await companion.say(text);
      const error = companion.view().error;
      if (error) throw new Error(error);
      const last = companion.history().at(-1);
      return { asked: text, reply: last?.who === 'her' ? last.text : '', firstText, firstAudio, pause, done, ...await serverNumbers() };
    },
    close(): void {
      companion.close();
      rmSync(folder, { recursive: true, force: true });
    },
    persona: () => companion.characterPersona,
    voiceId: () => companion.characterVoice,
  };
}

async function testModel(llm: LocalLlm, voice: PocketTts | null, file: string, repeats: number, voiceId: string): Promise<ModelResult> {
  const option = findModelOptionByGguf(file);
  const vision = llm.installedMmprojFor(file) !== null;
  const before = gpu();
  const turns: Turn[] = [];
  const result: ModelResult = { file, name: option?.name ?? file, vision, loadSeconds: 0, vramGb: null, error: null, metrics: [], turns, regressions: [] };

  try {
    const started = performance.now();
    await llm.startLlamaServer(file, { ctxSize: Math.min(option?.ctxSize ?? 8192, args.cpu ? 4096 : Infinity), gpuLayers: args.cpu ? 0 : 99 });
    result.loadSeconds = seconds(started);

    for (let round = 0; round < repeats; round += 1) {
      const talk = conversation(llm, voice, voiceId);
      try {
        for (const [i, text] of SPEED_TURNS.entries()) {
          turns.push({ id: round === 0 && i === 0 ? 'first-reply' : `turn-${i + 1}`, kind: 'speed', ...await talk.say(text), correct: null, style: [] });
        }
      } finally { talk.close(); }

      for (const scenario of CHAT) {
        const chat = conversation(llm, null);
        try {
          for (const text of scenario.before ?? []) await chat.say(text);
          const said = await chat.say(scenario.say);
          const correct = scenario.expect ? scenario.expect.test(said.reply) && !scenario.reject?.test(said.reply) : null;
          // One word was asked for, so it need not end like a sentence.
          const style = styleChecks(said.reply).filter((c) => scenario.id !== 'one-word' || c.name !== 'finished its sentence');
          turns.push({ id: scenario.id, kind: 'chat', ...said, correct, style });
        } finally { chat.close(); }
      }
    }
    // After real use, so every buffer the app would hold is counted.
    const loaded = gpu();
    if (before && loaded) result.vramGb = loaded.usedGb - before.usedGb;

    if (vision) {
      const talk = conversation(llm, null);
      const persona = talk.persona();
      talk.close();
      const look = async (picture: string, question?: string) => {
        const image = readFileSync(path.join(root, 'bench/fixtures', `${picture}.jpg`)).toString('base64');
        const messages = question === undefined ? lookMessages(persona, image) : [
          { role: 'system' as const, content: `You are ${persona.name}. ${persona.personality}\nAnswer in one short spoken sentence, from what is on the user's screen.` },
          { role: 'user' as const, content: question, images: [image] },
        ];
        const began = performance.now();
        let firstText: number | null = null;
        const raw = await llm.chatStreamLlamaServer(messages, {
          onDelta: () => { firstText ??= seconds(began); },
          ...(question === undefined ? { maxTokens: LOOK_MAX_TOKENS } : {}),
        });
        const reply = question === undefined ? lookReply(raw) : raw;
        return { asked: `${picture}: ${question ?? 'Screen Look'}`, reply, firstText, firstAudio: null, pause: null, done: seconds(began), ...await serverNumbers() };
      };
      for (let round = 0; round < repeats; round += 1) {
        for (const picture of PICTURES) {
          const seen = await look(picture.id);
          turns.push({ id: picture.id, kind: 'look', ...seen, correct: picture.look.test(seen.reply), style: styleChecks(seen.reply, 2) });
          for (const { ask, expect } of picture.questions) {
            const answer = await look(picture.id, ask);
            turns.push({ id: picture.id, kind: 'question', ...answer, correct: expect.test(answer.reply), style: [] });
          }
        }
      }
    }
  } catch (failure) {
    result.error = failure instanceof Error ? failure.message : String(failure);
  } finally {
    llm.sleepNow();
    // Let the driver hand the memory back before the next model is measured.
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  result.metrics = summarise(result);
  return result;
}

function summarise({ turns, loadSeconds, vramGb, vision, error }: ModelResult): Metric[] {
  const of = (...kinds: Turn['kind'][]) => turns.filter((turn) => kinds.includes(turn.kind));
  const speed = of('speed');
  const later = speed.filter((turn) => turn.id !== 'first-reply');
  const right = (list: Turn[]) => share(list.flatMap((turn) => (turn.correct === null ? [] : [turn.correct])));
  const seconds = (label: string, value: number | null): Metric => ({ label, value, unit: 's', better: 'lower' });
  const percent = (label: string, value: number | null): Metric => ({ label, value, unit: '%', better: 'higher' });
  return [
    seconds('First words', median(present(later.map((t) => t.firstText)))),
    seconds('First sound', median(present(later.map((t) => t.firstAudio)))),
    seconds('Slowest first sound', later.length ? Math.max(...present(later.map((t) => t.firstAudio)), 0) || null : null),
    seconds('Longest pause mid-reply', speed.some((t) => t.pause !== null) ? Math.max(...present(speed.map((t) => t.pause))) : null),
    seconds('First reply after loading', speed[0]?.firstAudio ?? speed[0]?.firstText ?? null),
    seconds('Model load', error && !turns.length ? null : loadSeconds),
    { label: 'Writing speed', value: median(present(of('speed', 'chat').map((t) => t.tokensPerSecond))), unit: 'tok/s', better: 'higher' },
    { label: 'Graphics memory', value: vramGb, unit: 'GB', better: 'lower' },
    percent('Right answers', right(of('chat'))),
    percent('Follows speaking rules', share(of('chat').flatMap((t) => t.style.map((c) => c.pass)))),
    ...(vision ? [
      percent('Screen Look on topic', right(of('look'))),
      percent('Screen Look follows rules', share(of('look').map((t) => t.style.every((c) => c.pass)))),
      percent('Reads screen details', right(of('question'))),
      seconds('Screen Look time', median(of('look').map((t) => t.done))),
    ] : []),
  ];
}

/** 16 kHz for Whisper, with half a second of quiet each side: it drops words from a clip that starts on one. */
function forWhisper(samples: Float32Array, rate: number): Float32Array {
  const quiet = 8_000;
  const length = Math.floor((samples.length * 16_000) / rate);
  const out = new Float32Array(length + 2 * quiet);
  for (let i = 0; i < length; i += 1) {
    const at = (i * rate) / 16_000;
    const low = Math.floor(at);
    const a = samples[low] ?? 0;
    out[quiet + i] = a + ((samples[low + 1] ?? a) - a) * (at - low);
  }
  return out;
}

async function testVoice(voice: PocketTts, ears: LocalSpeech, voiceId: string): Promise<VoiceResult> {
  const lines: VoiceResult['lines'] = [];
  const hearing: number[] = [];
  await ears.prepare();
  for (const text of VOICE_LINES) {
    const began = performance.now();
    const wav = await voice.speak(text, { voiceId });
    const took = seconds(began);
    const { samples, sampleRate } = parseWavMono(Buffer.from(wav, 'base64'));
    const listened = performance.now();
    const heard = await ears.transcribe(forWhisper(samples, sampleRate));
    hearing.push(seconds(listened));
    lines.push({ text, heard, errorRate: wordErrorRate(text, heard), seconds: took, audioSeconds: samples.length / sampleRate });
  }
  return {
    lines,
    metrics: [
      { label: 'Voice a line', value: median(lines.map((l) => l.seconds)), unit: 's', better: 'lower' },
      { label: 'Faster than speech', value: median(lines.map((l) => l.audioSeconds / l.seconds)), unit: 'x', better: 'higher' },
      { label: 'Words understood', value: 1 - lines.reduce((sum, l) => sum + l.errorRate, 0) / lines.length, unit: '%', better: 'higher' },
      { label: 'Hear a line', value: median(hearing), unit: 's', better: 'lower' },
    ],
  };
}

function previous(folder: string): BenchResult[] {
  return readdirSync(folder).filter((f) => f.endsWith('.json')).sort().reverse()
    .map((f) => JSON.parse(readFileSync(path.join(folder, f), 'utf8')) as BenchResult);
}

/**
 * Windows moves a busy process with no window onto the slow, power-saving
 * cores. The app has a window, so this opts the test out to match it. Without
 * this, the voice measures almost twice as slow as it is in the app.
 */
function runAtFullSpeed(): boolean {
  if (process.platform !== 'win32') return true;
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Bench -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool SetProcessInformation(IntPtr process, int kind, uint[] state, int size);'
# ProcessPowerThrottling: version 1, control execution speed, throttling off.
[Bench.Power]::SetProcessInformation((Get-Process -Id ${process.pid}).Handle, 4, [uint32[]](1, 1, 0), 12)`;
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 20_000 }).trim() === 'True';
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const fullSpeed = runAtFullSpeed();
  if (!fullSpeed) console.log('Windows may run this test in power saving mode, so the voice can look slower than it is.');
  if (args.cpu) {
    // Read by llama-server itself, so no part of the model or its vision touches the card.
    process.env.LLAMA_ARG_DEVICE = 'none';
    process.env.LLAMA_ARG_MMPROJ_OFFLOAD = '0';
  }
  const folder = appFolder();
  const models = path.join(folder, 'models');
  const llm = new LocalLlm(models, { request, idleMs: 60 * 60_000 });
  llm.setGameFriendlySleep(false);
  const quit = () => { llm.close(); process.exit(130); };
  process.on('SIGINT', quit);

  if (args.download) {
    for (const id of args.download.split(',')) {
      const option: HardwareModelOption | undefined = findModelOptionById(id.trim()) ?? undefined;
      if (!option) throw new Error(`No model called ${id} in src/lib/hardware.ts.`);
      let shown = -10;
      await llm.downloadGguf(option, (fraction) => {
        const percent = Math.floor(fraction * 100);
        if (percent >= shown + 10) { shown = percent; console.log(`${option.name}: ${percent}%`); }
      });
    }
  }

  const wanted = args.models?.toLowerCase().split(',').map((w) => w.trim());
  const files = llm.listInstalledGgufs().filter((file) => !wanted
    || wanted.some((w) => file.toLowerCase().includes(w) || findModelOptionByGguf(file)?.id === w));
  console.log(`Models in ${models}:\n${files.map((f) => `  ${findModelOptionByGguf(f)?.name ?? f}`).join('\n')}`);
  if (args.list) return;
  if (!files.length) throw new Error('No matching model is installed.');
  if (!llm.hasLlamaServer()) throw new Error('The built-in AI engine is not installed. Set it up in Settings first.');
  const repeats = Math.max(1, Math.round(Number(args.repeats)) || 1);
  const condition = (args.while ?? '').trim();

  const pocket = new PocketTts(models, path.join(folder, 'local', 'voices'), undefined, { request, downloadPresets: false });
  const voice = pocket.isInstalled() ? pocket : null;
  const seed = conversation(llm, null);
  const voiceId = args.voice ?? seed.voiceId();
  seed.close();
  if (voice && lightVoice(args.voice)) await new LightVoices(models).install(voiceId);
  if (voice) await voice.warmup(voiceId);

  const card = gpu();
  const result: BenchResult = {
    at: new Date().toISOString(),
    commit: execFileSync('git', ['describe', '--always', '--dirty'], { cwd: root, encoding: 'utf8' }).trim(),
    machine: { cpu: os.cpus()[0]?.model.trim() ?? '', ramGb: Math.round(os.totalmem() / 1024 ** 3), gpu: card?.name ?? 'unknown', vramBusyGb: card?.usedGb ?? null },
    repeats,
    cpuOnly: args.cpu,
    voiceId,
    fullSpeed,
    ...(condition ? { condition } : {}),
    comparedWith: null,
    models: [],
    voice: null,
  };

  const results = path.join(root, 'bench', 'results');
  mkdirSync(results, { recursive: true });
  const earlier = previous(results);

  const ears = new LocalSpeech(models, path.join(models, 'whisper-tiny.en-d026532'));
  if (voice && ears.isInstalled()) {
    console.log('Testing the voice...');
    result.voice = await testVoice(voice, ears, voiceId);
  }
  for (const file of files) {
    console.log(`Testing ${findModelOptionByGguf(file)?.name ?? file}...`);
    const tested = await testModel(llm, voice, file, repeats, voiceId);
    const old = earlier.find((run) => run.repeats === repeats && (run.condition ?? '') === condition && !!run.cpuOnly === args.cpu && !!run.fullSpeed === fullSpeed && (run.voiceId ?? seed.voiceId()) === voiceId && run.models.some((m) => m.file === file && !m.error));
    if (old) {
      result.comparedWith ??= old.at;
      tested.regressions = regressions(old.models.find((m) => m.file === file)?.metrics ?? [], tested.metrics);
    }
    result.models.push(tested);
    if (tested.error) console.log(`  Failed: ${tested.error}`);
    for (const metric of tested.metrics) console.log(`  ${metric.label.padEnd(26)} ${formatMetric(metric)}`);
    for (const line of tested.regressions) console.log(`  WORSE than last run: ${line}`);
  }
  llm.close();

  const name = path.join(results, result.at.replace(/[:.]/g, '-'));
  writeFileSync(`${name}.json`, JSON.stringify(result, null, 1));
  writeFileSync(`${name}.html`, renderReport(result));
  console.log(`Report: ${name}.html`);
  process.exit(result.models.some((m) => m.error) ? 1 : 0);
}

main().catch((failure: unknown) => {
  console.error(failure instanceof Error ? failure.message : failure);
  process.exit(1);
});
