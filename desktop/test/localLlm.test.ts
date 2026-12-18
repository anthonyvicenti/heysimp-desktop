import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { deflateRawSync, gzipSync } from 'node:zlib';

import { findModelOptionById, tierSpec } from '../src/lib/hardware';
import { buildLlamaServerArgs, extractTarGzRuntimeFiles, extractZipRuntimeFiles, LocalLlm } from '../src/main/localLlm';

/** Builds a valid ZIP buffer for testing stored + deflated extraction and path/symlink guards. */
function makeZip(entries: { name: string; content: Buffer; deflate?: boolean; symlink?: boolean }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const payload = entry.deflate ? deflateRawSync(entry.content) : entry.content;
    const method = entry.deflate ? 8 : 0;

    const local = Buffer.alloc(30 + nameBuf.length + payload.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(entry.content.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    payload.copy(local, 30 + nameBuf.length);
    locals.push(local);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(entry.content.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    if (entry.symlink) central.writeUInt32LE((0o120777 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);

    offset += local.length;
  }

  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, eocd]);
}

function makeTarGz(entries: { name: string; content: Buffer; typeflag?: string }[]): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const header = Buffer.alloc(512);
    Buffer.from(entry.name, 'utf8').copy(header, 0, 0, Math.min(100, entry.name.length));
    Buffer.from(entry.content.length.toString(8).padStart(11, '0') + '\0', 'ascii').copy(header, 124);
    header[156] = (entry.typeflag ?? '0').charCodeAt(0);
    blocks.push(header);
    const padLen = Math.ceil(entry.content.length / 512) * 512;
    const body = Buffer.alloc(padLen);
    entry.content.copy(body, 0);
    if (padLen > 0) blocks.push(body);
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

function streamBody(lines: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
}

function makeTemp(t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'heysimp-llm-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('LocalLlm detects Ollama models, streams pull progress, and streams chat deltas + sentences', async (t) => {
  const dir = makeTemp(t);
  const request: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/api/tags')) {
      return Response.json({ models: [{ name: 'gemma4:e4b', size: 5_000_000_000 }] });
    }
    if (url.endsWith('/api/pull')) {
      return new Response(streamBody([
        JSON.stringify({ status: 'downloading', total: 100, completed: 50 }) + '\n',
        JSON.stringify({ status: 'success', total: 100, completed: 100 }) + '\n',
      ]));
    }
    if (url.endsWith('/api/chat')) {
      return new Response(streamBody([
        JSON.stringify({ message: { content: 'Hey, I am ready to help you right now! ' } }) + '\n',
        JSON.stringify({ message: { content: 'What are we playing today?' }, done: true }) + '\n',
      ]));
    }
    return new Response('not found', { status: 404 });
  };

  const llm = new LocalLlm(dir, { request });
  t.after(() => llm.close());

  const check = await llm.checkOllama();
  assert.equal(check.running, true);
  assert.deepEqual(check.models, ['gemma4:e4b']);

  const fractions: number[] = [];
  await llm.pullOllamaModel('gemma4:e4b', 'http://127.0.0.1:11434', (f) => fractions.push(f));
  assert.ok(fractions.includes(0.5));
  assert.equal(fractions.at(-1), 1);

  const deltas: string[] = [];
  const sentences: string[] = [];
  const reply = await llm.chatStreamOllama(
    'http://127.0.0.1:11434',
    'gemma4:e4b',
    [{ role: 'user', content: 'Hi' }],
    { onDelta: (d) => deltas.push(d), onSentence: (s) => sentences.push(s) },
  );
  assert.equal(reply, 'Hey, I am ready to help you right now! What are we playing today?');
  assert.equal(deltas.length, 2);
  assert.deepEqual(sentences, ['Hey, I am ready to help you right now!', 'What are we playing today?']);
});

