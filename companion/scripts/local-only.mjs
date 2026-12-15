// Tripwire for accidental application network access in trusted tests.
// Fail the process even if an app catches the failed request and retries.
import { Socket } from 'node:net'
const local = host => ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)
let attempts = 0
function deny() {
  attempts++
  throw new Error('Connect harness rejected nonlocal traffic')
}
const fetch = globalThis.fetch
globalThis.fetch = async (request, ...args) => {
  const url = new URL(request instanceof Request ? request.url : request)
  if (!local(url.hostname)) deny()
  return fetch(request, ...args)
}
const connect = Socket.prototype.connect
Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0]
  const host = typeof first === 'object' ? first.host : args[1]
  if (typeof host === 'string' && !local(host)) deny()
  return connect.apply(this, args)
}
process.on('exit', () => {
  if (attempts) {
    process.stderr.write('Connect harness blocked external traffic\n')
    process.exitCode = 1
  }
})
