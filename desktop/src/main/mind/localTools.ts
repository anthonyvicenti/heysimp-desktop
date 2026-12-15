/**
 * The person's own explicitly configured local command on this computer (for
 * example `ollama run llava {image}`), run as one-off tasks.
 *
 * HeySimp never auto-spawns Codex, Claude Code, or Antigravity CLIs in the
 * background against consumer subscriptions. To connect a coding agent, users
 * initiate it from their own open session (MCP / work bridge / module prompt).
 *
 * The prompt goes on stdin (Windows command lines hold about 8,000 characters
 * through npm's shims; a call's notes are far longer). A picture goes as a
 * file. Programs are run directly, never through a shell, except npm's `.cmd`
 * shims on Windows, which go through cmd.exe with every argument quoted.
 */
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { access, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export type LocalTool = 'custom';

export const TOOL_NAMES: Record<LocalTool, string> = { custom: 'your own command' };

/** A run that waits on nothing (a look, a check) gives up after this long. */
export const QUICK_TIMEOUT_MS = 90_000;
/** A long one (a call's notes) after this. */
export const LONG_TIMEOUT_MS = 4 * 60_000;
const MAX_OUTPUT = 1024 * 1024;

const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

/** One argument for `cmd.exe /d /s /c "..."` running an npm `.cmd` shim (cross-spawn's rules). */
export function quoteWindowsArg(arg: string): string {
  let a = arg.replace(/\r\n|\r|\n/g, ' ');
  a = a.replace(/(\\*)"/g, '$1$1\\"');
  a = a.replace(/(\\*)$/, '$1$1');
  a = `"${a}"`;
  a = a.replace(CMD_META, '^$1');
  a = a.replace(CMD_META, '^$1');
  return a;
}

export function resolveSpawn(file: string, args: readonly string[], platform: NodeJS.Platform = process.platform) {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(file)) return { file, args: [...args], windowsVerbatimArguments: false };
  const command = [file.replace(CMD_META, '^$1'), ...args.map(quoteWindowsArg)].join(' ');
  return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${command}"`], windowsVerbatimArguments: true };
}

function pickFromOutput(stdout: string): string | null {
  const hits = stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  return (
    (process.platform === 'win32'
      ? hits.find((h) => /\.exe$/i.test(h)) ?? hits.find((h) => /\.(cmd|bat)$/i.test(h))
      : hits[0]) ?? null
  );
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

/** Where a program may be when the app was started from the desktop, whose PATH often lacks npm's and nvm's folders. */
async function usualPlacesAsync(name: string): Promise<string[]> {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
    const local = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    return [
      path.join(home, '.local', 'bin', `${name}.exe`),
      path.join(appData, 'npm', `${name}.cmd`),
      path.join(local, 'Programs', name, `${name}.exe`),
      path.join(local, 'Programs', 'Ollama', `${name}.exe`),
    ];
  }
  const places = [
    path.join(home, '.local', 'bin', name),
    path.join(home, '.npm-global', 'bin', name),
    `/usr/local/bin/${name}`,
    `/opt/homebrew/bin/${name}`,
  ];
  const nvm = path.join(home, '.nvm', 'versions', 'node');
  try {
    const versions = await readdir(nvm);
    for (const v of versions.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))) {
      places.push(path.join(nvm, v, 'bin', name));
    }
  } catch {
    // No nvm.
  }
  return places;
}

/** A program's full path, or null when it is not on this computer. Never blocks the main thread. */
export async function findProgramAsync(name: string): Promise<string | null> {
  if (path.isAbsolute(name)) return (await fileExists(name)) ? name : null;
  const check = process.platform === 'win32' ? 'where' : 'which';
  const found = await new Promise<string | null>((resolve) => {
    execFile(check, [name], { encoding: 'utf8', timeout: 5000, windowsHide: true }, (error, stdout) => {
      resolve(!error && stdout ? pickFromOutput(stdout) : null);
    });
  });
  if (found) return found;
  for (const place of await usualPlacesAsync(name)) {
    if (await fileExists(place)) return place;
  }
  return null;
}

/** A command line as they would type it, split into words ("quoted parts" kept whole). */
export function splitCommand(command: string): string[] {
  const words: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let m = pattern.exec(command); m; m = pattern.exec(command)) words.push(m[1] ?? m[2] ?? m[3]!);
  return words;
}

/**
 * What to run for one task: the arguments, and the prompt for stdin.
 * `image` is a picture's file path, or '' for none.
 */
export function runArgs(_tool: LocalTool, prompt: string, image: string, _outFile: string, custom = ''): { args: string[]; stdin: string } {
  const words = splitCommand(custom).slice(1);
  const usesImage = words.some((w) => w.includes('{image}'));
  return {
    args: words.map((w) => w.replaceAll('{image}', image)),
    stdin: image && !usesImage ? `The picture is the file ${image}.\n\n${prompt}` : prompt,
  };
}

