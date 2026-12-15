import { randomBytes, timingSafeEqual } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import type { Readable } from 'node:stream'

export const lineLimit = 64 * 1024

function privateTemp(windows: boolean) {
  if (!windows) return tmpdir()
  // Use the OS profile even when the helper inherited a different TEMP.
  const home = userInfo().homedir
  if (!/^[a-z]:[\\/]/i.test(home)) throw Error('Use a local Windows profile.')
  return join(home, 'AppData', 'Local', 'Temp')
}

/** A Windows pipe name can be visible to other users. Require a second, one-use
 * proof from the user's profile, never passed in the prompt or arguments. */
export function adviserPipe(endpoint: string, windows = process.platform === 'win32', root = privateTemp(windows)) {
  if (!/^[a-f0-9]{24}$/.test(endpoint)) throw Error('Unsupported activity connection.')
  const folder = join(root, 'hs-' + endpoint)
  const file = join(folder, 'proof')
  function path() {
    if (windows) return '\\\\.\\pipe\\heysimp-activity-' + endpoint
    const stat = lstatSync(folder)
    if (!process.getuid || !stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
      throw Error('Use a private activity connection.')
    }
    const address = join(folder, 'agent')
    if (Buffer.byteLength(address) > 100) throw Error('Temporary directory is too long for local activities.')
    return address
  }
  function hello(client: string, resume = false) {
    const header = { hello: client, protocol: 1 }
    if (!windows && !resume) return header
    if (!lstatSync(folder).isDirectory()) throw Error('Invalid activity directory.')
    const info = lstatSync(file)
    if (!info.isFile() || info.nlink !== 1 || info.size !== 32) throw Error('Invalid activity proof.')
    return { ...header, proof: readFileSync(file).toString('hex') }
  }
  function create() {
    mkdirSync(folder, { mode: 0o700 })
    let proof: Buffer | undefined
    function forget() {
      if (!proof) return
      proof.fill(0)
      proof = undefined
      try { unlinkSync(file) } catch { /* The proof has already been invalidated. */ }
    }
    function remove() {
      forget()
      try { rmdirSync(folder) } catch { /* Never recursively remove unexpected files. */ }
    }
    // Each subsequent short command must present a fresh private proof.
    // Only the desktop writes it. Never send it to the AI or put it in argv.
    function renew() {
      if (proof || !lstatSync(folder).isDirectory()) throw Error('Invalid activity proof.')
      const bytes = randomBytes(32)
      writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 })
      proof = bytes
    }
    try {
      if (windows) renew()
    } catch (error) {
      remove()
      throw error
    }
    function accept(value: Record<string, unknown>, client: string, resume = false) {
      if (value.hello !== client || value.protocol !== 1) return false
      if (!windows && !resume && !proof) return Object.keys(value).length === 2
      if (!proof || Object.keys(value).length !== 3 || typeof value.proof !== 'string' ||
        !/^[a-f0-9]{64}$/.test(value.proof) || !timingSafeEqual(Buffer.from(value.proof, 'hex'), proof)) return false
      forget()
      return true
    }
    return { accept, remove, renew }
  }
  return { path, hello, create }
}

export function socketPath(endpoint: string) {
  return adviserPipe(endpoint).path()
}

export function adviserHello(endpoint: string, client: string) {
  return adviserPipe(endpoint).hello(client)
}

export function lines(input: Readable, accept: (value: unknown) => void, fail: () => void, limit = lineLimit) {
  let pending = Buffer.alloc(0)
  function data(chunk: Buffer) {
    let start = 0
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start)
      const part = chunk.subarray(start, end === -1 ? chunk.length : end)
      if (pending.length + part.length > limit) return fail()
      pending = Buffer.concat([pending, part])
      if (end === -1) break
      const frame = pending
      pending = Buffer.alloc(0)
      start = end + 1
      if (!frame.length) continue
      try { accept(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(frame).replace(/^\uFEFF/, ''))) }
      catch { return fail() }
    }
  }
  input.on('data', data)
  return () => { input.off('data', data); pending = Buffer.alloc(0) }
}