test('LocalLlm validates GGUF magic header on download and rejects non-GGUF payloads', async (t) => {
  const dir = makeTemp(t);
  const badRequest: typeof fetch = async () => new Response(Buffer.from('NOT_GGUF_DATA'), {
    status: 200,
    headers: { 'content-length': '13' },
  });
  const llmBad = new LocalLlm(dir, { request: badRequest });
  t.after(() => llmBad.close());

  const opt = { ...tierSpec('no_gpu').primary, ggufUrl: 'http://127.0.0.1:9999/test.gguf' };
  await assert.rejects(() => llmBad.downloadGguf(opt), /valid GGUF/);
  assert.deepEqual(llmBad.listInstalledGgufs(), []);

  const goodBytes = Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(64)]);
  const goodRequest: typeof fetch = async () => new Response(goodBytes, {
    status: 200,
    headers: { 'content-length': String(goodBytes.length) },
  });
  const llmGood = new LocalLlm(dir, { request: goodRequest });
  t.after(() => llmGood.close());

  const saved = await llmGood.downloadGguf(opt);
  assert.ok(saved.endsWith(opt.ggufFilename));
  assert.deepEqual(llmGood.listInstalledGgufs(), [opt.ggufFilename]);
});

test('LocalLlm enforces loopback URLs for Ollama', async (t) => {
  const dir = makeTemp(t);
  const llm = new LocalLlm(dir);
  t.after(() => llm.close());
  assert.equal(llm.status().backend, 'llama_server');
  await assert.rejects(() => llm.checkOllama('https://remote.example.com:11434'));
});

test('extractZipRuntimeFiles and extractTarGzRuntimeFiles extract only allowlisted runtime files and block traversal/symlinks', () => {
  const zip = makeZip([
    { name: 'build/bin/llama-server.exe', content: Buffer.from('MZ-SERVER'), deflate: true },
    { name: 'build/bin/ggml-vulkan.dll', content: Buffer.from('MZ-VULKAN'), deflate: false },
    { name: '../evil.dll', content: Buffer.from('BAD') },
    { name: 'build/bin/link.dll', content: Buffer.from('LINK'), symlink: true },
    { name: 'README.md', content: Buffer.from('docs') },
  ]);
  const winFiles = extractZipRuntimeFiles(zip, 'win32');
  assert.deepEqual([...winFiles.keys()].sort(), ['ggml-vulkan.dll', 'llama-server.exe']);
  assert.equal(winFiles.get('llama-server.exe')?.toString('utf8'), 'MZ-SERVER');
  assert.equal(winFiles.get('ggml-vulkan.dll')?.toString('utf8'), 'MZ-VULKAN');

  const tgz = makeTarGz([
    { name: 'llama-b5500/llama-server', content: Buffer.from('ELF-SERVER') },
    { name: 'llama-b5500/libllama.so.0', content: Buffer.from('ELF-SO') },
    { name: 'llama-b5500/evil-link.so', content: Buffer.from('SYM'), typeflag: '2' },
    { name: '../../escape.so', content: Buffer.from('BAD') },
    { name: 'llama-b5500/notes.txt', content: Buffer.from('ignore') },
  ]);
  const linuxFiles = extractTarGzRuntimeFiles(tgz, 'linux');
  assert.deepEqual([...linuxFiles.keys()].sort(), ['libllama.so.0', 'llama-server']);
  assert.equal(linuxFiles.get('llama-server')?.toString('utf8'), 'ELF-SERVER');
});

