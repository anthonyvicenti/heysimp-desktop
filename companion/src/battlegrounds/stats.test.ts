import assert from 'node:assert/strict'
import { test } from 'node:test'
import { choiceCenters } from './layout.ts'
import { readBoard } from './reader.ts'
import { readChoiceStats, readGold, readHeldStats, readSpellCost, readStats, type Bitmap } from './stats.ts'

// Independent hand-drawn strokes. No art, real screen access or desktop APIs.
const strokes: Record<string, string[]> = {
  0: [
    '    ####   ', '  ######## ', ' ###  #####', '###    ####', '###    ####',
    '###     ###', '###     ###', '###     ###', '####    ###', '####    ###',
    ' ####   ###', ' ####   ###', '  #### ### ', '  ######## ', '    #####  ',
  ],
  1: [
    '      #    ', '     ##    ', '   ####    ', '   ####    ', '   ####    ',
    '   ####    ', '   ####    ', '   ####    ', '   ####    ', '   ####    ',
    '   ####    ', '   ####    ', '   ####    ', '   ####    ', '  ######   ',
  ],
  4: [
    '       ##  ', '      ###  ', '     ####  ', '    #####  ', '   ######  ',
    '   ######  ', '  ## ####  ', ' ##  ####  ', ' ##  ####  ', '##   ####  ',
    '###########', ' ######### ', '     ####  ', '     ####  ', '    ###### ',
  ],
  7: [
    ' ########  ', ' ######### ', ' ######### ', ' ##    ### ', '       ##  ',
    '      ###  ', '     ###   ', '    ####   ', '    ####   ', '   ####    ',
    '   ####    ', '   ####    ', '   ####    ', '   ####    ', '  #####    ',
  ],
}

function board(width = 1460, height = 823) {
  const image: Bitmap = { width, height, data: new Uint8Array(width * height * 4) }
  const factor = height / 823
  const green = [0, 232, 30, 255]
  const red = [0, 0, 243, 255]
  const white = [242, 246, 248, 255]
  function paint(x: number, y: number, value: number, ink: number[], zoom = 1) {
    const label = String(value)
    const scale = zoom * factor
    for (let index = 0; index < label.length; ++index) {
      const cx = width / 2 + (x + (index - (label.length - 1) / 2) * 13.5 * zoom) * factor
      const cy = y * factor
      const lines = strokes[label[index]]
      for (let py = Math.floor(cy - 8 * scale); py <= cy + 8 * scale; ++py) {
        for (let px = Math.floor(cx - 6 * scale); px <= cx + 6 * scale; ++px) {
          if (lines[7 + Math.round((py - cy) / scale)]?.[5 + Math.round((px - cx) / scale)] === '#') {
            image.data.set(ink, (py * width + px) * 4)
          }
        }
      }
    }
  }
  return { image, green, red, white, paint }
}

test('reads centered rows of different sizes with repeated, three-digit, damaged and zero stats', () => {
  const { image, green, red, white, paint } = board()
  for (const x of [-53, 53]) {
    paint(x - 29, 342, 11, white)
    paint(x + 29, 342, 4, red)
  }
  for (const x of [-106, 0, 106]) {
    paint(x - 29, 485, x ? 114 : 0, green)
    paint(x + 29, 485, x ? 7 : 14, green)
  }
  const { upper, lower, hp, gold } = readStats(image)
  assert.deepEqual(upper.map(s => [s.attack, s.health]), [[11, 4], [11, 4]])
  assert.deepEqual(lower.map(s => [s.attack, s.health]), [[114, 7], [0, 14], [114, 7]])
  assert.equal(hp, undefined)
  assert.equal(gold, undefined)
  assert.ok([...upper, ...lower].every(s => !s.tags?.length))
})

