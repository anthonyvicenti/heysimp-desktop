// Exercise the same local host, reader, permission checks and caption UI
// without opening Electron. Only read the pictures passed on the command line.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { JSDOM } from 'jsdom'
import { prepareActivity } from '../../src/host/live.ts'
import { compileModule } from '../../src/packs/module.ts'
import { playerPanel } from '../../src/ui/activities/player.ts'

// Pillow substitutes for Electron's image decoder in this headless tool.
// The input path never becomes shell code or a URL.
function decode(bytes) {
  const child = spawnSync('python3', ['-I', '-c', `
import io, struct, sys
from PIL import Image
with Image.open(io.BytesIO(sys.stdin.buffer.read(${bytes.length})), formats=['PNG','JPEG','WEBP']) as im:
    if im.width * im.height > 33000000:
        raise ValueError('too large')
    im.thumbnail((3840,1440))
    sys.stdout.buffer.write(struct.pack('<II', im.width, im.height))
    sys.stdout.buffer.write(im.convert('RGBA').tobytes('raw', 'BGRA'))
`], { input: bytes, maxBuffer: 24 * 1024 * 1024, timeout: 5000 })
  if (child.status !== 0) throw Error('Use PNG, JPEG or WebP and install Python 3 with Pillow.')
  const data = child.stdout
  const width = data.readUInt32LE(0), height = data.readUInt32LE(4)
  if (data.length !== 8 + width * height * 4) throw Error('Incomplete picture.')
  return { getSize: () => ({ width, height }), isEmpty: () => false, toBitmap: () => data.subarray(8) }
}

export async function* reviewPictures(pictures) {
  const paths = [...pictures]
  const plan = compileModule(readFileSync(new URL('./battlegrounds.heymod', import.meta.url)))
  const { document } = new JSDOM().window
  const panel = playerPanel(document)
  const unavailable = () => { throw Error('Only the offline picture reader is available.') }
  const setup = prepareActivity({
    local: { ollama: unavailable, checkText: unavailable },
    equipment: { electron: { nativeImage: { createFromBuffer: decode } } },
    files: { choose: async () => paths.shift() },
    voice: () => undefined, character: unavailable, playback: unavailable, localOnly: () => true,
    changed() {}, lost(message) { throw Error(message) },
  }, { plan, runId: 'local', generation: 1, installationId: 'example' })

  let run
  try {
    while (paths.length) {
      const start = performance.now()
      if (!run) {
        await setup.act({ type: 'local' })
        const review = await setup.act({ type: 'choose', input: 'image', model: '', speech: false, persona: false })
        if (!review) throw Error('Choose a supported picture up to 8 MiB. Check that python3 -I can import PIL.')
        run = setup.begin('company', '', () => {})
        run.start()
        await setImmediate()
      } else {
        if (!setup.details().canChoosePicture) throw Error('This activity ended.')
        await setup.nextPicture()
      }
      const view = run.active.view()
      const surface = panel.draw(view, () => document.createElement('button'), unavailable)
      document.body.replaceChildren(surface)
      const caption = surface.querySelector('blockquote')?.textContent
      const elapsed = performance.now() - start
      yield {
        milliseconds: Math.round(elapsed), caption, message: setup.details().message,
        facts: view.snapshot?.facts, rows: view.snapshot?.rows, notes: view.notes,
      }
    }
  } finally {
    if (run) run.active.stop()
    else setup.release()
  }
}

if (import.meta.main) {
  const paths = process.argv.slice(2)
  if (!paths.length) throw Error('Usage: node examples/match/review.mjs picture.png [next-picture.jpg ...]')
  for await (const result of reviewPictures(paths)) {
    console.log(JSON.stringify(result, null, 2))
    if (!result.caption || result.milliseconds >= 10000) process.exitCode = 1
  }
}
