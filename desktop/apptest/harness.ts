/**
 * Opens the real app for a test, in a temporary profile of its own: the
 * person's settings, characters and chats are never read or changed. The chat
 * model is a scripted one on this computer, the microphone is a recording, and
 * no sound is played out loud. Whisper and the voice are the real ones.
 */
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { _electron, type ElectronApplication, type Page } from 'playwright-core';

import type { OverlayEvent } from '../src/lib/ipc';

export const ROOT = path.resolve(__dirname, '../..');
const RATE = 16_000;
const WHISPER = 'models/whisper-tiny.en-d026532';
const POCKET = 'models/pocket-tts-int8';
/** Nothing listens here, so a test never reaches the real service. */
const NOWHERE = 'http://127.0.0.1:9';

/** The installed app's profile, which has the speech models. Only read. */
function installedProfile(): string | null {
  const candidates = [
    process.env.HEYSIMP_TEST_PROFILE ?? '',
    path.join(process.env.LOCALAPPDATA ?? '', 'Programs/HeySimp-Local/Data/Profile'),
    path.join(process.env.APPDATA ?? path.join(os.homedir(), '.config'), 'heysimp-desktop'),
    path.join(os.homedir(), 'Library/Application Support/heysimp-desktop'),
  ];
  return candidates.find((folder) => folder && existsSync(path.join(folder, WHISPER)) && existsSync(path.join(folder, POCKET))) ?? null;
}

export const speechProfile = installedProfile();
/** For node:test's `skip`: false when the speech models are here. */
export const noSpeech = speechProfile ? false : 'Whisper and Pocket TTS are not installed (set HEYSIMP_TEST_PROFILE)';

/** The downloaded files of a light voice: its model and its sample. */
const LIGHT: Record<string, string[]> = {
  phonon: ['models/phonon-31m-en', 'models/phonon-31m-en-default-voice'],
  'pocket18m-fantine': ['models/pocket-tts-18m', 'models/pocket-tts-18m-fantine'],
};
export const noLight = (voice: string): string | false =>
  noSpeech || ((LIGHT[voice] ?? []).every((folder) => existsSync(path.join(speechProfile!, folder))) ? false : `the ${voice} voice is not downloaded`);

export async function until<T>(what: string, check: () => T | Promise<T>, timeout = 15_000): Promise<Exclude<T, false | '' | 0 | null | undefined>> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value as Exclude<T, false | '' | 0 | null | undefined>;
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeout / 1000} s waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// --- The scripted chat model -------------------------------------------------------------------------

export interface Asked {
  at: number;
  text: string;
  messages: { role: string; content: string }[];
}

/** Speaks Ollama's protocol: answers each message with `reply(message)`, a few words at a time. */
export class ScriptedModel {
  readonly asked: Asked[] = [];
  /** Set to make every request fail, like a model that stopped. */
  broken = false;
  private constructor(private readonly server: Server, readonly url: string) {}