test('separates two touching four-digit buffs only when both numbers fit the stat corners', () => {
  function sample(mode: 'clear' | 'extra' | 'shifted' | 'missing') {
    const { image, green, paint } = board()
    paint(-29, 485, 1004, green)
    paint(mode === 'shifted' ? 24 : 29, 485, 1017, green)
    if (mode === 'extra') paint(62, 485, 1, green)
    if (mode === 'missing') {
      for (let y = 477; y <= 492; y++) {
        const start = 4 * (y * image.width + 730 + 14)
        image.data.fill(0, start, start + 13 * 4)
      }
    }
    return readStats(image).lower.map(s => [s.attack, s.health])
  }
  assert.deepEqual(sample('clear'), [[1004, 1017]])
  for (const mode of ['extra', 'shifted', 'missing'] as const) assert.deepEqual(sample(mode), [], mode)
})

test('a yellow cast on a combat health digit can hide the slope of a 4 without changing true 1s', () => {
  const { image, green, paint } = board()
  for (const [x, value] of [[-160, 4], [-53, 14], [53, 1], [160, 11]]) {
    paint(x - 29, 485, 7, green)
    paint(x + 29, 485, value, [210, 249, 255, 255])
    if (value % 10 !== 4) continue
    const end = 730 + x + 29 + (value > 9 ? 7 : 0)
    for (let y = 478; y <= 492; y++) {
      for (let dx = -5; dx < -2; dx++) {
        const p = 4 * (y * image.width + end + dx)
        if (image.data[p]) image.data[p] = 135
      }
    }
  }
  assert.deepEqual(readStats(image).lower.map(s => s.health), [null, null, 1, 11])
  assert.deepEqual(readStats(image, 'combat').lower.map(s => s.health), [4, 14, 1, 11])
})

test('preserves gaps with nulls, scales to wider displays and ignores an unpaired number', () => {
  const { image, green, white, paint } = board(2300, 1080)
  for (const x of [-106, 106]) {
    paint(x - 29, 485, 4, green)
    paint(x + 29, 485, 11, white)
  }
  paint(-29, 342, 1, green)
  const { upper, lower } = readStats(image)
  assert.deepEqual(upper, [])
  assert.deepEqual(lower.map(s => [s.attack, s.health]), [[4, 11], [null, null], [4, 11]])
  assert.equal(lower[1].x, 1150)
  assert.ok(Math.abs(lower[1].y - 588) <= 1)
})

test('a pair of damage bursts preserves covered edge slots without treating the hit as a stat', () => {
  const { image, green, white, paint } = board()
  paint(-29, 485, 4, green)
  paint(29, 485, 7, green)
  function burst(x: number, numeral: boolean) {
    for (let dy = -23; dy <= 23; dy++) {
      for (let dx = -23; dx <= 23; dx++) {
        image.data.set([66, 200, 255, 255], 4 * (image.width * (448 + dy) + 730 + x + dx))
      }
    }
    if (numeral) paint(x, 448, 4, white)
  }
  burst(106, true)
  burst(-106, false)
  assert.equal(readStats(image, 'combat').lower.length, 1)
  burst(-106, true)
  assert.equal(readStats(image).lower.length, 1)
  const row = readStats(image, 'combat').lower
  assert.deepEqual(row.map(s => [s.attack, s.health]), [[null, null], [4, 7], [null, null]])
  assert.deepEqual(row.map(s => s.tags?.includes('taking damage')), [true, false, true])
})

test('a settling combat row recovers two clear pairs that drift together without adding slots', () => {
  const { image, green, paint } = board()
  for (const [x, y] of [[-212, 484], [-106, 483], [0, 484], [112, 480], [219, 487]]) {
    paint(x - 29, y, 14, green)
    paint(x + 29, y, 7, green)
  }
  // A displaced pair alone cannot establish the opposite row.
  paint(-23, 342, 14, green)
  paint(35, 342, 7, green)
  const { lower, upper } = readStats(image)
  assert.deepEqual(upper, [])
  assert.deepEqual(lower.map(s => [s.x, s.attack, s.health]), [
    [518, 14, 7], [624, 14, 7], [730, 14, 7], [842, 14, 7], [949, 14, 7],
  ])
})

