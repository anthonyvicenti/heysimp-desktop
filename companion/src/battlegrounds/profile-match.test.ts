import { test } from 'node:test'
import assert from 'node:assert/strict'
import { profileMatch } from './profile-match.ts'

// Draw arbitrary colored textures at two scales. The enlarged texture is
// independent of list order, position of the glowing frame and profile y.
function fixture(height = 823, target = 3, zoom = 2.25) {
  const scale = height / 823
  const width = Math.round(1460 * scale)
  const data = new Uint8Array(width * height * 4)
  const image = { width, height, data }
  const centers = Array.from({ length: 8 }, (_, i) => ({
    x: width / 2 + (-505 - 1.7 * i + (i === 1 ? 25 : 0)) * scale, y: (155 + i * 71.5) * scale,
  }))
  const y = 410 * scale
  const large = { x: width / 2 - 325 * scale, y: y - 10 * scale }
  function draw(center: { x: number; y: number }, size: number, seed: number) {
    const factor = size * scale
    const radius = 19 * factor
    for (let j = Math.ceil(center.y - radius); j <= center.y + radius; j++) {
      for (let i = Math.ceil(center.x - radius); i <= center.x + radius; i++) {
        const a = (i - center.x) / factor * (seed % 2 ? 1 : -1)
        const b = (j - center.y) / factor
        const p = (j * width + i) * 4
        for (let c = 0; c < 3; c++) {
          const pattern = Math.sin((a * (2 + seed) + b * (3 + c)) / 9 + seed * c)
            + Math.cos((a * (7 - c) - b * (4 + seed)) / 12 + seed)
          data[p + c] = seed === -1 ? 90 : seed === -2 ? 120 + 4 * a + b : 125 + 50 * pattern
        }
        data[p + 3] = 255
      }
    }
  }
  for (const [i, center] of centers.entries()) draw(center, 1, i + 1)
  draw(large, zoom, target + 1)
  return { image, centers, y, draw, large }
}

test('portrait detail identifies the original slot at different screen sizes and crop scales', () => {
  for (const [height, target, zoom] of [
    [420, 6, 2.125], [540, 3, 2.25], [720, 1, 3], [823, 0, 2.5], [1080, 5, 3], [1440, 7, 3.25],
  ]) {
    const { image, centers, y } = fixture(height, target, zoom)
    assert.equal(profileMatch(image, centers, y), target)
    assert.equal(profileMatch(image, centers.toReversed(), y), 7 - target)
  }
})

test('matching ignores a bright border and rejects a second hero with the same portrait', () => {
  const { image, centers, y, draw } = fixture()
  const glow = centers[1]
  for (let j = -26; j <= 26; j++) {
    for (let i = -26; i <= 26; i++) {
      if (Math.max(Math.abs(i), Math.abs(j)) < 20) continue
      const p = (Math.round(glow.y + j) * image.width + Math.round(glow.x + i)) * 4
      image.data.set([0, 0, 255, 255], p)
    }
  }
  assert.equal(profileMatch(image, centers, y), 3)
  draw(glow, 1, 4)
  assert.equal(profileMatch(image, centers, y), undefined)
})

test('no match is safer than selecting an unrelated, covered, or low-detail portrait', () => {
  const { image, centers, y, draw, large } = fixture()
  assert.equal(profileMatch(image, centers, y + 120), undefined)
  draw(large, 2.25, 21)
  assert.equal(profileMatch(image, centers, y), undefined)
  for (const seed of [-1, -2]) {
    draw(large, 2.25, seed)
    draw(centers[3], 1, seed)
    assert.equal(profileMatch(image, centers, y), undefined)
  }
})

test('missing slots, bad coordinates and truncated frame data cannot nominate a hero', () => {
  const { image, centers, y } = fixture()
  assert.equal(profileMatch(image, centers.slice(1), y), undefined)
  assert.equal(profileMatch(image, centers, NaN), undefined)
  assert.equal(profileMatch(image, centers.with(2, { x: -5, y }), y), undefined)
  assert.equal(profileMatch({ ...image, data: image.data.subarray(1) }, centers, y), undefined)
})