  static async start(reply: (text: string) => string, wordMs = 15): Promise<ScriptedModel> {
    let model: ScriptedModel;
    const answer = async (body: string, response: ServerResponse): Promise<void> => {
      const { messages } = JSON.parse(body) as { messages: Asked['messages'] };
      const text = messages.at(-1)?.content ?? '';
      model.asked.push({ at: Date.now(), text, messages });
      for (const word of reply(text).split(/(?<=\s)/)) {
        if (response.destroyed) return;
        response.write(`${JSON.stringify({ message: { role: 'assistant', content: word }, done: false })}\n`);
        await pause(wordMs);
      }
      response.end(`${JSON.stringify({ message: { role: 'assistant', content: '' }, done: true })}\n`);
    };
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (part: Buffer) => { body += part.toString(); });
      request.on('end', () => {
        if (model.broken) response.writeHead(500).end();
        else if (request.url === '/api/tags') response.end(JSON.stringify({ models: [{ name: 'scripted', model: 'scripted' }] }));
        else if (request.url === '/api/chat') void answer(body, response);
        else response.writeHead(404).end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    model = new ScriptedModel(server, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    return model;
  }

  close(): void {
    this.server.closeAllConnections();
    this.server.close();
  }
}

// --- The fake microphone -----------------------------------------------------------------------------

/** What the microphone hears: seconds of quiet, and names of recordings in fixtures/. */
export type Heard = number | string;

function recording(name: string): Buffer {
  return readFileSync(path.join(ROOT, 'apptest/fixtures', `${name}.wav`)).subarray(44);
}

export const lengthOf = (heard: Heard): number => (typeof heard === 'number' ? heard : recording(heard).length / 2 / RATE);

export function wav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** Quiet as a room is quiet: a faint hiss, not digital silence. */
function quiet(seconds: number): Buffer {
  const samples = new Int16Array(Math.round(seconds * RATE));
  for (let i = 0; i < samples.length; i += 1) samples[i] = Math.round((Math.random() - 0.5) * 40);
  return Buffer.from(samples.buffer);
}

// --- The app -----------------------------------------------------------------------------------------

export type Seen = OverlayEvent & { seenAt: number };
export interface Playback { id: string; status: string; at: number }

export interface OpenOptions {
  model: ScriptedModel;
  /** Copies the speech models in, so she can hear and speak. */
  speech?: boolean;
  microphone?: Heard[];
  /** An earlier test's profile, to open the app again as it was left. */
  profile?: string;
}

/** The name on the overlay, asked of the app itself and not through Playwright's view of the page. */
function nameShown(electron: ElectronApplication): Promise<string> {
  return electron.evaluate(async ({ webContents }) => {
    const overlay = webContents.getAllWebContents().find((contents) => contents.getURL().endsWith('/overlay.html'));
    if (!overlay || overlay.isLoading()) return '';
    return await overlay.executeJavaScript(`(() => {
      const name = document.querySelector('#character-name');
      return name?.getClientRects().length ? name.textContent.trim() : '';
    })()`) as string;
  });
}

/**
 * Waits for the character's name. On about 1 start in 15 on Windows, Playwright misses that her
 * frame finished loading and then waits forever, though the app is fine. Loading the page again
 * frees it. An app that doesn't show the name gets the full time and no reload, and fails.
 */
async function ready(electron: ElectronApplication, overlay: Page): Promise<void> {
  const name = overlay.locator('#character-name').filter({ hasText: /\S/ });
  try {
    await name.waitFor({ timeout: 10_000 });
    return;
  } catch {
    if (!await nameShown(electron)) return name.waitFor({ timeout: 20_000 });
  }
  // Shown, so Playwright sees it at once unless it is stuck.
  if (await name.waitFor({ timeout: 2_000 }).then(() => true, () => false)) return;
  console.log('Playwright lost track of the overlay, which the app shows correctly: loading it again');
  await electron.evaluate(({ webContents }) => {
    webContents.getAllWebContents().find((contents) => contents.getURL().endsWith('/overlay.html'))?.reload();
  });
  await name.waitFor({ timeout: 20_000 });
}

export class TestApp {
  private closed = false;
  private constructor(
    readonly profile: string,
    readonly electron: ElectronApplication,
    readonly overlay: Page,
    private readonly problems: string[],
  ) {}

  static async open(options: OpenOptions): Promise<TestApp> {
    const profile = options.profile ?? mkdtempSync(path.join(os.tmpdir(), 'heysimp-test-'));
    if (!options.profile) {
      writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({
        mode: 'local',
        voice: true,
        localLlm: { backend: 'ollama', tier: 'no_gpu', model: 'scripted', ollamaUrl: options.model.url, gameFriendlySleep: true },
      }));
      if (options.speech && speechProfile) {
        for (const folder of [WHISPER, POCKET, ...Object.values(LIGHT).flat(), 'local/voices/presets', 'local/starters']) {
          const from = path.join(speechProfile, folder);
          if (existsSync(from)) cpSync(from, path.join(profile, folder), { recursive: true });
        }
      }
    }
    const args = [ROOT, `--user-data-dir=${profile}`, '--mute-audio', '--use-fake-device-for-media-stream'];
    if (options.microphone) {
      const file = path.join(profile, 'microphone.wav');
      writeFileSync(file, wav(Buffer.concat(options.microphone.map((part) => (typeof part === 'number' ? quiet(part) : recording(part))))));
      args.push(`--use-file-for-fake-audio-capture=${file}%noloop`);
    }
    if (process.platform === 'linux') args.push('--no-sandbox', '--enable-unsafe-swiftshader');
    const electron = await _electron.launch({
      executablePath: require('electron') as unknown as string,
      args,
      env: {
        ...(process.env as Record<string, string>),
        HEYSIMP_WORKER_URL: NOWHERE,
        HEYSIMP_HUB_URL: NOWHERE,
        HEYSIMP_SUPABASE_URL: NOWHERE,
        HEYSIMP_WEB_URL: NOWHERE,
        HEYSIMP_MODEL_URL: NOWHERE,
        HEYSIMP_SPEAKER_URL: NOWHERE,
        HEYSIMP_POCKET_TTS_URL: NOWHERE,
      },
    });
    const problems: string[] = [];
    const watch = (page: Page): void => {
      page.on('pageerror', (error) => problems.push(`${page.url()}: ${error.message}`));
    };
    electron.windows().forEach(watch);
    electron.on('window', watch);
    try {
      const overlay = await until('the overlay window', () => electron.windows().find((page) => page.url().endsWith('/overlay.html')), 30_000);
      await ready(electron, overlay);
      // Everything the app tells the overlay, and everything the overlay says it played.
      await overlay.evaluate(() => {
        const page = window as unknown as { seen: unknown[]; desk: { onEvent(handler: (event: object) => void): void } };
        page.seen = [];
        page.desk.onEvent((event) => page.seen.push({ ...event, seenAt: Date.now() }));
      });
      await electron.evaluate(({ ipcMain }) => {
        const main = globalThis as unknown as { played: object[] };
        main.played = [];
        ipcMain.on('desk:playback', (_event, id: string, status: string) => main.played.push({ id, status, at: Date.now() }));
      });
      return new TestApp(profile, electron, overlay, problems);
    } catch (error) {
      await electron.close().catch(() => undefined);
      if (!options.profile) await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
      throw error;
    }
  }

  /** Every event of one kind the app has sent the overlay so far. */
  async seen<T extends OverlayEvent['type']>(type: T): Promise<(Extract<OverlayEvent, { type: T }> & { seenAt: number })[]> {
    const all = await this.overlay.evaluate(() => (window as unknown as { seen: unknown[] }).seen) as Seen[];
    return all.filter((event) => event.type === type) as (Extract<OverlayEvent, { type: T }> & { seenAt: number })[];
  }

  played(): Promise<Playback[]> {
    return this.electron.evaluate(() => (globalThis as unknown as { played: Playback[] }).played);
  }

  /** The Settings window, opened from the overlay's own button if it isn't open. */
  async settings(): Promise<Page> {
    const find = (): Page | undefined => this.electron.windows().find((page) => page.url().endsWith('/settings.html'));
    if (!find()) await this.overlay.locator('#dock-appearance').click();
    const page = await until('the Settings window', find);
    await page.locator('#rail-status-label').filter({ hasNotText: 'Starting…' }).waitFor();
    return page;
  }

  async say(text: string): Promise<void> {
    const box = this.overlay.locator('#say');
    if (!await box.isVisible()) await this.overlay.locator('#dock-type').click();
    await box.fill(text);
    await box.press('Enter');
  }

  /** Quits the app, and fails the test if anything in it broke along the way. */
  async close(keepProfile = false): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.electron.close();
    const log = path.join(this.profile, 'logs/main.log');
    const lines = existsSync(log) ? readFileSync(log, 'utf8').split('\n') : [];
    this.problems.push(...lines.filter((line) => / (?:uncaught|unhandled|Unable to launch) /.test(line)));
    if (!keepProfile) rmSync(this.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    assert.deepEqual(this.problems, [], 'The app reported errors');
  }
}

/** Saves what each window looks like, for a failed test. */
export async function picture(app: TestApp, name: string): Promise<void> {
  const folder = path.join(ROOT, 'apptest/results');
  mkdirSync(folder, { recursive: true });
  for (const page of app.electron.windows()) {
    const file = `${name}-${path.basename(page.url(), '.html')}.png`.replace(/[^\w.-]+/g, '-');
    await page.screenshot({ path: path.join(folder, file), timeout: 5_000 }).catch(() => undefined);
  }
}

/** Keeps what she said, so a sentence Whisper got wrong can be listened to. */
export function keepSpeech(name: string, clips: readonly { audio: string }[]): void {
  const folder = path.join(ROOT, 'apptest/results');
  mkdirSync(folder, { recursive: true });
  clips.forEach((clip, index) => writeFileSync(path.join(folder, `${name}-${index + 1}.wav`), Buffer.from(clip.audio, 'base64')));
}

/** Runs one test against an open app: pictures if it fails, and always quits the app. */
export async function withApp(name: string, options: OpenOptions, run: (app: TestApp) => Promise<void>): Promise<void> {
  const app = await TestApp.open(options);
  try {
    await run(app);
  } catch (error) {
    await picture(app, name);
    await app.close().catch(() => undefined);
    throw error;
  }
  await app.close();
}