test('drifting stats need two clear corners near the row and cannot fill shop slots', () => {
  function sample(weakCorner: number, shop = false) {
    const { image, green, white, paint } = board()
    if (shop) paint(128, 110, 1, white)
    for (const [x, y] of [[-319, 342], [-212, 342], [-106, 342], [6, 342], [112, 355], [221, 342], [319, 342]]) {
      paint(x - 29, y, 4, green)
      paint(x + 29, y, 4, green)
    }
    // Cover the top of one digit, leaving it legible at the ordinary threshold.
    if (weakCorner) {
      for (let y = 335; y < 340; ++y) {
        const offset = 4 * (image.width * y + image.width / 2 + weakCorner)
        image.data.fill(0, offset, offset + 13 * 4)
      }
    }
    const stats = readStats(image)
    assert.equal(!!stats.prices, shop)
    return stats.upper.map(slot => [slot.attack, slot.health])
  }
  const unknown = [null, null]
  const gaps = [[4, 4], [4, 4], [4, 4], unknown, unknown, unknown, [4, 4]]
  assert.deepEqual(sample(-29), gaps)
  assert.deepEqual(sample(29), gaps)
  assert.deepEqual(sample(0, true), gaps)
  assert.deepEqual(sample(0), [[4, 4], [4, 4], [4, 4], [4, 4], unknown, unknown, [4, 4]])
})

const narrow = [
  '       ####  ', '      #####  ', '      #####  ', '     ######  ', '    #######  ',
  '    ## ####  ', '   ##  ####  ', '  ##   ####  ', ' ##    ####  ', ' ##    ####  ',
  '##     ####  ', '##     ####  ', '############ ', '       ####  ', '       ####  ',
  '       ####  ', '     ########',
]

test('a thin white 4 requires a crossbar and its open triangle to break a tie with 1', () => {
  const { image, paint, white } = board()
  for (const cx of [730 - 29, 730 + 29]) {
    for (const [y, line] of narrow.entries()) {
      for (let x = 0; x < line.length; x++) {
        if (line[x] !== '#') continue
        const v = x < 7 ? 201 : 248
        image.data.set([v, v, v, 255], 4 * ((485 + y - 8) * image.width + cx + x - 6))
      }
    }
  }
  paint(-29, 342, 1, white)
  paint(29, 342, 1, white)
  const { upper, lower } = readStats(image)
  assert.deepEqual(upper.map(v => [v.attack, v.health]), [[1, 1]])
  assert.deepEqual(lower.map(v => [v.attack, v.health]), [[4, 4]])
})

test('an ambiguous last digit of a green combat buff needs a full crossbar to read as 4', () => {
  const { image, paint, green } = board()
  paint(-36, 485, 1, green)
  paint(29, 485, 17, green)
  for (const [y, line] of narrow.entries()) {
    for (let x = 0; x < line.length; x++) {
      if (line[x] === '#') image.data.set([0, x < 7 ? 200 : 248, 10, 255],
        4 * ((485 + y - 8) * image.width + 730 - 22 + x - 6))
    }
  }
  assert.equal(readStats(image).lower[0].attack, null)
  assert.equal(readStats(image, 'combat').lower[0].attack, 14)
  const start = 4 * (489 * image.width + 730 - 22 - 6)
  image.data.fill(0, start, start + 7 * 4)
  assert.equal(readStats(image, 'combat').lower[0].attack, null)
})

test('a broad streak through a clipped single digit cannot turn it into a confident 1', () => {
  const { image, white, paint } = board()
  for (let y = -1; y <= 3; ++y) {
    for (let x = -7; x <= 0; ++x) image.data.set([180, 180, 180, 255],
      4 * (image.width * (485 + y) + 759 + x))
  }
  paint(-29, 485, 1, white)
  paint(29, 485, 1, white)
  for (let y = 478; y <= 480; y++) {
    const start = 4 * (image.width * y + 753)
    image.data.fill(0, start, start + 13 * 4)
  }
  assert.deepEqual(readStats(image).lower.map(s => [s.attack, s.health]), [[1, null]])
})

