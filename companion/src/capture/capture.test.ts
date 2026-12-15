import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import type { NativeImage } from 'electron'
import { deferred } from '../../fixtures/index.ts'
import type { Candidate, SourceFrame } from '../contracts/modules.ts'
import { captureFrames, captureSupport, eligible, matchTargetWindows } from './index.ts'
import { sampleWidth, sampleHeight, sampleVideo, stableChange } from './change.ts'

test('only a non-companion window on a supported display can be offered', () => {
  assert.ok(captureSupport('linux', ':264', false).available)
  assert.equal(captureSupport('linux', ':264', true).available, false)
  assert.equal(captureSupport('linux', '', false).available, false)
  const windows = captureSupport('win32', '', false)
  assert.equal(windows.available, true)
  assert.match(windows.reason, /Experimental Windows preview/)
  assert.equal(captureSupport('darwin', '', false).available, false)
  const own = ['window:4:1', 'window:2:0']
  for (const id of ['screen:1:0', 'window:0:0', 'window:4:0', 'window:1:1', 'window:2:0', 'window:1:0#link']) {
    assert.equal(eligible(id, own), false)
  }
  assert.equal(eligible('window:20:0', own), true)
})

test('a resized window settles before analysis. Cursor, timer and duplicate noise stay local, blank frames pause', () => {
  const filter = stableChange()
  const colors = new Uint8ClampedArray(sampleWidth * sampleHeight * 4)
  const frame = { width: 640, height: 360, colors }
  assert.equal(filter.compare(frame), 'blank')
  colors.fill(220, 0, colors.length / 2)
  assert.equal(filter.compare(frame), 'settling')
  assert.equal(filter.compare(frame), 'changed')
  const noise = colors.slice()
  noise.fill(0, 0, sampleWidth * 4 * 2)
  noise.fill(0, sampleWidth * 4 * 10, sampleWidth * 4 * 10 + 32)
  assert.equal(filter.compare({ ...frame, colors: noise }), 'unchanged')
  const resized = { ...frame, width: 800, height: 450 }
  assert.equal(filter.compare(resized), 'settling')
  assert.equal(filter.compare(resized), 'changed')
  const changed = colors.slice()
  changed.fill(255, changed.length * .75)
  assert.equal(filter.compare({ ...resized, colors: changed }), 'settling')
  assert.equal(filter.compare({ ...resized, colors: changed }), 'changed')
  assert.equal(filter.compare({ ...resized, colors: new Uint8ClampedArray(colors.length) }), 'blank')
  assert.equal(filter.compare(resized), 'settling')
  assert.equal(filter.compare(resized), 'changed')
})

const image = { isEmpty: () => false } as NativeImage
function source() {
  const events: Candidate[] = []
  const reads: { frame: SourceFrame; signal: AbortSignal; respond(extra?: Partial<Candidate>): void; fail(): void }[] = []
  const paused: boolean[] = []
  const errors: string[] = []
  let granted = true
  let time = 0
  const timers = new Set<() => void>()
  const frames = captureFrames('pinned', {
    runId: 'run', generation: 3, now: () => ++time, allowed: () => granted,
    read(frame, _image, signal) {
      const reply = deferred<Candidate>()
      reads.push({
        frame, signal,
        respond(extra) { reply.resolve({ ...frame, facts: { step: frame.sequence }, ...extra }) },
        fail() { reply.reject(Error('Unavailable')) },
      })
      return reply.promise
    },
    deliver(candidate) { events.push(candidate) },
    paused(value) { paused.push(value) },
    lost(message) { errors.push(message) },
  }, (callback, delay) => {
    assert.equal(delay, 30000)
    timers.add(callback)
    return () => timers.delete(callback)
  })
  return { frames, events, paused, reads, errors, timers, revoke() { granted = false } }
}

test('while a read is pending only the latest replacement survives. Its time is the capture time', async () => {
  const { frames, reads, events, timers } = source()
  for (let i = 0; i < 100; i++) frames.accept(image)
  assert.deepEqual(frames.stats(), { active: 1, pending: 1, peak: 2, reads: 1, dropped: 98 })
  reads[0].respond()
  await flush()
  assert.equal(events.length, 0)
  assert.equal(reads.length, 2)
  assert.deepEqual(reads[1].frame, { sourceId: 'pinned', runId: 'run', generation: 3, sequence: 100, atMs: 100 })
  reads[1].respond()
  await flush()
  assert.equal(events[0].facts.step, 100)
  assert.equal(timers.size, 0)
  assert.equal(frames.stats().active + frames.stats().pending, 0)
})