test('LocalLlm.ensureLlamaServer auto-downloads, extracts, deduplicates, and blocks untrusted download hosts', async (t) => {
  const dir = makeTemp(t);
  const zipBytes = makeZip([
    { name: 'llama-b5500/llama-server.exe', content: Buffer.from('MZ-FAKE-LLAMA'), deflate: true },
    { name: 'llama-b5500/ggml.dll', content: Buffer.from('MZ-DLL'), deflate: true },
  ]);
  let downloadHits = 0;

  const request: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/releases/latest')) {
      return Response.json({
        assets: [
          { name: 'llama-b5500-bin-win-vulkan-x64.zip', browser_download_url: 'http://127.0.0.1:9998/llama-win-vulkan.zip' },
          { name: 'llama-b5500-bin-win-cpu-x64.zip', browser_download_url: 'http://127.0.0.1:9998/llama-win-cpu.zip' },
        ],
      });
    }
    if (url.endsWith('/llama-win-vulkan.zip')) {
      downloadHits += 1;
      return new Response(zipBytes, {
        status: 200,
        headers: { 'content-length': String(zipBytes.length) },
      });
    }
    return new Response('not found', { status: 404 });
  };

  const llm = new LocalLlm(dir, {
    request,
    llamaReleaseApiUrl: 'http://127.0.0.1:9998/releases/latest',
    platform: 'win32',
    arch: 'x64',
  });
  t.after(() => llm.close());

  assert.equal(llm.hasLlamaServer(), false);
  const [p1, p2] = await Promise.all([
    llm.ensureLlamaServer({ preferGpu: true }),
    llm.ensureLlamaServer({ preferGpu: true }),
  ]);
  assert.equal(p1, p2);
  assert.equal(downloadHits, 1);
  assert.equal(llm.hasLlamaServer(), true);
  assert.equal(readFileSync(p1, 'utf8'), 'MZ-FAKE-LLAMA');
  assert.equal(existsSync(path.join(path.dirname(p1), 'ggml.dll')), true);

  // Untrusted download host in release metadata must be blocked.
  const dirBad = makeTemp(t);
  const llmBad = new LocalLlm(dirBad, {
    request: async () => Response.json({
      assets: [{ name: 'llama-b5500-bin-win-vulkan-x64.zip', browser_download_url: 'https://evil.example.com/llama.zip' }],
    }),
    llamaReleaseApiUrl: 'http://127.0.0.1:9998/releases/latest',
    platform: 'win32',
    arch: 'x64',
  });
  t.after(() => llmBad.close());
  await assert.rejects(() => llmBad.ensureLlamaServer({ preferGpu: true }), /untrusted/i);
});

test('LocalLlm.ensureLlamaServer scans releases array and skips assetless stable tags and drafts', async (t) => {
  const dir = makeTemp(t);
  const zipBytes = makeZip([
    { name: 'llama-server.exe', content: Buffer.from('MZ-B13385'), deflate: true },
    { name: 'ggml-vulkan.dll', content: Buffer.from('MZ-VK'), deflate: true },
  ]);

  const request: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('/releases?per_page=')) {
      return Response.json([
        {
          tag_name: 'v1.2.0',
          prerelease: false,
          draft: false,
          assets: [{ name: 'nightly-tag.txt', browser_download_url: 'http://127.0.0.1:9998/nightly-tag.txt' }],
        },
        {
          tag_name: 'b13399-draft',
          prerelease: true,
          draft: true,
          assets: [{ name: 'llama-b13399-bin-win-vulkan-x64.zip', browser_download_url: 'http://127.0.0.1:9998/draft.zip' }],
        },
        {
          tag_name: 'b13385',
          prerelease: true,
          draft: false,
          assets: [
            { name: 'cudart-llama-bin-win-cuda-13.5-x64.zip', browser_download_url: 'http://127.0.0.1:9998/cudart.zip' },
            { name: 'llama-b13385-bin-win-vulkan-x64.zip', browser_download_url: 'http://127.0.0.1:9998/b13385-vulkan.zip' },
          ],
        },
      ]);
    }
    if (url.endsWith('/b13385-vulkan.zip')) {
      return new Response(zipBytes, { status: 200, headers: { 'content-length': String(zipBytes.length) } });
    }
    return new Response('not found', { status: 404 });
  };

  const llm = new LocalLlm(dir, {
    request,
    llamaReleaseApiUrl: 'http://127.0.0.1:9998/releases?per_page=15',
    platform: 'win32',
    arch: 'x64',
  });
  t.after(() => llm.close());

  const bin = await llm.ensureLlamaServer({ preferGpu: true });
  assert.equal(readFileSync(bin, 'utf8'), 'MZ-B13385');
  assert.equal(existsSync(path.join(path.dirname(bin), 'ggml-vulkan.dll')), true);
});

