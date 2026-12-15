import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readHand } from './hand.ts'

// High contrast type swatches from a separate binarization of the English
// title and body. The numeral is hand drawn. No card art or screenshot.
function popup(shift = 0, lift = 0) {
  const width = 1192, height = 671
  const data = new Uint8Array(width * height * 4)
  const image = { width, height, data }
  function paint(x: number, y: number, w: number, h: number, ink: number[]) {
    for (let py = y; py < y + h; py++) {
      for (let px = x; px < x + w; px++) data.set(ink, 4 * (py * width + px + shift))
    }
  }
  function line(x: number, y: number, rows: string[], size = 2, light = false) {
    for (const [j, row] of rows.entries()) {
      const bits = [...row].map(ch => parseInt(ch, 16).toString(2).padStart(4, '0')).join('')
      for (let i = 0; i < bits.length; ++i) {
        const level = (bits[i] === '1') === light ? 226 : 21
        paint(x + size * i, y + size * j, size, size, [level, level, level])
      }
    }
  }
  for (const x of [465, 669]) paint(x, 400, 6, 196, [40, 230, 55])
  line(509, 489 - lift, [
    '0000000f0000000', '000030048000000', '082013049d00000', '70a695872528802',
    '33249605b0a2dde', '1326932c98b2916', '113600700203934',
  ], 2, true)
  paint(510, 562, 122, 36, [226, 226, 226])
  line(513, 564, [
    '00000000000000', '3a000000008000', '2ecdab663430d8', '279f6fe12aad54',
    '2f7b7f452aad54', '3bbfd7452aad54', '304c8300080080',
  ])
  line(515, 582, ['c003c0001f00', '800190208d20', 'bef8bfffcd7e', 'aaa89ffd4d7c', 'aaa8ab5d4d5c', 'a6a8bb7d4d74'])
  return { image, paint, line }
}

test('a held reward requires a minion Discover and uses only its verified printed tier', () => {
  const { image, line, paint } = popup()
  assert.deepEqual(readHand(image), ['Triple Reward'])
  line(611, 582, ['7e','7e','60','60','7c','7e','07','07','07','e7','7e','3c'], 1)
  assert.deepEqual(readHand(image), ['Triple Reward [tier 5]'])
  line(611, 582, ['3c','7e','e7','e7','e7','e7','7f','3f','07','e7','7e','3c'], 1)
  assert.deepEqual(readHand(image), ['Triple Reward'])
  paint(510, 562, 120, 16, [226, 226, 226])
  assert.equal(readHand(image), undefined)
})

test('the reward needs a readable title, an active outline and no other cards beside the popup', () => {
  for (const [x, y, w, h] of [[509, 489, 120, 14], [465, 400, 6, 196], [441, 643, 20, 19]]) {
    const { image, paint } = popup()
    paint(x, y, w, h, [170, 170, 170])
    assert.equal(readHand(image), undefined)
  }
})

test('the second card can be a raised reward with a shifted ribbon and a separate obscured first slot', () => {
  const { image, paint, line } = popup(44, 4)
  line(611, 582, ['7e','7e','60','60','7c','7e','07','07','07','e7','7e','3c'], 1)
  assert.equal(readHand(image), undefined)
  // Coordinates within the shifted popup fixture.
  paint(445, 582, 16, 16, [151, 31, 161])
  paint(450, 586, 6, 6, [42, 174, 228])
  paint(442, 609, 6, 53, [30, 235, 41])
  paint(463, 650, 46, 18, [141, 170, 204])
  assert.equal(readHand(image), undefined)
  paint(452, 642, 18, 4, [245, 245, 245])
  assert.deepEqual(readHand(image), [null, 'Triple Reward [tier 5]'])
  paint(450, 586, 6, 6, [135, 154, 169])
  assert.deepEqual(readHand(image), [null, 'Triple Reward [tier 5]'])
  paint(450, 586, 6, 6, [151, 31, 161])
  assert.equal(readHand(image), undefined)
  paint(450, 586, 6, 6, [42, 174, 228])
  paint(420, 625, 12, 34, [127, 165, 180])
  assert.equal(readHand(image), undefined)
})

test('a covered minion needs a visible name fragment, Magnetic text and a tier marker', () => {
  const width = 1811, height = 991
  const data = new Uint8Array(width * height * 4)
  const image = { width, height, data }
  function rect(x: number, y: number, w: number, h: number, color: number[]) {
    for (let i = y; i < y + h; ++i)
      for (let j = x; j < x + w; ++j) data.set(color, 4 * (width * i + j))
  }
  function text(x: number, y: number, rows: string[], color: number[]) {
    rows.forEach((row, j) => {
      const pixels = [...row].map(ch => parseInt(ch, 16).toString(2).padStart(4, '0')).join('')
      for (let i = 0; i < pixels.length; i++) if (pixels[i] === '1') rect(x + i, y + j, 1, 1, color)
    })
  }
  for (const edge of [774, 1077]) rect(edge, 525, 10, 360, [45, 241, 51])
  rect(744, 896, 8, 85, [47, 212, 51])
  rect(749, 856, 23, 24, [135, 37, 142])
  rect(755, 862, 11, 11, [36, 206, 252])
  rect(768, 961, 90, 30, [120, 153, 183])
  text(756, 948, ['000004860','200004c05','160004d85','133364d86','1349244c0',
    '1e5124c00','166120000','3b3900000','000180000'], [242, 242, 242])
  assert.deepEqual(readHand(image), [null, null])
  text(790, 978, ['000000080','330000280','3767736b8','375555ea8','3f7757ea0',
    '2fd454ea8','2bf753398','000580000','000700000'], [15, 16, 24])
  assert.deepEqual(readHand(image), ['Replicating Menace', null])
  rect(756, 947, 40, 12, [20, 20, 20])
  rect(759, 951, 21, 5, [240, 240, 240])
  assert.deepEqual(readHand(image), [null, null])
  rect(749, 856, 23, 24, [20, 20, 20])
  assert.equal(readHand(image), undefined)
})