test('a highlight above the digits cannot split a readable pair in an established Recruit warband', () => {
  function sample(mode: 'clear' | 'close' | 'missing' | 'shop' | 'combat') {
    const { image, green, white, paint } = board()
    if (mode !== 'combat') paint(128, 116, 1, white)
    const y = mode === 'shop' ? 342 : 485
    for (const x of [-106, 0, 106]) {
      paint(x - 29, y, 10, green)
      if (x !== 106 || mode !== 'missing') paint(x + 29, y, 10, green)
    }
    // This unrelated mark falls between the 1 and 0 when sorted by x.
    paint(74, y - (mode === 'close' ? 11 : 21), 1, white)
    const stats = readStats(image)
    const row = mode === 'shop' ? stats.upper : stats.lower
    return row.map(slot => [slot.attack, slot.health])
  }
  const known = [10, 10]
  assert.deepEqual(sample('clear'), [known, known, known])
  for (const mode of ['close', 'missing', 'shop', 'combat'] as const) {
    assert.deepEqual(sample(mode), [known, known, [null, null]], mode)
  }
})

test('combat highlights above the stat corners cannot turn the outer digits into an enlarged pair', () => {
  function sample(mode: 'left' | 'both' | 'faint' | 'crowded' | 'clipped' | 'zoom') {
    const { image, green, paint } = board()
    for (const x of [-106, 106]) {
      paint(x - 29, 342, 14, green)
      paint(x + 29, 342, 4, green)
    }
    if (mode === 'zoom') {
      paint(-35, 342, 4, green, 1.2)
      paint(35, 342, 7, green, 1.2)
    } else {
      paint(-29, 342, 14, green)
      paint(29, 342, 17, green)
      paint(-29, mode === 'crowded' ? 331 : 321, 1, green)
      if (mode !== 'left') paint(29, 318, 1, green)
      if (mode === 'faint') {
        for (let y = 345; y <= 349; y++) {
          const start = 4 * (image.width * y + 730 + 31)
          image.data.fill(0, start, start + 11 * 4)
        }
      }
      if (mode === 'clipped') {
        for (let y = 334; y <= 341; y++) {
          const start = 4 * (image.width * y + 730 + 14)
          image.data.fill(0, start, start + 15 * 4)
        }
      }
    }
    const middle = readStats(image, 'combat').upper[1]
    return [middle.attack, middle.health, middle.zoom]
  }
  assert.deepEqual(sample('left'), [14, 17, 1])
  assert.deepEqual(sample('both'), [14, 17, 1])
  assert.deepEqual(sample('faint'), [14, 17, 1])
  assert.deepEqual(sample('crowded'), [null, null, 1])
  assert.deepEqual(sample('clipped'), [null, null, 1])
  assert.deepEqual(sample('zoom'), [4, 7, 1.2])
})

test('a lifted Recruit minion fills the one interior gap at its enlarged portrait position', () => {
  const { image, green, white, paint } = board()
  paint(128, 116, 1, white)
  for (const x of [-265, -159, 53, 159, 265]) {
    paint(x - 29, 486, 14, green)
    paint(x + 29, 486, 7, green)
  }
  paint(-80, 459, 1, white, 1.2)
  paint(-11, 459, 7, white, 1.2)
  const { lower } = readStats(image)
  assert.equal(lower.length, 6)
  const held = lower[2]
  assert.deepEqual([held.attack, held.health, held.zoom], [1, 7, 1.2])
  assert.ok(Math.abs(held.x - 685) <= 1)
  assert.ok(Math.abs(held.y - 415) <= 1)
})