test('buildLlamaServerArgs sets single-slot, flash-attn, q8_0 KV on GPU, and reasoning off by default', () => {
  const gpuArgs = buildLlamaServerArgs({
    port: 12345,
    modelPath: 'C:\\models\\gemma-4-e4b-it-Q4_K_M.gguf',
    ctxSize: 8192,
    gpuLayers: 99,
  });
  assert.ok(gpuArgs.includes('-np') && gpuArgs[gpuArgs.indexOf('-np') + 1] === '1');
  assert.ok(gpuArgs.includes('-fa') && gpuArgs[gpuArgs.indexOf('-fa') + 1] === 'on');
  assert.ok(gpuArgs.includes('-ctk') && gpuArgs[gpuArgs.indexOf('-ctk') + 1] === 'q8_0');
  assert.ok(gpuArgs.includes('-ctv') && gpuArgs[gpuArgs.indexOf('-ctv') + 1] === 'q8_0');
  assert.ok(gpuArgs.includes('--reasoning') && gpuArgs[gpuArgs.indexOf('--reasoning') + 1] === 'off');
  assert.ok(gpuArgs.includes('--reasoning-budget') && gpuArgs[gpuArgs.indexOf('--reasoning-budget') + 1] === '0');

  const cpuArgs = buildLlamaServerArgs({
    port: 12345,
    modelPath: 'C:\\models\\gemma-4-e4b-it-Q4_K_M.gguf',
    ctxSize: 4096,
    gpuLayers: 0,
  });
  assert.equal(cpuArgs.includes('-ctk'), false);
  assert.ok(cpuArgs.includes('--reasoning'));

  const compatArgs = buildLlamaServerArgs({
    port: 12345,
    modelPath: 'C:\\models\\gemma-4-e4b-it-Q4_K_M.gguf',
    mmprojPath: 'C:\\models\\mmproj-google_gemma-4-E4B-it-f16.gguf',
    ctxSize: 8192,
    gpuLayers: 99,
    compatibleOnly: true,
  });
  assert.equal(compatArgs.includes('--reasoning'), false);
  assert.equal(compatArgs.includes('-ctk'), false);
  assert.ok(compatArgs.includes('-np'));
  assert.ok(
    compatArgs.includes('--mmproj') &&
    compatArgs[compatArgs.indexOf('--mmproj') + 1] === 'C:\\models\\mmproj-google_gemma-4-E4B-it-f16.gguf',
  );
});

