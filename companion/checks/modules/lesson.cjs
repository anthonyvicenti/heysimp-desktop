const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
assert.match(process.env.HOME, /^\/tmp\/oc-ux-home-[A-Za-z0-9]+$/)
assert.match(process.env.DISPLAY, /^:2\d\d$/)
assert.equal(process.env.COMPANION_MUTED, '1')
assert.ok(!process.env.WAYLAND_DISPLAY)
app.setPath('userData', process.env.HOME)
globalThis.lesson = async (name, color) => {
  const win = new BrowserWindow({
    x: 5,
    y: 5,
    width: 600,
    height: 420,
    frame: false,
    show: false,
    webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true },
  })
  const html =
    '<title>' +
    name +
    '</title><body style="margin:0;background:white"><div style="background:' +
    color +
    ';height:50vh"></div></body>'
  await win.loadURL('data:text/html,' + encodeURIComponent(html))
  win.show()
  return win
}
app.whenReady().then(async () => {
  globalThis.original = await globalThis.lesson('Orchard lesson', 'navy')
})