test('raised stats cannot fill a shop, a combat row, an edge or a slot with only one legible corner', () => {
  function sample(mode: 'shop' | 'combat' | 'edge' | 'covered' | 'ordinary' | 'lifted') {
    const { image, green, white, paint } = board()
    if (mode !== 'combat') paint(128, 116, 1, white)
    const y = mode === 'shop' ? 342 : 485
    for (const x of mode === 'edge' ? [-106, 0] : [-106, 106]) {
      paint(x - 29, y, 14, green)
      paint(x + 29, y, 7, green)
    }
    const cx = mode === 'edge' ? 106 : 0
    const gap = mode === 'ordinary' ? 29 : 35
    paint(cx - gap, y - 26, 14, green, 1.2)
    if (mode !== 'covered') paint(cx + gap, y - 26, 7, white, 1.2)
    const { upper, lower } = readStats(image)
    return (mode === 'shop' ? upper : lower).map(s => [s.attack, s.health])
  }
  const blank = [null, null], normal = [14, 7]
  for (const mode of ['shop', 'combat', 'covered', 'ordinary'] as const) {
    assert.deepEqual(sample(mode), [normal, blank, normal], mode)
  }
  assert.deepEqual(sample('edge'), [normal, normal, blank])
  assert.deepEqual(sample('lifted'), [normal, normal, normal])
})

test('a raised minion requires exactly one interior gap even when the far edge is unreadable', () => {
  const { image, green, white, paint } = board()
  paint(128, 116, 1, white)
  for (const x of [-212, 0, 212]) {
    paint(x - 29, 485, 4, green)
    paint(x + 29, 485, 4, green)
  }
  paint(-141, 459, 1, white, 1.2)
  paint(-71, 459, 7, white, 1.2)
  assert.equal(readStats(image).lower[1].attack, null)
  paint(77, 485, 4, green)
  paint(135, 485, 4, green)
  // Obscure the rightmost minion but leave both immediate neighbors.
  for (let y = 475; y <= 495; y++) {
    const start = (y * image.width + image.width / 2 + 168) * 4
    image.data.fill(0, start, start + 88 * 4)
  }
  const { lower } = readStats(image)
  assert.deepEqual(lower.map(s => s.attack), [4, 1, 4, 4, null])
})

test('distinguishes a hero number and available gold from the total', () => {
  const { image, red, white, paint } = board()
  paint(54, 685, 14, red, 1.17)
  paint(54, 202, 7, red, 1.17)
  paint(214, 762, 4, white, 0.78)
  paint(237, 762, 10, white, 0.78)
  const { hp, opponentHp, gold } = readStats(image)
  assert.deepEqual([hp, opponentHp, gold], [14, 7, 4])
})

test('a three-digit balance counts only with all digits visible, including the first', () => {
  const { image, white, paint } = board()
  paint(217, 762, 147, white, .78)
  paint(250, 762, 10, white, .78)
  assert.equal(readGold(image), 147)
  // A raised hand hides the lower half of the 1 while 47/10 remains clear.
  for (let y = 762; y < 773; ++y) {
    for (let x = 201; x <= 211; ++x) image.data.set([55, 230, 62, 255], 4 * (y * image.width + image.width / 2 + x))
  }
  assert.equal(readGold(image), undefined)
})

test('an incomplete maximum or a lit coin bar on its own cannot set a balance', () => {
  const { image, paint, white } = board()
  for (let dy = -7; dy <= 7; dy++) {
    for (let dx = -7; dx <= 7; dx++)
      image.data.set([32, 165, 241, 255], 4 * ((762 + dy) * image.width + image.width / 2 + 282 + dx))
  }
  assert.equal(readGold(image), undefined)
  paint(217, 762, 1, white, .78)
  paint(244, 762, 0, white, .78)
  assert.equal(readGold(image), undefined)
})

