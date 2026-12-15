import test from 'node:test'
import assert from 'node:assert/strict'
import { adviserPrompt } from './adviserPrompt.ts'

const endpoint = 'b7'.repeat(12)
test('Windows Codex uses a persistent redirected-stdio session without Start-Process', () => {
  const { prompt, version } = adviserPrompt('Codex', endpoint, "C:\\Jamie’s PC\\O'Neil\\modules",
    "C:\\Program Files\\HeySimp.exe", 'win32', '0.5.16')
  const [title, instructions, command, approval] = prompt.split('\n')
  assert.equal(version, '0.5.16')
  assert.match(title, /HeySimp 0\.5\.16.*Codex/)
  assert.match(instructions, /Windows PowerShell.*exec_command, tty=true.*yield_time_ms=2000/)
  assert.ok(command.includes("[Diagnostics.ProcessStartInfo]::new('C:\\Program Files\\HeySimp.exe'"))
  assert.ok(command.includes(`'"C:\\Jamie’’s PC\\O''Neil\\modules\\agent-helper.cjs" ${endpoint} codex --session'`))
  assert.match(command, /RedirectStandardInput = \$true/)
  assert.match(command, /RedirectStandardOutput = \$true/)
  assert.match(command, /EnvironmentVariables\['ELECTRON_RUN_AS_NODE'\] = '1'/)
  assert.match(command, /\[Environment\]::Exit\(\$p\.ExitCode\)/)
  assert.doesNotMatch(command, /Start-Process|Out-Host|RunAs|ExecutionPolicy/)
  assert.match(approval, /do not escalate automatically.*ask me in chat for my explicit one-time confirmation/i)
  assert.match(approval, /Only after I confirm in chat, request normal one-time execution approval/)
  assert.match(prompt, /Codes match.*Start watching/)
  assert.match(prompt, /Do not install tools/)
  assert.doesNotMatch(prompt, /--(?:pair|interactive|next|reply|stop)\b/)
  assert.doesNotMatch(prompt, /heysimp\.mjs|config\.toml|--install|\bmcp\b/i)
  assert.throws(() => adviserPrompt('Codex', endpoint, 'C:\\bad"dir', 'C:\\app.exe', 'win32'))
})

test('Codex stays on one persistent session for jobs, corrections and Stop on every platform', () => {
  for (const { prompt } of [
    adviserPrompt('Codex', endpoint, 'C:\\modules', 'C:\\HeySimp.exe', 'win32', '0.5.16'),
    adviserPrompt('Codex', endpoint, '/Users/demo/modules', '/Applications/HeySimp', 'darwin', '0.5.16'),
    adviserPrompt('Codex', endpoint, '/a/b', '/app', 'linux', '0.5.8\ninjected'),
  ]) {
    assert.equal(prompt.split(endpoint).length, 2)
    assert.equal(prompt.split('--session').length, 2)
    assert.match(prompt, /exec_command, tty=true.*session_id/)
    assert.match(prompt, /write_stdin on that same live session_id/)
    assert.match(prompt, /empty chars.*yield_time_ms=5000.*Keep waiting/)
    assert.match(prompt, /"jobId".*newline.*write_stdin/)
    assert.match(prompt, /"blocked".*correct/)
    assert.match(prompt, /"stop":true.*"terminal-required".*Never reconnect/)
    assert.doesNotMatch(prompt, /--(?:pair|interactive|next|reply|stop)\b|injected|separate approval/)
  }
})

test('Claude Code and Antigravity retain short commands and in-chat sandbox confirmation', () => {
  const results = [
    adviserPrompt('Claude Code', endpoint, 'C:\\modules', 'C:\\HeySimp.exe', 'win32'),
    adviserPrompt('Claude Code', endpoint, '/modules', '/app', 'linux', '0.5.8\ninjected'),
    adviserPrompt('Antigravity', endpoint, 'C:\\modules', 'C:\\HeySimp.exe', 'win32'),
  ]
  for (const { prompt, version } of results) {
    assert.equal(version, undefined)
    assert.doesNotMatch(prompt, /before the first attempt|injected/)
    assert.match(prompt, /JSON even on failure/)
    assert.match(prompt, /"permission-denied".*stop unless retryable is true.*sandbox/)
    assert.match(prompt, /ask me in chat for explicit one-time confirmation.*normal approval prompt only after I confirm/)
    assert.match(prompt, /If denied or the retry fails, stop/)
    assert.match(prompt, /After "pairing", never repeat --pair/)
  }
})

test('both agents receive private one-run commands and malformed paths never enter a prompt', () => {
  const { prompt } = adviserPrompt('Claude Code', endpoint, "/Users/a b/c'work", '/app/HeySimp', 'darwin')
  assert.ok(prompt.includes("'/Users/a b/c'\\''work/agent-helper.cjs'"))
  assert.ok(prompt.includes("'" + endpoint + "' 'claude' --pair"))
  assert.throws(() => adviserPrompt('Codex', 'not an endpoint', '/dir', '/app', 'linux'))
  assert.throws(() => adviserPrompt('Claude Code', endpoint, '/dir\nother', '/app', 'linux'))
  assert.throws(() => adviserPrompt('Claude Code', endpoint, 'working directory', '/app', 'linux'))
})
