import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { JSDOM } from 'jsdom'
import { deferred } from '../../fixtures/index.ts'
import { openSceneStore } from '../storage/index.ts'
import { openModuleLibrary } from '../library/index.ts'
import { activityManager, starterUpdate } from '../host/activity.ts'
import type { ActivityTools } from '../host/live.ts'
import { playerPanel } from '../ui/activities/player.ts'
import { liveControls } from '../ui/activities/live.ts'

const file = 'examples/match/battlegrounds.heymod'
const denied = (): never => { throw Error('This service should be off.') }

test('a bundled update targets the older local starter through review, preserving rollback and catalog copies', t => {
  const db = openSceneStore(':memory:')
  t.after(() => db.close())
  const library = openModuleLibrary(db)
  const bytes = readFileSync(file)
  const previous = JSON.parse(bytes.toString())
  previous.edition = '1.1.0'
  delete previous.recipe.reader.fields.secondsLeft
  for (const row of previous.recipe.reader.rows) {
    if (row.id === 'hand' || row.id === 'lobby') row.when = 'recruit'
  }
  const older = Buffer.from(JSON.stringify(previous))
  const id = library.confirm(library.preview(older).reviewId)
  const installed = library.state().installed
  const starter = {
    id: installed[0].qualifiedId,
    title: 'Battlegrounds',
    edition: String(JSON.parse(bytes.toString()).edition),
    read: () => bytes,
  }
  assert.equal(starterUpdate(starter, installed), id)
  assert.equal(starterUpdate(starter, [{ ...installed[0], origin: 'catalog' }]), undefined)
  assert.equal(starterUpdate(starter, [...installed, ...installed]), undefined)
  const review = library.preview(starter.read(), starterUpdate(starter, installed))
  assert.equal(review.operation, 'update')
  assert.equal(library.state().installed[0].edition, '1.1.0')
  library.confirm(review.reviewId)
  assert.equal(starterUpdate(starter, library.state().installed), undefined)
  assert.equal(library.state().installed[0].previousEdition, '1.1.0')
})

// An invented frame with the two green edges of three centered choice cards.
// No game assets, screen access, model or provider required.
function bitmap(clear: boolean) {
  const width = 960, height = 540
  const pixels = Buffer.alloc(4 * width * height)
  if (clear) {
    for (const i of [-1, 0, 1]) for (const edge of [-.13, .13]) {
      const x = Math.round(width / 2 + (i * .359 + edge) * height)
      for (let y = 162; y <= 338; y++) pixels[(y * width + x) * 4 + 1] = 243
    }
  }
  return { width, height, pixels }
}

async function fixture(t: TestContext, replies: object[] = [], preview = false) {
  const db = openSceneStore(':memory:')
  const library = openModuleLibrary(db)
  const installationId = library.confirm(library.preview(readFileSync(file)).reviewId)
  const picked: (() => Promise<string | undefined>)[] = []
  const images: Buffer[] = []
  const copies: Buffer[] = []
  const files = { choose: async () => picked.length ? picked.shift()!() : file, confirmAssets: denied }
  let clear = true
  let requests = 0
  const model = replies.length ? 'test-vision' : ''
  const host = activityManager(library, () => {}, files, {
    files, localOnly: () => true, voice: () => undefined, character: denied, playback: denied,
    equipment: { electron: { nativeImage: { createFromBuffer(bytes: Buffer) {
      copies.push(bytes)
      const frame = bitmap(clear)
      const image = {
        isEmpty: () => false, getSize: () => ({ width: frame.width, height: frame.height }),
        toBitmap() { images.push(frame.pixels); return frame.pixels },
        crop: () => image, toJPEG: () => Buffer.from('only for the mock model'),
      }
      return image
    } } } } as unknown as ActivityTools['equipment'],
    local: {
      checkText: model ? async () => ({ writers: [{ model, availability: { status: 'ready' } }] }) : denied,
      ollama: async () => {
        requests++
        const reply = await replies.shift()
        if (!reply) return denied()
        const message = { role: 'assistant', content: JSON.stringify(reply) }
        return { status: 200, bytes: Buffer.from(JSON.stringify({ done: true, message })) }
      },
    } as unknown as ActivityTools['local'],
  })
  t.after(() => { host.close(); db.close() })
  await host.act({ type: 'start', installationId })
  assert.equal(host.setup()?.builtInReader, true)
  const { document } = new JSDOM().window
  await host.configure({ type: 'local' })
  liveControls(document).draw(document.body, host.setup()!, denied)
  const choose = Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Analyze a screenshot')
  assert.equal(choose?.disabled, false)
  if (model) {
    clear = preview
    await host.configure({ type: 'check' })
  }
  await host.configure({ type: 'choose', input: 'image', speech: false, persona: false, model })
  const run = () => host.view().run!
  const { runId } = run()
  assert.equal(run().status, 'pending')
  assert.equal(images.length, 0)
  assert.equal(requests, 0)
  assert.equal(run().snapshot, undefined)
  assert.ok(run().routes?.every(route => route.destination.kind === 'device'))
  assert.match(run().limits!, /Only screenshots you choose/)
  await host.act({ type: 'allow', mode: 'company', runId, goal: '' })
  await setImmediate()
  return { host, runId, run, copies, images, picked, document, requests: () => requests,
    visible(value: boolean) { clear = value }, next: () => host.act({ type: 'next', runId }) }
}