test('LocalLlm disables thinking on llama-server & Ollama, deduplicates concurrent boots, and falls back on older llama-server flags', async (t) => {
  const dir = makeTemp(t);
  const llmDir = path.join(dir, 'llm');
  const binDir = path.join(llmDir, 'bin');
  mkdirSync(binDir, { recursive: true });
  const binName = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  writeFileSync(path.join(binDir, binName), 'stub');
  writeFileSync(path.join(llmDir, 'gemma-4-e4b-it-Q4_K_M.gguf'), Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(32)]));

  const spawnedArgs: string[][] = [];
  let healthCalls = 0;
  let chatPayload: Record<string, unknown> | null = null;
  let ollamaPayload: Record<string, unknown> | null = null;

  const fakeSpawn = ((cmd: string, args: readonly string[] = []) => {
    if (cmd === 'taskkill') return Object.assign(new EventEmitter(), { unref: () => undefined });
    spawnedArgs.push([...args]);
    const proc = Object.assign(new EventEmitter(), {
      pid: 1000 + spawnedArgs.length,
      stderr: new EventEmitter(),
      kill: () => {
        proc.emit('exit', 0);
        return true;
      },
    });
    // First spawn simulates an older llama-server rejecting `--reasoning`.
    if (spawnedArgs.length === 1) {
      queueMicrotask(() => {
        proc.stderr.emit('data', Buffer.from('error: invalid argument: --reasoning\n'));
        proc.emit('exit', 1);
      });
    }
    return proc;
  }) as unknown as typeof import('node:child_process').spawn;

  const request: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/health')) {
      healthCalls += 1;
      return new Response('ok', { status: healthCalls >= 2 ? 200 : 503 });
    }
    if (url.endsWith('/v1/chat/completions')) {
      chatPayload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(streamBody([
        'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Hey! Ready to play.' } }] }) + '\n',
        'data: [DONE]\n',
      ]));
    }
    if (url.endsWith('/api/chat')) {
      ollamaPayload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(streamBody([
        JSON.stringify({ message: { content: 'Fast reply!' }, done: true }) + '\n',
      ]));
    }
    return new Response('not found', { status: 404 });
  };

  const llm = new LocalLlm(dir, { request, spawn: fakeSpawn });
  t.after(() => llm.close());

  // Two concurrent callers (e.g. pre-warm + user turn) share ONE startup and recover from unknown flags.
  const [p1, p2] = await Promise.all([
    llm.startLlamaServer('gemma-4-e4b-it-Q4_K_M.gguf', { ctxSize: 8192, gpuLayers: 99 }),
    llm.startLlamaServer('gemma-4-e4b-it-Q4_K_M.gguf', { ctxSize: 8192, gpuLayers: 99 }),
  ]);
  assert.equal(p1, p2);
  assert.equal(spawnedArgs.length, 2);
  assert.ok(spawnedArgs[0]!.includes('--reasoning'));
  assert.equal(spawnedArgs[1]!.includes('--reasoning'), false);
  assert.ok(spawnedArgs[1]!.includes('-np'));

  const llamaReply = await llm.chatStreamLlamaServer([{ role: 'user', content: 'Hi' }]);
  assert.equal(llamaReply, 'Hey! Ready to play.');
  const sentChat = chatPayload as Record<string, unknown> | null;
  assert.equal(sentChat?.reasoning_budget, 0);
  assert.deepEqual(sentChat?.chat_template_kwargs, { enable_thinking: false });
  assert.equal(sentChat?.max_tokens, 384);

  const ollamaReply = await llm.chatStreamOllama('http://127.0.0.1:11434', 'gemma4:e4b', [{ role: 'user', content: 'Hi' }]);
  assert.equal(ollamaReply, 'Fast reply!');
  const sentOllama = ollamaPayload as Record<string, unknown> | null;
  assert.equal(sentOllama?.think, false);
  assert.deepEqual(sentOllama?.options, { num_predict: 384 });
});

test('LocalLlm downloads companion mmproj for vision models, excludes mmproj from model list, and restarts llama-server with --mmproj', async (t) => {
  const dir = makeTemp(t);
  const llmDir = path.join(dir, 'llm');
  const binDir = path.join(llmDir, 'bin');
  mkdirSync(binDir, { recursive: true });
  const binName = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  writeFileSync(path.join(binDir, binName), 'stub');

  const gemmaOpt = {
    ...tierSpec('moderate_gpu').primary,
    ggufUrl: 'http://127.0.0.1:9997/google_gemma-4-E4B-it-Q4_K_M.gguf',
    mmprojUrl: 'http://127.0.0.1:9997/mmproj-google_gemma-4-E4B-it-f16.gguf',
  };
  const goodGguf = Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(64)]);
  const spawnedArgs: string[][] = [];
  let mmprojDownloads = 0;

  const fakeSpawn = ((cmd: string, args: readonly string[] = []) => {
    if (cmd === 'taskkill') return Object.assign(new EventEmitter(), { unref: () => undefined });
    spawnedArgs.push([...args]);
    const proc = Object.assign(new EventEmitter(), {
      pid: 2000 + spawnedArgs.length,
      stderr: new EventEmitter(),
      kill: () => {
        proc.emit('exit', 0);
        return true;
      },
    });
    return proc;
  }) as unknown as typeof import('node:child_process').spawn;

  const request: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/health')) return new Response('ok', { status: 200 });
    if (url.endsWith('/mmproj-google_gemma-4-E4B-it-f16.gguf')) {
      mmprojDownloads += 1;
      return new Response(goodGguf, { status: 200, headers: { 'content-length': String(goodGguf.length) } });
    }
    if (url.endsWith('/google_gemma-4-E4B-it-Q4_K_M.gguf')) {
      return new Response(goodGguf, { status: 200, headers: { 'content-length': String(goodGguf.length) } });
    }
    return new Response('not found', { status: 404 });
  };

  const llm = new LocalLlm(dir, { request, spawn: fakeSpawn });
  t.after(() => llm.close());

  // 1) Pre-existing text-only Gemma 4 E4B boots without --mmproj first.
  writeFileSync(path.join(llmDir, gemmaOpt.ggufFilename), goodGguf);
  assert.equal(llm.installedMmprojFor(gemmaOpt.ggufFilename), null);
  await llm.startLlamaServer(gemmaOpt.ggufFilename, { ctxSize: 8192, gpuLayers: 99 });
  assert.equal(spawnedArgs.length, 1);
  assert.equal(spawnedArgs[0]!.includes('--mmproj'), false);

  // 2) Downloading mmproj on demand (deduplicated) hides mmproj from listInstalledGgufs()
  //    and causes the next startLlamaServer() call to restart with --mmproj.
  const [m1, m2] = await Promise.all([llm.downloadMmproj(gemmaOpt), llm.downloadMmproj(gemmaOpt)]);
  assert.equal(m1, m2);
  assert.equal(mmprojDownloads, 1);
  assert.deepEqual(llm.listInstalledGgufs(), [gemmaOpt.ggufFilename]);
  const mmprojPath = llm.installedMmprojFor(gemmaOpt.ggufFilename);
  assert.ok(mmprojPath && mmprojPath.endsWith(gemmaOpt.mmprojFilename!));

  await llm.startLlamaServer(gemmaOpt.ggufFilename, { ctxSize: 8192, gpuLayers: 99 });
  assert.equal(spawnedArgs.length, 2);
  const idx = spawnedArgs[1]!.indexOf('--mmproj');
  assert.ok(idx !== -1 && spawnedArgs[1]![idx + 1] === mmprojPath);
});