test('one readable warband needs both heroes and the Combat sign, with the obscured side left unknown', () => {
  const sign = [
    '  ###                 ##          ##',
    ' ## ##                ##          ##',
    ' ##     ###  ######## #####  ### ####',
    ' ##    ## ## ## ## ## ## ##   ##  ##',
    ' ##    ## ## ## ## ## ## ## ####  ##',
    ' ## ## ## ## ## ## ## ## ## # ##  ##',
    '  ###   ###  ## ## ## ####  ####  ##',
  ]
  function read(omit?: 'hp' | 'opponentHp' | 'sign' | 'warband') {
    const { image, green, red, white, paint } = board()
    // The hero power sits near the Refresh price. The Combat sign takes
    // precedence and this cannot be used as a Tavern layout anchor.
    paint(133, 129, 1, white)
    if (omit !== 'hp') paint(54, 685, 14, red, 1.17)
    if (omit !== 'opponentHp') paint(54, 202, 7, red, 1.17)
    if (omit !== 'warband') {
      paint(-29, 485, 14, green)
      paint(29, 485, 7, green)
    }
    if (omit !== 'sign') {
      for (let y = 0; y < sign.length; y++) {
        for (let x = 0; x < sign[y].length; x++) {
          if (sign[y][x] === '#') image.data.set(white, ((370 + y * 2) * image.width + 1144 + x * 2) * 4)
        }
      }
    }
    return readBoard({ runId: 'a', sourceId: 'b', sequence: 1, generation: 1, atMs: 0 }, image)
  }
  const result = read()
  assert.equal(result?.facts.phase, 'combat')
  assert.deepEqual(result?.rows?.warband, ['? 14/7'])
  assert.equal(result?.rows?.opponent, undefined)
  for (const missing of ['hp', 'opponentHp', 'sign', 'warband'] as const) assert.equal(read(missing), undefined)
})

test('a Discover still reads resources without treating covered rows or the upper hero as visible', () => {
  const { image, green, red, white, paint } = board()
  paint(54, 685, 14, red, 1.17)
  paint(54, 202, 7, red, 1.17)
  paint(214, 762, 4, white, .78)
  paint(237, 762, 10, white, .78)
  for (const y of [342, 485]) {
    paint(-29, y, 7, green)
    paint(29, y, 4, green)
  }
  const visible = readStats(image)
  assert.equal(visible.upper.length, 1)
  assert.equal(visible.lower.length, 1)
  const hidden = readStats(image, 'choice')
  assert.deepEqual([hidden.hp, hidden.gold, hidden.opponentHp], [14, 4, undefined])
  assert.deepEqual([hidden.upper, hidden.lower], [[], []])
})

test('reports armor separately only with a readable health gem and silver backing', () => {
  const { image, red, white, paint } = board()
  paint(54, 685, 14, red, 1.17)
  paint(54, 646, 11, white, 1.21)
  assert.equal(readStats(image).armor, undefined)
  for (let y = 629; y <= 663; y++) {
    for (let x = 767; x <= 801; x++) image.data.set([100, 103, 105, 255], (y * image.width + x) * 4)
  }
  paint(54, 646, 11, white, 1.21)
  const { hp, armor } = readStats(image)
  assert.deepEqual([hp, armor], [14, 11])
  image.data.fill(0, 665 * image.width * 4)
  assert.equal(readStats(image).armor, undefined)
})

test('reads a spell price only from a gold coin on a statless offer', () => {
  const { image, white, paint } = board()
  const slot = { x: 889, y: 305, attack: null, health: null }
  paint(120, 265, 1, white)
  assert.equal(readSpellCost(image, slot), undefined)
  for (let y = -12; y <= 12; y++) {
    for (let x = -12; x <= 12; x++) {
      const radius = Math.hypot(x, y)
      if (radius < 8 || radius > 11) continue
      image.data.set([49, 156, 201, 255], ((265 + y) * image.width + 850 + x) * 4)
    }
  }
  assert.equal(readSpellCost(image, slot), 1)
  assert.equal(readSpellCost(image, { ...slot, attack: 0 }), undefined)
  assert.equal(readSpellCost(image, { ...slot, x: 810 }), undefined)
  assert.equal(readSpellCost(image, { ...slot, y: 448 }), undefined)
})

