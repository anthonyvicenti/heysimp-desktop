import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { win32 } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

import { parseSkydiveSample, SKYDIVE_DETECTOR } from '../src/main/skydiveProbe';

const bounds = { x: -1075, y: -120, width: 284, height: 52 };
const bar = { id: '341:29994', bounds };

test('Skydive probe retains physical bounds, filters output and respects the read switch', () => {
  const line = JSON.stringify({
    ...bar, bounds: { ...bounds, name: 'ignored' }, input: 'ignored', reply: '  Ça marche!  ',
  }) + '\r';
  assert.deepEqual(parseSkydiveSample(line, false), bar);
  assert.deepEqual(parseSkydiveSample(line, true), { ...bar, reply: 'Ça marche!' });
  for (const reply of [' ', 5, null, 'x'.repeat(2001)]) {
    assert.deepEqual(parseSkydiveSample(JSON.stringify({ ...bar, reply }), true), bar);
  }
});

test('Skydive probe distinguishes an idle heartbeat from malformed output', () => {
  assert.equal(parseSkydiveSample('null\r', true), null);
  const invalid = [
    '', '}', '[]', 'false', ' '.repeat(16_385) + 'null', JSON.stringify({ ...bar, id: 'ChatGPT' }),
    ...[{ x: '9' }, { y: -5.5 }, { width: -10 }, { height: 0 }, { y: 99_000_000 }].map(patch =>
      JSON.stringify({ ...bar, bounds: { ...bounds, ...patch } })),
  ];
  for (const line of invalid) assert.equal(parseSkydiveSample(line, true), undefined);
});

// Exercise the actual Windows helper without enumerating windows or reading
// any controls on the test machine.
test('Windows Skydive detector requires the right process, surface and response markers',
  { skip: process.platform !== 'win32' }, async () => {
    const ps = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const script = SKYDIVE_DETECTOR + `
      $result = @{
        bar = [SkydiveProbe]::Kind('ChatGPT', 'Skydive', $true)
        label = [SkydiveProbe]::Kind('ChatGPT', 'ChatGPT – Skydive', $true)
        own = [SkydiveProbe]::Kind('ChatGPT-Skydive', '', $false)
        note = [SkydiveProbe]::Kind('Skydive', 'Skydive Overlay', $true)
        chat = [SkydiveProbe]::Kind('ChatGPT', 'Skydive', $false)
        mention = [SkydiveProbe]::Kind('ChatGPT', 'Skydive for Windows', $true)
        settings = [SkydiveProbe]::Kind('Skydive', 'Skydive Settings', $true)
        browser = [SkydiveProbe]::Kind('chrome', 'Skydive', $true)
        prompt = [SkydiveProbe]::Reply('Repeat HeySimp says: Hello!', $false)
        plain = [SkydiveProbe]::Reply('Hello!', $false)
        role = [SkydiveProbe]::Reply('Hello!', $true)
        marked = [SkydiveProbe]::Reply('HeySimp says: Voilà.', $false)
        empty = [SkydiveProbe]::Reply('HeySimp says:  ', $true)
        long = [SkydiveProbe]::Reply(('a' * 2001), $true)
      }
      ConvertTo-Json -InputObject $result -Compress
    `;
    const { stdout } = await promisify(execFile)(
      ps, ['-NoProfile', '-NonInteractive', '-NoLogo', '-Command', script], { timeout: 15_000, windowsHide: true },
    );
    assert.deepEqual(JSON.parse(stdout), {
      bar: 'bar', label: 'bar', own: 'bar', note: 'note',
      chat: null, mention: null, settings: null, browser: null,
      prompt: null, plain: null, role: 'Hello!', marked: 'Voilà.', empty: null, long: null,
    });
  });
