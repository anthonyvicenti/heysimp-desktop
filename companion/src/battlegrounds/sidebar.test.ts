import assert from 'node:assert/strict'
import { test } from 'node:test'
import { playersLeft, soloSidebar } from './layout.ts'
import { lobbyReader } from './lobby.ts'
import { boardInsight } from './analysis.ts'

// No captured portraits. Colored borders, a striped interior, a health
// strip or a skull are the only cues in these schematic solo standings.
function sidebar(dead: number[] = [], selves = [6], shifted = 2, width = 1460, height = 823, inset = 0) {
  const image = { width, height, data: new Uint8Array(width * height * 4) }
  const scale = height / 823
  const dark = [21, 26, 28]
  const red = [38, 32, 176]
  const blue = [160, 110, 20]
  const bone = [156, 191, 221]
  const centers = Array.from({ length: 8 }, (_, i) => ({
    x: -503 - 1.7 * i + (i === shifted ? 25 : 0),
    y: 181 + i * 71.4 + inset * (1 - i / 7),
  }))
  function rect(i: number, x: number, y: number, w: number, h: number, ink: number[]) {
    const left = width / 2 + (centers[i].x + x) * scale
    const top = (centers[i].y + y) * scale
    for (let j = Math.round(top); j < Math.round(top + h * scale); j++) {
      for (let k = Math.round(left); k < Math.round(left + w * scale); k++)
        image.data.set(ink, 4 * (j * width + k))
    }
  }
  for (let i = 0; i < centers.length; i++) {
    const rim = selves.includes(i) ? blue : red
    rect(i, -32, -51, 64, 62, rim)
    rect(i, -25, -44, 50, 50, dark)
    rect(i, -12, -42, 13, 28, [48, 174, 167])
    if (dead.includes(i)) {
      rect(i, -10, -8, 21, 14, bone)
      rect(i, -7, 6, 15, 6, bone)
      rect(i, -8, 0, 5, 5, dark)
      rect(i, 4, 0, 5, 5, dark)
    } else {
      rect(i, -23, -4, 23, 8, i % 2 ? [145, 137, 154] : dark)
      rect(i, 0, -4, 23, 8, red)
    }
  }
  return { image, centers, rect, dark }
}

test('all eight visible solo bars positively establish a full lobby and one blue player', () => {
  const { image, centers } = sidebar([], [6], 2, 2300, 1080)
  const result = soloSidebar(image)
  assert.equal(result?.players, 8)
  assert.equal(result.self, 6)
  assert.deepEqual(result.living, [0, 1, 2, 3, 4, 5, 6, 7])
  assert.equal(result.centers.length, 8)
  for (const [i, { x, y }] of result.centers.entries()) {
    assert.ok(Math.abs(x - image.width / 2 - centers[i].x * image.height / 823) < 6)
    assert.ok(Math.abs(y - (centers[i].y - 24) * image.height / 823) < 6)
  }
})

test('skulls are excluded even before the standings move them below all survivors', () => {
  const { image } = sidebar([4], [5])
  const result = soloSidebar(image)
  assert.equal(result?.players, 7)
  assert.equal(result.self, 5)
  assert.deepEqual(result.living, [0, 1, 2, 3, 5, 6, 7])
  assert.equal(playersLeft(sidebar([3, 4, 5, 6, 7], [0]).image), 3)
})

test('a moving highlight and seven successive notices produce one verified result per rival', () => {
  const reader = lobbyReader()
  for (let i = 1; i <= 7; ++i) {
    const { image, rect, dark } = sidebar([], [0], 1)
    const cream = [204, 221, 233]
    rect(i, 7, -25, 14, 8, cream)
    rect(i, 18, -47, 81, 51, cream)
    rect(i, 41, -42, 35, 41, dark)
    rect(i, 46, -36, 25, 29, [151, 30, 173])
    for (const dx of [-6, 6]) rect(i, 56 + dx, -24, 5, 5, [3, 175, 244])
    const side = soloSidebar(image)
    assert.equal(side?.players, 8)
    const lobby = reader.read({ runId: 'run', sourceId: 's', generation: 1, sequence: i, atMs: i * 800 }, image, side)
    assert.deepEqual(lobby, [...Array(i).fill('2'), ...Array(7 - i).fill(null)])
    const insight = boardInsight({
      snapshotId: String(i), revision: i, rows: { lobby: lobby!, warband: ['Sewer Rat'] },
      facts: { phase: 'recruit', tier: 1, players: side.players, gold: 4, levelCost: 4, hp: 29 },
    }, [{
      snapshotId: 'opening', revision: 0, facts: { phase: 'combat' },
      rows: { warband: ['? 30/30'], opponent: ['? 3/3'] },
    }])
    if (i < 4) assert.doesNotMatch(insight.headline!, /Level to Tier/)
    if (i === 7) assert.match(insight.headline!, /Level to Tier 2.*7 of 7 opponents \(100%\).*strong.*0 gold/)
  }
})

test('a title bar can displace the first portrait more than the last', () => {
  const { image } = sidebar([], [0], 4, 1460, 823, 18)
  const result = soloSidebar(image)
  assert.equal(result?.players, 8)
  assert.equal(result.self, 0)
  assert.ok(Math.abs(result.centers[0].y - 175) < 5)
})

test('missing, duplicated or eliminated blue portraits and obscured slots leave the count unknown', () => {
  for (const { image } of [sidebar([], []), sidebar([], [4, 5]), sidebar([6])])
    assert.equal(playersLeft(image), null)
  const { image, rect, dark } = sidebar()
  rect(7, -25, -45, 50, 36, dark)
  assert.equal(soloSidebar(image), undefined)
  rect(7, -35, -54, 70, 69, dark)
  assert.equal(playersLeft(image), null)
  assert.equal(playersLeft({ ...image, data: new Uint8Array(80) }), null)
})

test('the numbers or crowns by themselves do not establish a solo sidebar', () => {
  const { image, rect } = sidebar()
  image.data.fill(0)
  for (let i = 0; i < 8; i++) rect(i, -32, -44, 11, 14, [233, 247, 253])
  assert.equal(playersLeft(image), null)
})

test('a nearly depleted highlighted rival has a textured trough, a flat mask does not count', () => {
  const { image, rect, dark } = sidebar([3, 4, 5, 6, 7], [0])
  rect(2, -24, -5, 49, 10, dark)
  assert.equal(playersLeft(image), null)
  rect(2, -21, -4, 12, 8, [52, 49, 55])
  assert.equal(playersLeft(image), 3)
  rect(4, -24, -8, 49, 16, dark)
  assert.equal(playersLeft(image), null)
})
