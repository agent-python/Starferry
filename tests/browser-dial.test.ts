import { strict as assert } from 'node:assert'
import { getEventListeners } from 'node:events'
import test, { type TestContext } from 'node:test'
import { browserDialer } from '../src/client/browser-dial'
import type { ViewerWire, WireListener } from '../src/shared/link'

const origin = 'https://livingroom.orchard.ts.net:43826'
async function flush() {
  await Promise.resolve()
  await Promise.resolve()
}
async function setup(t: TestContext, online = true, site = origin) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 88000 })
  const page = new EventTarget()
  const doc = Object.assign(new EventTarget(), { hidden: false })
  const sockets: Socket[] = []
  const sends: string[] = []
  const events: string[] = []
  class Socket {
    static OPEN = 1
    readyState = 0
    onopen?: () => void
    onclose?: (e: { code: number }) => void
    onmessage?: (e: { data: string }) => void
    closed = 0
    constructor(readonly url: string) {
      sockets.push(this)
    }
    send(raw: string) {
      sends.push(raw)
    }
    open() {
      this.readyState = 1
      this.onopen?.()
    }
    drop(code = 1006) {
      this.readyState = 3
      this.onclose?.({ code })
    }
    close() {
      this.closed++
      this.readyState = 3
    }
  }
  Object.assign(globalThis, { window: page, document: doc, WebSocket: Socket, location: new URL(site) })
  Object.defineProperty(navigator, 'onLine', { get: () => online, configurable: true })
  t.after(() => {
    Reflect.deleteProperty(navigator, 'onLine')
  })
  const dial = browserDialer(site, Date.now() + 25000, (n) => events.push('retry:' + n))
  const listener: WireListener = {
    opened() {
      events.push('open')
      wire.send('join')
    },
    closed() {
      events.push('closed')
    },
    fail() {
      events.push('fail')
    },
    message(s) {
      events.push(s)
    },
  }
  const wire: ViewerWire = dial(listener)
  t.after(() => wire.close())
  await flush()
  const network = (up: boolean) => {
    online = up
    page.dispatchEvent(new Event(up ? 'online' : 'offline'))
  }
  const hide = (hidden: boolean) => {
    doc.hidden = hidden
    doc.dispatchEvent(new Event('visibilitychange'))
  }
  const tick = async (n: number) => {
    t.mock.timers.tick(n)
    await flush()
  }
  const clean = () => {
    for (const type of ['online', 'offline']) assert.equal(getEventListeners(page, type).length, 0)
    assert.equal(getEventListeners(doc, 'visibilitychange').length, 0)
  }
  return { network, hide, tick, sockets, sends, events, clean, wire, again: () => dial(listener) }
}

test('手机网页断网时不消耗三次机会，恢复后只发一次申请，已建立的通道交给会话层', async (t) => {
  const d = await setup(t, false)
  await d.tick(5400)
  assert.equal(d.sockets.length, 0)
  d.network(true)
  d.network(true)
  assert.equal(d.sockets[0].url, 'wss://livingroom.orchard.ts.net:43826/v1/peer')
  d.sockets[0].drop()
  await d.tick(800)
  assert.equal(d.sockets.length, 2)
  d.sockets[0].open()
  d.sockets[0].onmessage?.({ data: 'stale' })
  d.sockets[1].open()
  d.sockets[1].onmessage?.({ data: 'hello' })
  d.clean()
  d.network(false)
  d.sockets[1].drop()
  await d.tick(30000)
  assert.deepEqual(d.events, ['retry:2', 'open', 'hello', 'closed'])
  assert.deepEqual(d.sends, ['join'])
  assert.equal(d.sockets.length, 2)
})
test('网页尚在握手时确认断网会淘汰旧连接，旧线路的成功、关闭和消息均无效', async (t) => {
  const d = await setup(t)
  const old = d.sockets[0]
  d.network(false)
  assert.equal(old.closed, 1)
  d.network(true)
  old.open()
  old.onmessage?.({ data: 'stale' })
  old.drop(1008)
  assert.deepEqual(d.events, [])
  d.sockets[1].open()
  await d.tick(30000)
  assert.deepEqual(d.events, ['open'])
  assert.deepEqual(d.sends, ['join'])
  d.clean()
})
test('网页明确收到策略拒绝后停止，不再消耗连接次数', async (t) => {
  const d = await setup(t)
  d.sockets[0].drop(1008)
  d.network(true)
  await d.tick(50000)
  assert.deepEqual(d.events, ['fail'])
  assert.equal(d.sockets.length, 1)
  assert.deepEqual(d.sends, [])
  d.clean()
})
test('网页等待网络期间取消，回到前台或延迟通知不再发起连接', async (t) => {
  const d = await setup(t, false)
  d.wire.close()
  d.network(true)
  d.hide(false)
  await d.tick(30000)
  assert.deepEqual(d.events, [])
  assert.equal(d.sockets.length, 0)
  d.clean()
})
test('首次网页连接在后台终止，旧线路迟到也不会送出邀请码', async (t) => {
  const d = await setup(t)
  d.hide(true)
  d.sockets[0].open()
  d.hide(false)
  await d.tick(25500)
  assert.deepEqual(d.events, ['fail'])
  assert.deepEqual(d.sends, [])
  d.clean()
})
test('浏览器漏报上线时只做有界试连，会话恢复沿用调用方时限并等待前台', async (t) => {
  const d = await setup(t, false)
  await d.tick(8999)
  assert.equal(d.sockets.length, 0)
  await d.tick(1)
  d.sockets[0].open()
  d.sockets[0].drop()
  d.hide(true)
  const retry = d.again()
  t.after(() => retry.close())
  await d.tick(3400)
  assert.equal(d.sockets.length, 1)
  d.hide(false)
  await d.tick(3000)
  assert.equal(d.sockets.length, 2)
  retry.close()
  d.sockets[1].open()
  d.network(true)
  d.clean()
  assert.deepEqual(d.events, ['open', 'closed'])
  assert.deepEqual(d.sends, ['join'])
})
test('局域网网页不受手机网络提示和首次重试逻辑影响', async (t) => {
  const d = await setup(t, false, 'https://192.168.1.24:43826')
  assert.equal(d.sockets.length, 1)
  d.sockets[0].drop()
  await d.tick(30000)
  assert.equal(d.sockets.length, 1)
  assert.deepEqual(d.events, ['closed'])
  d.clean()
})