test('returns no stats on flat images, tiny frames or malformed bitmaps', () => {
  for (const image of [board().image, board(20, 12).image, { width: 1460, height: 823, data: new Uint8Array() }]) {
    const result = readStats(image)
    assert.deepEqual(result.upper, [])
    assert.deepEqual(result.lower, [])
    assert.equal(result.gold, undefined)
    assert.equal(result.hp, undefined)
  }
})

test('reads the large stat corners of each choice independently, leaving a covered corner unknown', () => {
  const { image, white, paint } = board()
  paint(-88, 530, 7, white, 2.1)
  paint(88, 530, 4, white, 2.1)
  paint(295 - 88, 530, 1, white, 2.1)
  assert.deepEqual(readChoiceStats(image, 730), { attack: 7, health: 4 })
  assert.deepEqual(readChoiceStats(image, 1025), { attack: 1, health: null })
  assert.deepEqual(readChoiceStats(image, 435), { attack: null, health: null })
  assert.deepEqual(readChoiceStats(image, NaN), { attack: null, health: null })
})

test('a raised minion has separate enhanced and ordinary stat corners near the tray', () => {
  const { image, green, white, paint } = board()
  paint(-103, 762, 17, green, 2.5)
  paint(106, 762, 4, white, 2.35)
  assert.deepEqual(readHeldStats(image, 730), { attack: 17, health: 4 })
  assert.deepEqual(readChoiceStats(image, 730), { attack: null, health: null })
})

test('keeps an obscured choice between two readable options despite a green streak inside a card', () => {
  const { image, green, white, paint } = board()
  for (const x of [-295, 0, 295]) {
    for (const dx of [-107, 107]) {
      if (x === 0 && dx < 0) continue
      for (let y = 260; y < 500; y++) image.data.set(green, (y * image.width + 730 + x + dx) * 4)
    }
    if (x) {
      paint(x - 88, 530, x < 0 ? 7 : 1, white, 2.1)
      paint(x + 88, 530, 4, white, 2.1)
    }
  }
  for (let y = 260; y < 500; y++) image.data.set(green, (y * image.width + 435) * 4)
  assert.deepEqual(choiceCenters(image)?.map(Math.round), [435, 730, 1025])
  const result = readBoard({ runId: 'a', sourceId: 'b', sequence: 1, generation: 1, atMs: 0 }, image)
  assert.equal(result?.facts.phase, 'choice')
  assert.deepEqual(result?.rows?.choices, ['? 7/4', null, '? 1/4'])
})

test('a single pair of borders or full-height green stripes do not create a choice', () => {
  const { image, green } = board()
  for (const x of [-107, 107]) {
    for (let y = 260; y < 500; y++) image.data.set(green, (y * image.width + 730 + x) * 4)
  }
  assert.equal(choiceCenters(image), undefined)
  for (const x of [-295, 0, 295]) {
    for (const dx of [-107, 107]) {
      for (let y = 0; y < image.height; y++) image.data.set(green, (y * image.width + 730 + x + dx) * 4)
    }
  }
  assert.equal(readBoard({ runId: 'a', sourceId: 'b', sequence: 1, generation: 1, atMs: 0 }, image), undefined)
})

test('reads the glow, Taunt frame and skull independently from identical stats', () => {
  const { image, green, paint } = board()
  for (const x of [-53, 53]) {
    paint(x - 29, 485, 7, green)
    paint(x + 29, 485, 4, green)
  }
  function swatch(x: number, y: number, w: number, h: number, ink: number[]) {
    for (let i = x; i < x + w; ++i) {
      for (let j = y; j < y + h; ++j) {
        image.data.set(ink, ((448 + j) * image.width + 730 + i) * 4)
      }
    }
  }
  for (let degree = 0; degree <= 180; ++degree) {
    const radians = degree * Math.PI / 180
    swatch(-55 + Math.round(53 * Math.cos(radians)), -2 - Math.round(65 * Math.sin(radians)),
      5, 5, [80, 200, 255, 255])
  }
  swatch(8, -50, 13, 24, [70, 80, 89, 255])
  swatch(44, 49, 18, 6, [190, 200, 212, 255])
  swatch(44, 62, 18, 6, [130, 140, 152, 255])
  assert.deepEqual(readStats(image).lower.map(slot => slot.tags), [['divine shield'], ['taunt', 'deathrattle']])
})

