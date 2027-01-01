import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { connectHelp, type TroubleContext } from '../src/client/connect-help'
const ctx: TroubleContext = { android: true, phase: 'dialing', viewer: true }
test('局域网邀请与手机专网走不同的连接排查，完全不回显地址或原始理由', () => {
  const network = '电脑不可达。请检查局域网和共享状态，手机使用流量时请改用专网邀请'
  const detect = (origin: string) => connectHelp(network + ' PRIVATE', { ...ctx, origin })
  const lan = detect('https://192.168.1.34:5937')
  assert.match(lan!.steps.join(' '), /流量.*专网邀请/)
  assert.equal(lan?.title, '先核对连接地址')
  for (const item of [
    detect('https://100.97.12.37:5937'),
    detect('https://mypc.example.ts.net:43826'),
  ]) {
    assert.equal(item?.title, '还没有连通电脑专网')
    assert.ok(item?.steps.join(' ').includes('测试连接'))
    assert.doesNotMatch(JSON.stringify(item), /PRIVATE|100\.97|ts\.net/)
  }
  assert.doesNotThrow(() => detect('%%%'))
})
test('证书和授权未通过时不建议继续连接或反复申请', () => {
  for (const text of ['共享端证书或指纹不符', '服务器证书验证失败，已停止连接', '设备身份不匹配']) {
    const result = connectHelp(text, ctx)
    assert.match(result!.steps[1], /请勿跳过证书验证/)
    assert.doesNotMatch(result!.steps[0], /重试/)
  }
  assert.equal(connectHelp('外出访问已到期，授权已失效', ctx)?.title, '请在电脑旁重新授权')
  assert.equal(
    connectHelp('手机未确认保存外出授权，请检查存储权限或仅连接一次', ctx)?.title,
    '外出授权没有保存',
  )
  assert.equal(connectHelp('请求过多，请在一分钟后重试', ctx)?.title, '连接请求过于频繁')
  assert.equal(connectHelp('设备码或验证码无效，请检查邀请是否过期', ctx)?.title, '需要新的连接凭据')
})
test('区分等待本机确认、视频协商、失联、加载专网、保存授权和正常结束', () => {
  assert.equal(
    connectHelp('请求超时，请重新连接', { ...ctx, phase: 'approval' })?.title,
    '等待电脑确认超时',
  )
  const video = connectHelp('加密兼容模式连接超时', {
    ...ctx,
    phase: 'video',
    issues: [{ event: 'rtc-player', elapsedMs: 30000 }],
  })
  assert.match(video!.steps[0], /已解码/)
  const disconnected = connectHelp('恢复连接超时，请重新连接', {
    ...ctx,
    mobile: true,
    phase: 'recovering',
  })
  assert.match(disconnected!.steps[1], /同一应用/)
  assert.equal(connectHelp('内置专网连接失败', ctx)?.title, '检查手机的专网连接')
  assert.equal(
    connectHelp('手机没有解析到电脑的专网地址，请连接 Tailscale 并检查专网 DNS', ctx)?.title,
    '手机没有连通专网域名',
  )
  assert.equal(
    connectHelp('输入通道持续拥堵，已结束连接并释放按键', ctx)?.title,
    '会话因处理拥堵已结束',
  )
  for (const text of [
    '对方已离开',
    '对方拒绝了连接请求',
    '本机已结束共享',
    '已在授权手机上重新连接',
    '已关闭共享',
    '',
    'PRIVATE',
  ])
    assert.equal(connectHelp(text, ctx), undefined)
})

test('原手机的网络或存储暂不可用时，提示保留授权，旧会话、撤销、证书告警分开处理', () => {
  const phone = { ...ctx, origin: 'https://100.66.33.1:43826' }
  for (const problem of [
    '暂时无法读取外出授权，请检查本机存储后重试',
    '已停止后台验证，请回到星渡前台再连接',
    '专网尚未恢复，请稍后使用原手机授权重新连接',
    '外出连接超时，请检查两端专网后重新连接',
  ]) {
    const result = connectHelp(problem + ' SECRET', phone)
    assert.ok(result)
    assert.doesNotMatch(JSON.stringify(result), /SECRET|100\.66|重新扫码|在电脑旁重新授权/)
    assert.match(result.steps.join(' '), /保留应用数据|请勿清除手机应用数据/)
  }
  assert.equal(connectHelp('上次连接仍在线，请先在原页面断开', phone)?.title, '上次连接尚未结束')
  assert.equal(connectHelp('已撤销外出访问', phone)?.title, '请在电脑旁重新授权')
  assert.equal(connectHelp('证书指纹不符，上次连接未结束', phone)?.title, '设备身份未通过核对')
})
