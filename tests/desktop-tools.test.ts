import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { DeskExchange, type DeskState } from '../src/client/desk-exchange'
import { dataMessage, suggestedGrant, type StartInfo } from '../src/shared/protocol'
import {
  approvalLimit,
  canUseTools,
  commitLimit,
  deskCommand,
  restartDelay,
  type DeskApi,
  type DeskCommand,
  type ToolMessage,
} from '../src/shared/desktop-tools'

function session(): StartInfo {
  return {
    id: 'desk_check_1',
    epoch: 7,
    grants: suggestedGrant('control'),
    mode: 'control',
    route: 'lan',
    remoteName: '测试手机',
    hostId: '123456789',
    ice: [],
    selected: 'a',
    displays: [
      {
        id: 'a',
        name: '共享屏',
        kind: 'screen',
        width: 1280,
        height: 720,
        primary: true,
        canInput: true,
      },
    ],
    paused: false,
    since: 1000,
  }
}

function setup(api?: DeskApi) {
  const info = session(),
    calls: DeskCommand[] = [],
    notifications: string[] = []
  let next: StartInfo | undefined = info
  const hostState = { value: {} as DeskState },
    viewerState = { value: {} as DeskState }
  const outgoing: ToolMessage[] = [],
    incoming: ToolMessage[] = []
  let connected = true
  const common = {
    current: () => next,
    notice: (text: string) => notifications.push(text),
    send: (messages: ToolMessage[]) => (message: ToolMessage, epoch: number) => {
      assert.equal(epoch, 7)
      if (!connected) return false
      messages.push(message)
      return true
    },
  }
  const host = new DeskExchange({
    ...common,
    host: true,
    send: common.send(incoming),
    change: (data) => {
      hostState.value = data
    },
    native: async (command) => {
      calls.push(command)
      return api
        ? api(command)
        : command.tool === 'restart' && command.stage === 'apply'
          ? 'countdown'
          : 'simulated'
    },
  })
  const viewer = new DeskExchange({
    ...common,
    host: false,
    send: common.send(outgoing),
    change: (data) => {
      viewerState.value = data
    },
  })
  const deliver = () => {
    while (outgoing.length) host.receive(outgoing.shift()!, 7)
    while (incoming.length) viewer.receive(incoming.shift()!, 7)
  }
  const start = () => {
    viewer.check()
    deliver()
    assert.equal(viewerState.value.available, true)
  }
  const reset = () => {
    host.reset()
    viewer.reset()
  }
  return {
    info,
    host,
    viewer,
    calls,
    start,
    deliver,
    hostState,
    viewerState,
    outgoing,
    incoming,
    reset,
    notifications,
    setSession: (v?: StartInfo) => {
      next = v
    },
    offline: () => {
      connected = false
    },
  }
}

test('Desktop tools only accept the fixed wire operations and the matching IPC schema', () => {
  const valid = { t: 'desk', epoch: 1, action: { op: 'request', n: 44, tool: 'restore' } }
  assert.ok(dataMessage.safeParse(valid).success)
  for (const extra of [
    { window: 2 },
    { path: 'folder' },
    { tool: 'close' },
    { tool: 'execute' },
    { n: 0 },
    { n: 0x80000000 },
    { n: 2.5 },
    { op: 'approve' },
  ]) {
    assert.equal(
      dataMessage.safeParse({ ...valid, action: { ...valid.action, ...extra } }).success,
      false,
    )
  }
  for (const invalid of [{ epoch: 0 }, { epoch: undefined }, { cmd: 'x' }]) {
    assert.equal(dataMessage.safeParse({ ...valid, ...invalid }).success, false)
  }
  const good = { id: 'desk_check_1', epoch: 1, n: 11, tool: 'restart', stage: 'commit' }
  assert.ok(deskCommand.safeParse(good).success)
  for (const extra of [
    { stage: 'confirm' },
    { args: ['/r'] },
    { extra: 1 },
    { id: '' },
    { tool: 'shutdown' },
  ]) {
    assert.equal(deskCommand.safeParse({ ...good, ...extra }).success, false)
  }
})

test('Desk exchanges fail closed when permission, display or the session is missing', () => {
  const t = setup()
  const info = t.info
  assert.equal(canUseTools(info), true)
  const invalid: (StartInfo | undefined)[] = [
    undefined,
    { ...info, paused: true },
    { ...info, epoch: undefined },
    { ...info, route: 'demo' },
    { ...info, mode: 'watch' },
    { ...info, mode: 'files' },
    { ...info, grants: suggestedGrant('watch') },
    { ...info, selected: 'b' },
    { ...info, recoveringUntil: 12345 },
    { ...info, displays: [{ ...info.displays[0], kind: 'window' }] },
    { ...info, displays: [{ ...info.displays[0], canInput: false }] },
  ]
  for (const item of invalid) {
    assert.equal(canUseTools(item), false)
    t.setSession(item)
    t.host.receive({ op: 'request', n: 1, tool: 'minimize' }, 7)
    t.viewer.check()
    assert.equal(t.viewer.request('privacy'), false)
  }
  assert.deepEqual([t.calls, t.outgoing, t.incoming], [[], [], []])
  t.reset()
})

