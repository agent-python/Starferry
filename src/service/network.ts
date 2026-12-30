import { networkInterfaces } from 'node:os'
import { createSocket } from 'node:dgram'
import { isIPv4 } from 'node:net'
import { isLocalIp, type NetworkDevice } from '../shared/config'

export function interfaces(): NetworkDevice[] {
  const devices: NetworkDevice[] = []
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    for (const { family, internal, address, netmask, mac } of entries || []) {
      if (family !== 'IPv4' || internal || !isLocalIp(address)) continue
      const mask = netmask.split('.').map(Number)
      const broadcast = address
        .split('.')
        .map((n, i) => Number(n) | (255 - mask[i]))
        .join('.')
      devices.push({ name, address, broadcast, netmask, mac: mac.toUpperCase() })
    }
  }
  return devices.sort(
    (a, b) =>
      Number(/virtual|vmware|wsl|vpn|vEthernet|虚拟/i.test(a.name)) -
      Number(/virtual|vmware|wsl|vpn|vEthernet|虚拟/i.test(b.name)),
  )
}
export function magicPacket(mac: string) {
  const normalized = mac.trim().replace(/[:-]/g, '')
  if (
    !/^[a-f0-9]{12}$/i.test(normalized) ||
    /^0+$/.test(normalized) ||
    parseInt(normalized.slice(0, 2), 16) % 2 !== 0
  )
    throw Error('请检查目标电脑的网卡 MAC 地址')
  return Buffer.concat([Buffer.alloc(6, 0xff), Buffer.from(normalized.repeat(16), 'hex')])
}
export async function wake(mac: string, broadcast: string, adapters = interfaces()) {
  const packet = magicPacket(mac)
  const adapter = adapters.find((n) => n.broadcast === broadcast)
  if (!isIPv4(broadcast) || !adapter) throw Error('请使用当前局域网的广播地址')
  const socket = createSocket('udp4')
  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject)
    socket.bind(0, adapter.address, () => {
      try {
        socket.setBroadcast(true)
        socket.send(packet, 9, broadcast, (error) => (error ? reject(error) : resolve()))
      } catch (e) {
        reject(e)
      }
    })
  }).finally(() => {
    try {
      socket.close()
    } catch {
      /* bind failed */
    }
  })
}