test('local pictures respect approval, cancellation, unreadable frames, repeat detection and revoke during a picker', async t => {
  const f = await fixture(t)
  const { host, runId, run, picked, images, copies } = f
  assert.equal(run().canChoosePicture, true)
  assert.match(run().caption!, /can’t read the choices/)
  assert.deepEqual(run().snapshot?.rows.choices, [null, null, null])
  const next = f.next
  picked.push(async () => undefined)
  await next()
  assert.equal(run().snapshot?.revision, 1)
  await host.act({ type: 'next', runId: 'another' })
  assert.equal(images.length, 1)
  f.visible(false)
  await next()
  assert.match(host.view().notice!, /No clear board/)
  assert.equal(run().snapshot, undefined)
  assert.equal(run().caption, undefined)
  f.visible(true)
  await next()
  assert.equal(run().snapshot?.revision, 2)
  assert.ok(run().caption)
  const pending = deferred<string>()
  picked.push(() => pending.promise)
  const waiting = next()
  await host.act({ type: 'revoke', runId })
  pending.resolve(file)
  await waiting
  assert.equal(run().status, 'stopped')
  assert.equal(run().snapshot, undefined)
  assert.equal(images.length, 3)
  assert.equal(copies.length, 3)
  assert.ok([...copies, ...images].every(buffer => buffer.every(b => b === 0)))
  assert.equal(f.requests(), 0)
})

test('a second chosen picture uses the earlier build, retains details on redraw, and answers locally', async t => {
  const slots = (...names: string[]) => names.map((name, i) => ({ name, center: .2 + .2 * i, confidence: 1 }))
  const { host, run, runId, next, requests, document } = await fixture(t, [
    { facts: { phase: 'recruit', gold: 1 }, confidence: { phase: .98, gold: .98 },
      rows: { warband: slots('Sewer Rat') } },
    { facts: { phase: 'choice' }, confidence: { phase: .98 },
      rows: { choices: slots('Bonker', 'Titus Rivendare', 'Drakkari Enchanter') } },
  ])
  const panel = playerPanel(document)
  const draw = () => document.body.replaceChildren(panel.draw(run(), label => {
    const button = document.createElement('button')
    button.textContent = label
    return button
  }, denied))
  draw()
  assert.match(document.body.textContent!, /Choose next picture/)
  document.querySelector('details')!.open = true
  await next()
  draw()
  assert.match(document.querySelector('blockquote')!.textContent!, /option 2.*Titus.*last visible warband/)
  const cards = Array.from(document.querySelectorAll('details')).find(d => d.textContent?.includes('Reference notes'))
  assert.ok(cards?.open)
  assert.match(cards.textContent!, /Titus Rivendare/)
  await host.act({ type: 'askOpen', runId })
  const { snapshotId, revision } = run().pinned!
  await host.act({ type: 'ask', runId, revision, snapshotId, question: 'What does option 2 do?' })
  assert.match(run().caption!, /Titus.*Deathrattle/)
  assert.equal(requests(), 2)
  await host.act({ type: 'finish', runId })
  assert.equal(run().canChoosePicture, undefined)
  await next()
  assert.equal(requests(), 2)
})

test('an optional slow vision pass cannot block a local caption or overwrite a correction', async t => {
  const remote = deferred<object>()
  const { host, runId, run, requests } = await fixture(t, [remote.promise], true)
  assert.match(run().caption!, /can’t read the choices/)
  assert.equal(requests(), 1)
  const { snapshotId, revision } = run().snapshot!
  await host.act({ type: 'correctOpen', runId })
  await host.act({ type: 'correct', runId, revision, snapshotId, row: 'choices', slot: 2, value: 'Bonker' })
  assert.match(run().caption!, /Bonker/)
  const choices = ['Sewer Rat', 'Titus Rivendare', 'Lullabot'].map((name, i) => ({
    name, center: .25 * (i + 1), confidence: 1,
  }))
  remote.resolve({ facts: { phase: 'choice' }, confidence: { phase: 1 }, rows: { choices } })
  await setImmediate()
  assert.equal(run().canChoosePicture, true)
  assert.equal(run().snapshot!.rows.choices[1], 'Bonker')
  assert.match(run().caption!, /Bonker/)
})