test('LocalLlm downloads multi-part split GGUF shards + mmproj and only reports ready once every shard exists', async (t) => {
  const dir = makeTemp(t);
  const llmDir = path.join(dir, 'llm');
  const qwen4Base = findModelOptionById('qwen4-35b-a3b');
  assert.ok(qwen4Base?.extraShards?.length);
  const qwen4Opt = {
    ...qwen4Base,
    ggufUrl: 'http://127.0.0.1:9996/Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf',
    extraShards: [
      {
        filename: qwen4Base.extraShards[0]!.filename,
        url: 'http://127.0.0.1:9996/Qwen4-35B-A3B-UD-Q4_K_M-00002-of-00002.gguf',
      },
    ],
    mmprojUrl: 'http://127.0.0.1:9996/mmproj-F16.gguf',
  };
  const goodGguf = Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(64)]);
  const fetched: string[] = [];

  const request: typeof fetch = async (input) => {
    const url = String(input);
    fetched.push(url);
    return new Response(goodGguf, { status: 200, headers: { 'content-length': String(goodGguf.length) } });
  };

  const llm = new LocalLlm(dir, { request });
  t.after(() => llm.close());

  // Partial install (only shard 1 present) must NOT report as installed yet.
  mkdirSync(llmDir, { recursive: true });
  writeFileSync(path.join(llmDir, qwen4Opt.ggufFilename), goodGguf);
  assert.deepEqual(llm.listInstalledGgufs(), []);

  // Full download skips already-valid shard 1, fetches shard 2 + mmproj, and lists only shard 1 as the model.
  const saved = await llm.downloadGguf(qwen4Opt);
  assert.equal(saved, path.join(llmDir, qwen4Opt.ggufFilename));
  assert.deepEqual(fetched, [
    'http://127.0.0.1:9996/Qwen4-35B-A3B-UD-Q4_K_M-00002-of-00002.gguf',
    'http://127.0.0.1:9996/mmproj-F16.gguf',
  ]);
  assert.deepEqual(llm.listInstalledGgufs(), [qwen4Opt.ggufFilename]);
  assert.equal(llm.installedMmprojFor(qwen4Opt.ggufFilename), path.join(llmDir, qwen4Opt.mmprojFilename!));
});