test('obscured frames invalidate both a pending read and its queued replacement, then resume', async () => {
  const { frames, events, paused, reads } = source()
  frames.accept(image)
  frames.accept(image)
  frames.pause()
  frames.pause()
  assert.ok(reads[0].signal.aborted)
  assert.equal(frames.stats().pending, 0)
  reads[0].respond()
  await flush()
  assert.equal(events.length, 0)
  frames.accept(image)
  reads[1].respond()
  await flush()
  assert.deepEqual(paused, [true, false])
  assert.equal(events.length, 1)
})

test('a replacement cannot return the original window’s result even with a matching title', async () => {
  const { frames, events, reads } = source()
  for (const extra of [{ sourceId: 'same-title-new-window' }, { generation: 4 }, { runId: 'new' }, { atMs: 1000 }]) {
    frames.accept(image)
    reads.at(-1)!.respond(extra)
    await flush()
  }
  assert.equal(events.length, 0)
})

test('Stop, revoked grants, stalled readers and failed analysis release both frame slots and block late delivery', async () => {
  for (const cause of ['stop', 'revoke', 'timeout', 'error']) {
    const { frames, reads, events, revoke, timers, errors } = source()
    frames.accept(image)
    frames.accept(image)
    if (cause === 'stop') frames.stop()
    if (cause === 'revoke') revoke()
    if (cause === 'timeout') for (const timer of timers) timer()
    if (cause === 'error') reads[0].fail()
    reads[0].respond()
    await flush()
    assert.equal(reads[0].signal.aborted, true)
    assert.equal(frames.stats().active + frames.stats().pending, 0)
    assert.equal(timers.size, 0)
    frames.accept(image)
    assert.equal(reads.length, 1)
    assert.equal(events.length, 0)
    assert.equal(errors.length, Number(cause !== 'stop'))
  }
})

test('animated boards settle through highlights, throttle minor changes and prioritize large choices', () => {
  const filter = stableChange()
  const generic = stableChange()
  const frame = (glow: number, popup = false) => {
    const colors = new Uint8ClampedArray(sampleWidth * sampleHeight * 4)
    for (let y = 0; y < sampleHeight; y++) {
      for (let x = 0; x < sampleWidth; x++) {
        const card = popup && x > 12 && x < 80 && y > 10 && y < 42
        const sparkle = x >= 12 && x < 52 && y >= 22 && y < 27
        colors[(y * sampleWidth + x) * 4] = sparkle ? glow : card ? 250 : y * 3
      }
    }
    return { colors, width: 1600, height: 900 }
  }
  for (let i = 0; i <= 4; i++) {
    const board = frame(i % 2 ? 230 : 30)
    assert.equal(filter.compare(board, i * 250), i === 4 ? 'changed' : 'settling')
    assert.equal(generic.compare(board), 'settling')
  }
  assert.equal(filter.compare(frame(230), 1250), 'unchanged')
  assert.equal(filter.compare(frame(230, true), 1500), 'settling')
  assert.equal(filter.compare(frame(230, true), 1750), 'changed')
  assert.equal(filter.compare(frame(30, true), 2000), 'unchanged')
  assert.equal(filter.compare(frame(30, true), 7750), 'settling')
  assert.equal(filter.compare(frame(30, true), 8000), 'changed')
  assert.equal(filter.compare({ ...frame(30), colors: new Uint8ClampedArray(sampleWidth * sampleHeight * 4) }, 8100), 'blank')
  assert.equal(filter.compare(frame(30, true), 8250), 'settling')
  assert.equal(filter.compare(frame(30, true), 8500), 'changed')
})

