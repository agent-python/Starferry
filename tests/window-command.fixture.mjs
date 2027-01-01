import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { app, BrowserWindow, screen } from 'electron'
import { ScreenTools } from '../src/desktop/screen-tools.ts'

async function check() {
  await app.whenReady()
  const output = screen.getPrimaryDisplay()
  const start = output.workArea
  const main = new BrowserWindow({
    title: '星渡窗口状态测试',
    x: start.x + 10,
    y: start.y + 10,
    width: 440,
    height: 325,
    show: false,
    opacity: 0,
    skipTaskbar: true,
    focusable: false,
    webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true },
  })
  main.setIgnoreMouseEvents(true)
  main.showInactive()
  const session = {
    id: 'fixture',
    route: 'lan',
    mode: 'control',
    grants: { control: true },
    epoch: 7,
    selected: 'test-1',
    displays: [{ id: 'test-1', canInput: true, kind: 'screen' }],
  }
  let n = 0,
    matched = true,
    canMinimize = true
  const tools = new ScreenTools({
    main,
    simulate: false,
    active: () => session,
    blocked: () => false,
    canMinimize: () => canMinimize,
    capture: {
      monitor: () => ({ id: matched ? output.id : output.id + 1 }),
      bounds: () => output.bounds,
    },
    layer: { mode: 'off' },
    release: () => {},
  })
  const transitions = []
  const invoke = async (tool) => {
    assert.ok(['minimize', 'restore', 'maximize'].includes(tool))
    await delay(285)
    return tools.run({ id: 'fixture', epoch: 7, n: ++n, stage: 'apply', tool })
  }
  const state = () => (main.isMinimized() ? 'minimized' : main.isMaximized() ? 'maximized' : 'normal')
  const expect = async (tool, to) => {
    assert.equal(await invoke(tool), 'applied')
    const start = Date.now()
    while (state() !== to && Date.now() - start < 2300) await delay(35)
    assert.equal(state(), to, tool + ' returned ' + state())
    transitions.push([tool, to])
  }
  try {
    matched = false
    assert.equal(await invoke('maximize'), 'otherScreen')
    assert.equal(state(), 'normal')
    matched = true
    canMinimize = false
    assert.equal(await invoke('minimize'), 'unavailable')
    assert.equal(state(), 'normal')
    canMinimize = true
    await expect('maximize', 'maximized')
    await expect('minimize', 'minimized')
    await expect('restore', 'normal')
    await expect('minimize', 'minimized')
    await expect('maximize', 'maximized')
    await expect('restore', 'normal')
    session.grants.control = false
    assert.equal(await invoke('maximize'), 'unavailable')
    assert.equal(state(), 'normal')
    writeFileSync(
      join(__dirname, 'result.json'),
      JSON.stringify({
        state: 'passed',
        at: new Date(),
        transitions,
        wrongDisplayBlocked: true,
        missingStopBarBlocked: true,
        revokeBlocked: true,
        scope: 'dedicated empty Windows BrowserWindow, no remote-session capture',
      }),
    )
  } finally {
    tools.reset()
    main.destroy()
  }
}
check().then(
  () => app.exit(0),
  (e) => {
    console.error(e)
    app.exit(1)
  },
)