/** A short, plain reason a run failed, for her to pass on. */
export function whyItFailed(name: string, _tool: LocalTool, run: { code: number | null; stdout: string; stderr: string; timedOut: boolean }): string {
  const said = `${run.stderr}\n${run.stdout}`;
  if (run.timedOut) return `${name} took too long to answer`;
  if (/not logged in|log ?in|sign ?in|auth|401|unauthori[sz]ed|api key/i.test(said)) {
    return `${name} isn't signed in or authorized on this computer`;
  }
  if (/rate limit|usage limit|quota|429|limit reached/i.test(said)) return `${name} has hit its usage limit for now`;
  return `${name} couldn't answer just now`;
}

/** The environment with `folder` first on PATH, under the name it already has (Windows says "Path"). */
export function withFolderOnPath(env: NodeJS.ProcessEnv, folder: string, delimiter = path.delimiter): NodeJS.ProcessEnv {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  return { ...env, [key]: [folder, env[key] ?? ''].filter(Boolean).join(delimiter) };
}

/** One of their tools, ready to run. */
export interface Local {
  tool: LocalTool;
  name: string;
  /** Its answer to `prompt`, about the picture (JPEG) when given; throws with a short reason when it can't. */
  run(prompt: string, options?: { jpeg?: Buffer; long?: boolean; signal?: AbortSignal }): Promise<string>;
}

function buildLocal(tool: LocalTool, programName: string, program: string, custom: string): Local {
  const name = path.basename(programName).replace(/\.(exe|cmd|bat)$/i, '');
  return {
    tool,
    name,
    async run(prompt, options = {}) {
      const folder = mkdtempSync(path.join(os.tmpdir(), 'heysimp-mind-'));
      try {
        let image = '';
        if (options.jpeg) {
          image = path.join(folder, 'screen.jpg');
          writeFileSync(image, options.jpeg, { mode: 0o600 });
        }
        const outFile = path.join(folder, 'answer.txt');
        const { args, stdin } = runArgs(tool, prompt, image, outFile, custom);
        const run = await runProgram(program, args, stdin, folder, options.long ? LONG_TIMEOUT_MS : QUICK_TIMEOUT_MS, options.signal);
        const answer = run.stdout;
        if (run.code === 0 && answer.trim()) return answer.trim();
        throw new Error(whyItFailed(name, tool, run));
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    },
  };
}

/** Their tool, or null when it isn't on this computer. Non-blocking for Electron's main process. */
export async function localToolAsync(tool: LocalTool, custom = ''): Promise<Local | null> {
  const programName = splitCommand(custom)[0] ?? '';
  if (!programName) return null;
  const program = await findProgramAsync(programName);
  return program ? buildLocal(tool, programName, program, custom) : null;
}

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

function runProgram(program: string, args: string[], stdin: string, cwd: string, timeoutMs: number, signal?: AbortSignal): Promise<Run> {
  if (signal?.aborted) {
    return Promise.resolve({ code: null, stdout: '', stderr: 'aborted', timedOut: false });
  }
  return new Promise((resolve) => {
    const spec = resolveSpawn(program, args);
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const posixGroup = process.platform !== 'win32';
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(spec.file, spec.args, {
        cwd,
        detached: posixGroup,
        windowsHide: true,
        windowsVerbatimArguments: spec.windowsVerbatimArguments,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...withFolderOnPath(process.env, path.dirname(program)), HEYSIMP_HEADLESS: '1' },
      });
    } catch (failure) {
      resolve({ code: null, stdout: '', stderr: String(failure), timedOut: false });
      return;
    }
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    const stop = () => {
      const pid = child.pid;
      if (process.platform === 'win32' && pid) {
        try {
          spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).unref();
        } catch {
          // Fall back to direct kill below.
        }
      }
      try {
        if (posixGroup && pid) process.kill(-pid, 'SIGTERM');
        else child.kill('SIGTERM');
      } catch {
        try { child.kill('SIGTERM'); } catch { /* Already gone. */ }
      }
      if (!killTimer) {
        killTimer = setTimeout(() => {
          try {
            if (posixGroup && pid) process.kill(-pid, 'SIGKILL');
            else child.kill('SIGKILL');
          } catch {
            try { child.kill('SIGKILL'); } catch { /* Already gone. */ }
          }
        }, 2_000);
        killTimer.unref?.();
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    signal?.addEventListener('abort', stop, { once: true });
    child.stdout?.on('data', (d: Buffer) => {
      if (stdout.length < MAX_OUTPUT) stdout += d.toString('utf8');
    });
    child.stderr?.on('data', (d: Buffer) => {
      if (stderr.length < MAX_OUTPUT) stderr += d.toString('utf8');
    });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(stdin);
    const done = (code: number | null) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      signal?.removeEventListener('abort', stop);
      resolve({ code, stdout, stderr, timedOut });
    };
    child.on('error', (failure) => {
      stderr += String(failure);
      done(null);
    });
    child.on('close', (code) => done(code));
  });
}
