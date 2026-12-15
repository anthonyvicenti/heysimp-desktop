import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { compileModule } from '../packs/module.ts'
import { recruitSeconds } from './countdown.ts'
import { readBoard } from './reader.ts'
import type { Bitmap } from './stats.ts'

// Hand-drawn lettering on a blank bitmap, including a small Refresh price.
// No screenshot, portrait, network or desktop access.
const font: Record<string, string[]> = {
  '0': [
    '    ####    ', '  ########  ', ' ###  ##### ', ' ##    #### ',
    '###    #### ', '###     ####', '####    ####', '####    ####',
    '####    ####', '####     ###', ' ####    ###', ' ####    ## ',
    ' #####  ### ', ' ########## ', '  ########  ', '    ####    ',
  ],
  '1': [
    '   ###  ', '  ####  ', ' #####  ', '######  ',
    ' #####  ', ' #####  ', ' #####  ', ' #####  ',
    ' #####  ', ' #####  ', ' #####  ', ' #####  ',
    ' #####  ', ' #####  ', ' ###### ', '########',
  ],
  '2': [
    '    ####    ', '  ########  ', ' ###  ##### ', '####   #####',
    '####   #####', '#####  #####', '#####  #### ', ' ###  ##### ',
    '      ####  ', '      ###   ', '    ####    ', '   ####    #',
    '  ##########', ' ###########', ' ###########', '  ######### ',
  ],
  '4': [
    '       ###  ', '      ####  ', '     #####  ', '    ######  ',
    '    ######  ', '   #######  ', '  ##  ####  ', '  ##  ####  ',
    ' ##   ####  ', '##    ####  ', '############', '############',
    '      ####  ', '      ####  ', '     ###### ', '     ###### ',
  ],
  s: [
    '   ######   ', '  ######### ', ' ###    ### ', '####    ##  ',
    '#####       ', '######      ', ' ########   ', ' #########  ',
    '   ######## ', '    ########', '       #####', ' ##     ####',
    '####    ####', '########### ', ' #########  ', '   ######   ',
  ],
}

const red = [5, 5, 249, 255], white = [245, 249, 253, 255]
function clock(text: string, color = red, offset = 0, refresh = true, firstShift = 0) {
  const width = 1460, height = 823
  const image: Bitmap = { width, height, data: new Uint8Array(width * height * 4) }
  function paint(char: string, cx: number, top: number, w: number, h: number, ink: number[]) {
    const rows = font[char]
    for (let y = 0; y < h; y++) {
      const row = rows[Math.floor((y + 0.5) * rows.length / h)]
      for (let x = 0; x < w; x++) {
        if (row[Math.floor((x + 0.5) * row.length / w)] !== '#') continue
        const px = width / 2 + cx + x - Math.floor(w / 2)
        image.data.set(ink, (width * (top + y) + px) * 4)
      }
    }
  }
  if (refresh) paint('1', 128, 109, 6, 15, white)
  for (let i = 0; i < text.length; i++) {
    const cx = 453 + offset + 18 * (i - (text.length - 1) / 2) + (i === 0 ? firstShift : 0)
    if (text[i] === 's') paint('s', cx, 372, 14, 18, color)
    else if (text[i] !== ' ') paint(text[i], cx, 369, text[i] === '1' ? 8 : 15, 21, color)
  }
  return image
}

test('reads visible seconds on red and white timers, including zero and three digits', () => {
  assert.equal(recruitSeconds(clock('4s')), 4)
  assert.equal(recruitSeconds(clock('12s')), 12)
  assert.equal(recruitSeconds(clock('20s', white)), 20)
  assert.equal(recruitSeconds(clock('42s', white)), 42)
  assert.equal(recruitSeconds(clock('102s', white)), 102)
  assert.equal(recruitSeconds(clock('0s')), 0)
})

test('requires a seconds suffix, aligned digits and a recognized Recruit layout', () => {
  for (const label of ['12', '1s2', '12 ', ' 2s', '1 s', '02s', 's']) {
    assert.equal(recruitSeconds(clock(label)), undefined, label)
  }
  assert.equal(recruitSeconds(clock('12s', red, 0, false)), undefined)
  assert.equal(recruitSeconds(clock('12s', red, 9)), undefined)
  assert.equal(recruitSeconds(clock('12s', red, -9)), undefined)
})

test('reads faint strokes but leaves a partial digit and conflicting timers unknown', () => {
  assert.equal(recruitSeconds(clock('12s', [42, 55, 140, 255])), 12)
  assert.equal(recruitSeconds(clock('42s', [144, 146, 149, 255])), 42)
  const obscured = clock('4s')
  for (let y = 369; y < 390; y++) {
    const p = (y * obscured.width + obscured.width / 2 + 436) * 4
    obscured.data.fill(0, p, p + 5 * 4)
  }
  assert.equal(recruitSeconds(obscured), undefined)
  // The right edge of a covered 4 can resemble a 1 shifted toward the 0.
  assert.equal(recruitSeconds(clock('10s', white, -3)), 10)
  assert.equal(recruitSeconds(clock('10s', white, -3, true, 3)), undefined)

  const conflict = clock('')
  const row = conflict.width * 4
  const label = (text: string, color: number[]) => clock(text, color).data.subarray(row * 369, row * 390)
  conflict.data.set(label('12s', red), row * 350)
  assert.equal(recruitSeconds(conflict), 12)
  conflict.data.set(label('42s', white), row * 373)
  assert.equal(recruitSeconds(conflict), undefined)
})

test('abstains on tiny, malformed and blank captures', () => {
  assert.equal(recruitSeconds({ width: 16, height: 9, data: new Uint8Array(16 * 9 * 4) }), undefined)
  assert.equal(recruitSeconds({ width: 1920, height: 1080, data: new Uint8Array(1) }), undefined)
  assert.equal(recruitSeconds(clock('')), undefined)
})

test('a verified Recruit screen only exposes its timer to an edition declaring secondsLeft', () => {
  const spec = compileModule(readFileSync('examples/match/battlegrounds.heymod')).document.recipe.reader
  const frame = { runId: 'r', sourceId: 's', sequence: 1, generation: 1, atMs: 0 }
  const image = clock('12s')
  assert.equal(readBoard(frame, image, spec), undefined)
  // Refresh and Freeze have violet backgrounds and gold emblems.
  for (const [x, y] of [[127, 159], [211, 135]]) {
    for (let dy = -25; dy <= 25; dy++) {
      for (let dx = -25; dx <= 25; dx++) {
        const color = Math.max(Math.abs(dx), Math.abs(dy)) <= 11 ? [23, 189, 234, 255] : [148, 22, 137, 255]
        image.data.set(color, ((y + dy) * image.width + image.width / 2 + x + dx) * 4)
      }
    }
  }
  const current = readBoard(frame, image, spec)
  assert.equal(current?.facts.phase, 'recruit')
  assert.equal(current?.facts.secondsLeft, 12)

  const fields = { ...spec.fields }
  delete fields.secondsLeft
  const legacy = readBoard(frame, image, { ...spec, fields })
  assert.equal(legacy?.facts.phase, 'recruit')
  assert.ok(legacy && !Object.hasOwn(legacy.facts, 'secondsLeft'))
})
