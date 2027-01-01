import { strict as assert } from 'node:assert'
import { build } from 'esbuild'
import { TravelWake } from '../src/desktop/travel-wake.ts'
import { click, button, screenshot } from './harness.mjs'
import { eventually } from './browser.mjs'

// Exercise the actual standby and return screens. A mock local review and
// a sink replace Windows UI and UDP. There is no broadcast socket here.
export async function prepareWake(h, room) {
  const computer = {
    id: '132475689',
    label: '书房电脑',
    last: 15,
    favorite: true,
    origin: 'https://192.168.3.45:43826',
    mac: '02:22:33:44:55:66',
    broadcast: '192.168.3.255',
    fingerprint: 'a'.repeat(64),
  }
  const adapter = {
    name: 'Ethernet',
    mac: '02:00:00:11:22:33',
    address: '192.168.3.6',
    netmask: '255.255.255.0',
    broadcast: '192.168.3.255',
  }
  const calls = []
  let prompts = 0,
    used
  const service = new TravelWake({
    grant: () => room.wakeGrant,
    current: () => room.authorized,
    available: () => true,
    idle: () => !room.active && !room.pending,
    devices: () => [computer],
    adapters: () => [adapter],
    release: () => {},
    notify: () => {},
    confirm: async (label, mac, link, expires) => {
      assert.deepEqual(
        [label, mac, link, expires],
        [computer.label, computer.mac, adapter, room.travel.expires],
      )
      prompts++
      return prompts > 1
    },
    deliver: async (mac, link) => {
      calls.push([mac, link])
      return 'simulated'
    },
  })
  const { outputFiles } = await build({
    stdin: {
      contents: `
      import {createRoot} from 'react-dom/client'
      import {TravelStandby} from './src/ui/Travel'
      const holder=document.createElement('main')
      document.body.appendChild(holder)
      const root=createRoot(holder)
      window.setTravel=(travel,computer,adapter,permit)=>{
        const info={os:'win32',interfaces:[adapter],share:{wakeOnce:permit}}
        root.render(<TravelStandby travel={travel} now={Date.now()} stop={()=>{}} connecting={false}
          helper={{info,devices:[computer],notice:s=>{window.lastWakeNotice=s}}}/>)
      }
      window.clearTravel=()=>root.unmount()
      window.star={travelWake:window.reviewWake}
    `,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    bundle: true,
    format: 'iife',
    target: 'es2022',
    jsx: 'automatic',
    write: false,
    loader: { '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  await h.exposeBinding('reviewWake', async (_, command) => {
    if (command.op === 'use') used = command
    return service.run(command)
  })
  await h.addScriptTag({ content: outputFiles[0].text })
  const render = () =>
    h.evaluate((data) => window.setTravel(...data), [room.travel, computer, adapter, service.sync()])
  await render()
  await h.getByText('外出时唤醒另一台电脑', { exact: true }).click()
  await click(h, '允许手机唤醒一次')
  await h.waitForFunction(() => window.lastWakeNotice === '未允许唤醒')
  assert.equal(service.sync(), undefined)
  await click(h, '允许手机唤醒一次')
  await h.waitForFunction(() => window.lastWakeNotice === '已允许本次外出唤醒一次')
  await render()
  await click(h, '撤销单次唤醒')
  await h.waitForFunction(() => window.lastWakeNotice === '已撤销单次唤醒')
  assert.equal(service.sync(), undefined)
  await render()
  await h.getByText('外出时唤醒另一台电脑', { exact: true }).click()
  await click(h, '允许手机唤醒一次')
  await h.waitForFunction(() => window.lastWakeNotice === '已允许本次外出唤醒一次')
  assert.equal(prompts, 3)
  assert.equal(calls.length, 0)
  const permit = service.sync()
  assert.equal(permit.label, computer.label)
  await h.evaluate(() => window.clearTravel())
  return async (p) => {
    assert.ok(room.authorized?.travel?.returning)
    await h.evaluate(({ permit, expires }) => window.fixture.offerWake(permit, expires), {
      permit,
      expires: room.travel.expires,
    })
    await click(p, '会话工具')
    await button(p, '唤醒家里的电脑').waitFor()
    const panel = p.getByRole('region', { name: '外出唤醒一次' })
    await panel.getByText(computer.label, { exact: true }).waitFor()
    assert.ok(!(await panel.textContent()).includes(computer.mac))
    await click(panel, '唤醒家里的电脑')
    await click(panel, '取消')
    assert.equal(calls.length, 0)
    await click(panel, '唤醒家里的电脑')
    await panel.scrollIntoViewIfNeeded()
    assert.ok(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    await p.locator('.toast').first().waitFor({ state: 'hidden' })
    await screenshot(p, 'embedded-wake')
    await click(panel, '确认发送一次')
    await panel.waitFor({ state: 'detached' })
    await eventually(() => calls.length === 1, 'one delivery to mock adapter')
    assert.deepEqual(calls, [[computer.mac, adapter]])
    assert.ok(used)
    assert.equal(await service.run(used), 'unavailable')
    assert.equal(service.sync(), undefined)
    assert.equal(calls.length, 1)
    await click(p, '收起面板')
    return {
      standbyConsent: true,
      cancelled: true,
      revoked: true,
      oneVerifiedReturn: true,
      deliveries: 1,
      replayRejected: true,
      udpPackets: 0,
    }
  }
}
