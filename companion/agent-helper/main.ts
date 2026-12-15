import { openPipe, serve } from './mcp.ts'
import { relay } from './interactive.ts'
import { command } from './command.ts'
import { startSession } from './session.ts'

function finished(failed: boolean) {
  process.stdin.pause()
  process.stdin.unref?.()
  process.stdin.destroy()
  const code = failed ? 1 : 0
  process.exitCode = code
  // On Windows, a TTY or pipe stdin handle can keep the libuv event loop alive
  // even after pause()/unref(). Flush stdout and exit explicitly.
  const exitNow = () => process.exit(code)
  if (process.stdout.writableFinished || process.stdout.destroyed) return exitNow()
  const timer = setTimeout(exitNow, 250)
  timer.unref?.()
  process.stdout.write('', exitNow)
}

async function runCommand(endpoint: string, client: string, flag: string) {
  const result = await command(endpoint, client, flag)
  const failed = result.status === 'permission-denied' || result.status === 'pairing-missing' || result.status === 'unavailable'
  process.stdout.write(JSON.stringify(result) + '\n')
  finished(failed)
}

try {
  const [endpoint, client, ...extra] = process.argv.slice(2)
  if (!endpoint || !client) throw Error('Missing connection.')
  if (!extra.length) serve(endpoint, client, process.stdin, process.stdout, () => finished(false))
  else if (extra.length === 1 && extra[0] === '--session' && client === 'codex') {
    startSession(endpoint, process.stdin, process.stdout, finished)
  } else if (extra.length === 1 && extra[0] === '--interactive') {
    relay(openPipe(endpoint, client), process.stdin, process.stdout, finished)
  } else if (extra.length === 1) {
    void runCommand(endpoint, client, extra[0])
  } else throw Error('Unsupported option.')
} catch {
  process.stderr.write('Use Connect in HeySimp to create a new private activity connection.\n')
  process.exitCode = 1
}
