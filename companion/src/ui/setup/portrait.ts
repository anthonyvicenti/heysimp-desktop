/** Original paper-cut harbor vignette. Never load a portrait path supplied by a setup. */
export function portrait(doc: Document, name: string) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = doc.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 164 190')
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', name + ' by the lighthouse')
  svg.classList.add('setup-portrait')
  const shape = (fill: string, d: string) => {
    const path = doc.createElementNS(ns, 'path')
    path.setAttribute('fill', fill)
    path.setAttribute('d', d)
    svg.append(path)
  }
  const cream = '#fff4ce'
  const navy = '#123e45'
  const hair = '#713b32'
  const skin = '#efab77'
  shape('#f5d9a8', 'M0 0H164V190H0Z')
  shape(cream, 'M120 32a26 26 0 1 0 .01 0M0 66h9q9-12 24-5l23 5H0M106 87l20-6q9-13 19-5l19-4v15Z')
  shape('#70aaa3', 'M0 107h164v83H0Z')
  shape('#bed6bc', 'M0 125l42-2 10 2ZM103 132l49-3 12 4ZM0 147l37-3 21 2Z')
  shape(navy, 'M109 122l23-12 32-14v28ZM18 33q7-1 11 4 4-6 11-5-7 2-11 8-4-5-11-7M41 22q4 0 7 3 2-4 8-4-6 2-8 7-3-4-7-6')
  shape(cream, 'M130 67h10l6 45-21 4ZM129 54h12v11h-12Z')
  shape('#bf5740', 'M125 55l10-9 10 9ZM128 81l14-3 1 8-16 4Z')
  shape(navy, 'M126 63h18v5h-18ZM129 55h2v9h-2ZM139 55h2v9h-2ZM134 95h3v7h-3Z')
  shape(hair, 'M38 74Q32 50 57 38q44-18 51 27l-1 42q3 31 25 28-5 12-28 10H25q-19-11-23-22 22 7 25-13-10 6-19-2 26 0 30-34Z')
  shape('#a4593c', 'M36 85Q32 38 73 37q-23 4-26 40-3 43-25 44 14-9 14-36M34 132q15-9 14-24 7 16-14 24')
  shape(skin, 'M58 102h29v39H58Z')
  shape('#cb755b', 'M58 102l29-3v18l-29 9Z')
  shape(skin, 'M46 78q21-4 34-24 8 16 21 20l-1 17q-1 15-19 21-15 3-28-15-12-3-13-13 0-9 9-2Z')
  shape(hair, 'M56 73q8-7 15 0-7-3-15 0M87 71q6-5 11 0-6-2-11 0M64 78a2 3 0 1 0 .1 0M92 77a2 3 0 1 0 .1 0M73 97q6 3 15-2-6 9-15 2')
  shape('#c46b51', 'M81 79l4 10-6 1 4-2ZM55 88q6-3 12 0-7 5-12 0M92 86q4-2 8 0-4 4-8 0')
  shape('#ebba4f', 'M47 94a3 3 0 1 0 .1 0')
  shape(navy, 'M0 190q4-37 33-49l18-7 4-15 44 5 3 12q41 8 50 54Z')
  shape('#12665e', 'M0 190q4-38 32-49l19-7 27 41 11 15ZM102 136q41 8 50 54h-36Z')
  shape(cream, 'M58 141l39 6-1 6-34-6ZM68 159l26 5-2 6-20-4ZM80 177l11 2-1 6-6-1Z')
  shape('#458479', 'M28 144l16-10 31 48-36-22 7-7ZM105 143l14 6-1 12-16 18 9-23Z')
  return svg
}