test('Viewer discovers controls, window action runs once, duplicate or old requests cannot be replayed', async (ctx) => {
  const t = setup()
  ctx.after(t.reset)
  assert.equal(t.viewer.request('maximize'), false)
  t.start()
  assert.equal(t.host.request('maximize'), false)
  assert.equal(t.viewer.request('maximize'), true)
  assert.equal(t.viewer.request('minimize'), false)
  const msg = t.outgoing[0]
  t.host.receive(msg, 6)
  assert.equal(t.calls.length, 0)
  t.deliver()
  await Promise.resolve()
  t.deliver()
  assert.equal(t.calls.length, 1)
  assert.equal(t.calls[0].tool, 'maximize')
  assert.equal(t.viewerState.value.pending, undefined)
  assert.match(t.viewerState.value.last!, /模拟完成/)
  t.host.receive(msg, 7)
  assert.equal(t.calls.length, 1)
  t.offline()
  assert.equal(t.viewer.request('restart'), false)
})

test('Restart needs host review, local decision, a full warning period and exactly one final confirmation', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const t = setup()
  ctx.after(t.reset)
  t.start()
  assert.equal(t.viewer.request('restart'), true)
  t.deliver()
  t.viewer.approve()
  const commit: ToolMessage = { op: 'commit', n: 1 }
  t.host.receive(commit, 7)
  assert.equal(t.calls.length, 0)
  t.host.approve()
  t.host.approve()
  await Promise.resolve()
  t.deliver()
  assert.equal(t.viewerState.value.pending?.phase, 'countdown')
  assert.equal(t.calls.length, 1)
  ctx.mock.timers.tick(restartDelay - 1)
  t.host.receive(commit, 7)
  assert.equal(t.viewer.commit(), false)
  assert.equal(t.calls.length, 1)
  ctx.mock.timers.tick(1)
  assert.equal(t.viewer.commit(), true)
  assert.equal(t.viewer.commit(), false)
  t.deliver()
  t.host.receive(commit, 7)
  await Promise.resolve()
  t.deliver()
  assert.deepEqual(
    t.calls.map((c) => c.stage),
    ['apply', 'commit'],
  )
  assert.match(t.viewerState.value.last!, /模拟完成/)
  assert.equal(t.hostState.value.pending, undefined)
})

test('Expired or revoked requests clear native confirmation and never become a restart', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  for (const kind of ['timeout', 'reset', 'other', 'cancel', 'pause', 'epoch']) {
    const t = setup()
    t.start()
    t.viewer.request('restart')
    t.deliver()
    t.host.approve()
    await Promise.resolve()
    t.deliver()
    if (kind === 'timeout') ctx.mock.timers.tick(restartDelay + commitLimit)
    if (kind === 'reset') t.reset()
    if (kind === 'cancel') t.viewer.cancel()
    if (kind === 'pause') t.info.paused = true
    if (kind === 'other') t.setSession({ ...t.info, id: 'otherSession' })
    if (kind === 'epoch') t.info.epoch = 8
    t.deliver()
    ctx.mock.timers.tick(restartDelay)
    t.host.receive({ op: 'commit', n: 1 }, 7)
    t.reset()
    assert.deepEqual(
      t.calls.map((c) => c.stage),
      ['apply', 'cancel'],
      kind,
    )
  }
})

test('An expired approval, an unconfirmed prompt or late native response cannot revive privacy requests', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  let resolve!: (result: 'simulated') => void
  const delayed = new Promise<'simulated'>((done) => {
    resolve = done
  })
  const t = setup(() => delayed)
  ctx.after(t.reset)
  t.start()
  t.viewer.request('privacy')
  t.deliver()
  ctx.mock.timers.tick(approvalLimit)
  t.host.approve()
  t.deliver()
  assert.equal(
    t.calls.every((c) => c.stage === 'cancel'),
    true,
  )
  assert.equal(t.viewer.request('privacy'), true)
  t.deliver()
  t.host.approve()
  t.deliver()
  assert.equal(t.viewerState.value.pending?.phase, 'prompt')
  t.viewer.cancel()
  t.deliver()
  resolve('simulated')
  await new Promise<void>((r) => setImmediate(r))
  t.deliver()
  assert.equal(t.hostState.value.pending, undefined)
  assert.match(t.viewerState.value.last!, /已取消/)
  assert.equal(
    t.notifications.some((s) => s.includes('模拟完成')),
    false,
  )
})
