// Instrument only a virtual-desktop test process. The production app is already loading.
require('../../../connect-checks/ux/providers.cjs')
const { Tray, nativeImage } = require('electron')
const common = globalThis.fetch
const setMenu = Tray.prototype.setContextMenu
Tray.prototype.setContextMenu = function (menu) {
  globalThis.testMenu = menu
  return setMenu.call(this, menu)
}
const stats = (globalThis.readings = { images: 0, advice: 0, bad: 0 })
globalThis.fetch = async (url, options) => {
  if (url !== 'http://127.0.0.1:11434/api/chat') return common(url, options)
  const body = JSON.parse(options.body)
  const frame = body.messages[0].images
  let content
  if (frame) {
    stats.images++
    if (globalThis.widths) {
      const size = nativeImage.createFromBuffer(Buffer.from(frame[0], 'base64')).getSize()
      if (globalThis.widths.push(size.width) === 2)
        await new Promise((done) => {
          globalThis.continueRead = done
        })
    }
    if (body.messages.length !== 1 || frame.length !== 1 || frame[0].length < 100 || !body.format) stats.bad++
    const cooking = body.messages[0].content.includes('technique')
    const facts = cooking ? { step: 1, technique: 'whisking' } : { phase: 'recruit', players: 4, hp: 5, armor: 0 }
    const rows = cooking
      ? {}
      : {
          warband: [
            { center: 0.1, name: 'Juniper', confidence: 0.99, golden: true, attack: 7, health: 8 },
            { center: 0.4, name: 'Wrong', confidence: 0.2 },
            { center: 0.7, name: 'Dawn', confidence: 1 },
          ],
        }
    content = JSON.stringify({
      facts,
      confidence: Object.fromEntries(Object.keys(facts).map((k) => [k, 1])),
      rows,
    })
  } else {
    stats.advice++
    if (JSON.stringify(body).includes('images') || JSON.stringify(body).includes('private-marker')) stats.bad++
    if (globalThis.holdAdvice)
      await new Promise((done) => {
        globalThis.releaseAdvice = done
      })
    content = 'The second slot was unreadable. Dawn is still third.'
  }
  return Response.json({ done: true, message: { role: 'assistant', content } })
}
