import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hoverCenters, hoveredMinion } from './hover.ts'
import portraits from './portraits.json' with { type: 'json' }

// Use abstract swatches from the bundled fingerprints and synthetic frames.
function raised(name: string, golden: boolean, height = 882) {
  const width = Math.round(height * 16 / 9)
  const data = new Uint8Array(width * height * 4)
  const image = { width, height, data }
  const x = Math.round(width / 2 + height * .15)
  const paint = (cx: number, cy: number, w: number, h: number, rgb: number[]) => {
    for (let j = Math.round((cy - h / 2) * height); j < Math.round((cy + h / 2) * height); j++) {
      for (let i = Math.round((cx - w / 2) * height); i < Math.round((cx + w / 2) * height); i++) {
        data.set([rgb[2], rgb[1], rgb[0]], 4 * (j * width + x + i))
      }
    }
  }
  for (const side of [-1, 1]) {
    paint(side * .152, .71, .014, .32, [80, 230, 70])
    paint(side * .122, .65, .024, .10, golden ? [237, 185, 65] : [100, 80, 70])
  }
  paint(0, .855, .21, .10, golden ? [68, 56, 48] : [194, 167, 130])
  paint(-.112, .554, .055, .058, [144, 34, 133])
  paint(-.112, .554, .014, .014, [245, 200, 32])
  const bytes = Buffer.from(portraits.find(row => row[0] === name)![1], 'base64')
  const color = (n: number) => 128 + ((n % 2 ? bytes[n >> 1] & 15 : bytes[n >> 1] >> 4) - 7) * 12
  const step = .27 * .07
  for (let j = -4; j <= 4; j++) {
    for (let i = -3; i <= 3; i++) {
      const k = ((j + 4) * 7 + i + 3) * 3
      paint(i * step, .64 + j * step, step, step, [color(k), color(k + 1), color(k + 2)])
    }
  }
  return { image, x, paint }
}

test('a single raised minion is read independently of resolution, frame color and identity', () => {
  for (const height of [428, 882, 1440]) {
    for (const [name, golden] of [['Glim Guardian', true], ['Sewer Rat', false]] as const) {
      const { image, x } = raised(name, golden, height)
      const result = hoveredMinion(image)
      assert.ok(result)
      assert.equal(result.name, name)
      assert.equal(result.golden, golden)
      assert.ok(Math.abs(result.x - x) <= 1)
    }
  }
})

test('a raised spell retains its center without turning into a minion, even with similar art', () => {
  const { image, x, paint } = raised('Glim Guardian', false)
  paint(-.112, .554, .06, .06, [255, 163, 22])
  const centers = hoverCenters(image)
  assert.equal(centers.length, 1)
  assert.ok(Math.abs(centers[0] - x) <= 1)
  assert.equal(hoveredMinion(image), undefined)
})

test('partial foil, covered text, shared portraits and unreadable art leave the card unknown', () => {
  const { image, paint } = raised('Sewer Rat', true)
  paint(-.122, .65, .024, .10, [73, 61, 50])
  assert.equal(hoveredMinion(image), undefined)
  paint(-.122, .65, .024, .10, [237, 185, 65])
  paint(0, .855, .21, .10, [0, 0, 0])
  assert.equal(hoveredMinion(image), undefined)
  paint(0, .855, .21, .10, [68, 56, 48])
  paint(0, .64, .16, .20, [120, 120, 120])
  assert.equal(hoveredMinion(image), undefined)
  assert.equal(hoveredMinion(raised('Scourfin', false).image), undefined)
})

test('one green edge, multiple plausible frames and truncated images cannot identify a held minion', () => {
  const { image, paint } = raised('Glim Guardian', true)
  paint(-.456, .71, .014, .32, [80, 230, 70])
  assert.equal(hoverCenters(image).length, 2)
  assert.equal(hoveredMinion(image), undefined)
  paint(-.152, .71, .02, .32, [0, 0, 0])
  assert.deepEqual(hoverCenters(image), [])
  assert.deepEqual(hoverCenters({ ...image, data: image.data.subarray(0, 12) }), [])
})