test('broad yellow spill behind a dark portrait does not count as a Divine Shield', () => {
  const { image, white, paint } = board()
  paint(128, 116, 1, white)
  paint(-29, 342, 4, white)
  paint(29, 342, 7, white)
  const fill = (x: number, y: number, w: number, h: number, color: number[]) => {
    for (let j = y; j < y + h; j++) {
      for (let i = x; i < x + w; i++) image.data.set(color, ((305 + j) * image.width + 730 + i) * 4)
    }
  }
  fill(-64, -78, 129, 80, [60, 210, 250, 255])
  fill(-36, -39, 73, 68, [18, 24, 28, 255])
  const tags = () => readStats(image).upper[0].tags
  assert.deepEqual(tags(), [])

  // A shield also lights the portrait. One neighboring edge alone cannot
  // supply Taunt. The square corners and pointed lower edge belong together.
  fill(-36, -39, 73, 68, [100, 114, 146, 255])
  fill(-51, -51, 1, 16, [30, 45, 60, 255])
  assert.deepEqual(tags(), ['divine shield'])
  fill(51, -51, 1, 16, [30, 45, 60, 255])
  fill(-6, 61, 12, 9, [60, 210, 250, 255])
  assert.deepEqual(tags(), ['divine shield'])
  fill(-6, 61, 12, 9, [65, 80, 110, 255])
  assert.deepEqual(tags(), ['divine shield', 'taunt'])
})

test('a glowing shield can light the outer corners without turning a regular minion Golden', () => {
  const { image, green, paint } = board()
  paint(-29, 485, 7, green)
  paint(29, 485, 4, green)
  function light(x: number, y: number, w: number, h: number) {
    for (let j = y; j < y + h; j++) {
      for (let i = x; i < x + w; i++)
        image.data.set([60, 210, 250, 255], ((448 + j) * image.width + 730 + i) * 4)
    }
  }
  for (let degree = 0; degree <= 180; degree++) {
    const angle = degree * Math.PI / 180
    light(Math.round(53 * Math.cos(angle)) - 2, -Math.round(65 * Math.sin(angle)) - 2, 5, 5)
  }
  light(-42, -18, 7, 30)
  light(-16, -53, 32, 6)
  light(-33, 47, 10, 11)
  light(24, 47, 10, 11)
  const tags = () => readStats(image, 'combat').lower[0].tags
  assert.deepEqual(tags(), ['divine shield'])
  light(-24, 47, 8, 8)
  assert.deepEqual(tags(), ['divine shield'])
  light(16, 47, 8, 8)
  assert.deepEqual(tags(), ['golden', 'divine shield'])
})

test('a golden wing overlapping a neighbor is insufficient evidence for Taunt', () => {
  const { image, green, paint } = board()
  paint(-29, 485, 7, green)
  paint(29, 485, 4, green)
  function gild(x: number, y: number, width: number, height: number) {
    for (let j = y; j < y + height; j++) {
      for (let i = x; i < x + width; i++) {
        image.data.set([40, 160, 210, 255], 4 * ((448 + j) * image.width + 730 + i))
      }
    }
  }
  gild(-33, 47, 19, 11)
  gild(15, 47, 19, 11)
  gild(-42, -18, 7, 30)
  gild(-16, -53, 32, 6)
  gild(-46, -49, 13, 8)
  assert.deepEqual(readStats(image, 'combat').lower[0].tags, ['golden'])
  gild(40, -48, 8, 9)
  assert.deepEqual(readStats(image, 'combat').lower[0].tags, ['golden', 'taunt'])
})