// All three counters are much smaller than the general motion threshold.
// Model the ink and the badge backing without including any game artwork.
function counters(width: number, height: number, change = '', board = true) {
  const rgba = new Uint8ClampedArray(width * height * 4)
  const scale = height / 823
  function rect(x: number, y: number, w: number, h: number, rgb: number[]) {
    for (let row = Math.floor(y * scale); row < (y + h) * scale; row++) {
      for (let col = Math.floor(width / 2 + x * scale); col < width / 2 + (x + w) * scale; col++) {
        rgba.set(rgb, 4 * (row * width + col))
      }
    }
  }
  rect(-300, 300, 600, 200, [88, 66, 45])
  const white = [236, 242, 237]
  rect(214, 756, 5, 12, white)
  rect(235, 756, 6, 12, white)
  if (change === 'gold') rect(219, 756, 6, 4, white)
  if (change === 'other gold') rect(219, 764, 6, 4, white)
  if (change === 'glint') rect(219, 756, 5, 1, white)
  rect(-135, 104, 5, 19, [30, 210, 15])
  if (change === 'price') rect(-130, 104, 10, 6, [30, 210, 15])
  if (change !== 'unbacked') rect(-78, 147, 38, 28, [144, 53, 165])
  const yellow = [225, 190, 20]
  rect(-73, 156, 10, 10, yellow)
  if (change === 'tier' || change === 'unbacked') rect(-55, 156, 10, 10, yellow)
  const sample = sampleVideo(rgba, width, height, board)
  rgba.fill(0)
  return sample
}

test('a settled gold, upgrade or tier change can refresh the coach without waiting six seconds', () => {
  for (const [width, height] of [[1192, 671], [1920, 1080], [1804, 990]]) {
    const base = counters(width, height)
    for (const kind of ['gold', 'price', 'tier']) {
      const filter = stableChange()
      const next = counters(width, height, kind)
      assert.equal(filter.compare(base, 0), 'settling')
      assert.equal(filter.compare(base, 250), 'changed')
      assert.equal(filter.compare(next, 500), 'unchanged')
      assert.equal(filter.compare(next, 1000), 'settling')
      assert.equal(filter.compare(next, 1250), 'changed')
      assert.equal(filter.compare(next, 7500), 'unchanged')
      assert.equal(filter.compare(base, 7750), 'settling')
      assert.equal(filter.compare(base, 8000), 'changed')
    }
  }
})

test('brief flashes, rolling counters and stars without a badge do not spend a frame', () => {
  const filter = stableChange()
  const frame = (kind = '') => counters(1460, 823, kind)
  const base = frame(), gold = frame('gold'), next = frame('other gold')
  assert.equal(filter.compare(base, 0), 'settling')
  assert.equal(filter.compare(base, 250), 'changed')
  assert.equal(filter.compare(frame('glint'), 1000), 'unchanged')
  assert.equal(filter.compare(frame('unbacked'), 1250), 'unchanged')
  assert.equal(filter.compare(gold, 1500), 'settling')
  assert.equal(filter.compare(base, 1750), 'unchanged')
  assert.equal(filter.compare(gold, 2000), 'settling')
  assert.equal(filter.compare(next, 2250), 'settling')
  assert.equal(filter.compare(next, 2500), 'changed')
  assert.equal(filter.compare(gold, 3500), 'settling')
  assert.equal(filter.compare({ ...base, colors: new Uint8ClampedArray(base.colors.length) }, 3750), 'blank')
  assert.equal(filter.compare(gold, 4000), 'settling')
  assert.equal(filter.compare(gold, 4250), 'changed')
})

test('other window readers stay on the general grid, even at the same resolution', () => {
  const filter = stableChange()
  const base = counters(1460, 823, '', false)
  assert.equal(base.counters, undefined)
  assert.equal(filter.compare(base), 'settling')
  assert.equal(filter.compare(base), 'changed')
  for (const kind of ['gold', 'price', 'tier']) {
    const next = counters(1460, 823, kind, false)
    assert.equal(next.counters, undefined)
    assert.equal(filter.compare(next), 'unchanged')
  }
})

test('matchTargetWindows finds matching game windows case-insensitively without duplicates', () => {
  const open = ['Discord', 'Hearthstone', 'Chrome - Hearthstone Wiki', 'League of Legends (TM) Client', 'Hearthstone']
  assert.deepEqual(matchTargetWindows(open, ['hearthstone']), ['Hearthstone', 'Chrome - Hearthstone Wiki'])
  assert.deepEqual(matchTargetWindows(open, ['league of legends', 'league client']), ['League of Legends (TM) Client'])
  assert.deepEqual(matchTargetWindows(open, ['valorant']), [])
  assert.deepEqual(matchTargetWindows(open, undefined), [])
})
