import { createServer, type Server } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import type { RawData } from 'ws'
import { z } from 'zod'

const limits = z
  .object({
    hosts: z.number().int().min(0).max(256),
    guests: z.number().int().min(0).max(256),
    kib: z.number().int().min(64).max(65536),
  })
  .strict()
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>星渡 · 信令管理</title>
<style>body{max-width:780px;margin:6vh auto;font:16px/1.65 system-ui;padding:16px;background:#eff4fd;color:#14265a}section{padding:22px;background:white;border-radius:16px;margin:16px 0}button,input{font:inherit;padding:8px 12px;border:1px solid #ccd5e6;border-radius:8px;max-width:90%}button{background:#2455d7;color:white;cursor:pointer}label{display:block;margin:12px 0}input[type=number]{width:100px}small{color:#475975}#stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:16px}strong{display:block;font-size:24px}#error{color:#a32629}</style>
<h1>星渡 · 信令管理</h1><form id="login"><label>独立管理密钥 <input id="secret" type="password" autocomplete="off" required></label><button>查看状态</button></form>
<div role="status" id="error"></div>
<main hidden><section id="stats"></section>
<section><h2>连接与流量限制</h2><form id="policy">
<label>共享电脑上限 <input name="hosts" type="number" required min="0" max="256"></label>
<label>访客上限 <input name="guests" type="number" required min="0" max="256"></label>
<label>单连接信令上限 KiB/s <input name="kib" type="number" required min="64" max="65536"></label>
<p><small>连接上限只影响新连接，0 暂停新增。超速会断开对应连接。更改在服务重启后恢复环境配置。统计只包含注册电脑与访客的信令消息，不含网页下载、P2P 和 TURN 媒体。</small></p>
<button>应用限制</button></form></section><button id="logout">退出管理</button></main>
<script src="/panel.js"></script></html>`
const js = `
const el=id=>document.getElementById(id), main=document.querySelector('main')
let key='',timer,epoch=0
function logout(){
 epoch++;clearInterval(timer);key='';el('secret').value='';el('login').hidden=false;main.hidden=true;el('stats').replaceChildren()
}
async function refresh(settings,fill=false){
 const n=epoch
 try{
 const r=await fetch('/status',{method:settings?'POST':'GET',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:settings?JSON.stringify(settings):undefined})
 if(n!==epoch)return
 if(!r.ok){if(r.status===403)logout();throw Error('请求失败，请核对管理密钥和设置范围')}
 const v=await r.json()
 if(n!==epoch)return
 main.hidden=false;el('login').hidden=true;el('error').textContent=''
 const rows={'共享设备':v.hosts,'访客连接':v.guests,'在线套接字':v.open,'累计受限次数':v.rejected,'收到信令 MiB':(v.bytes/1048576).toFixed(2),'已运行分钟':Math.floor(v.seconds/60)}
 el('stats').replaceChildren(...Object.entries(rows).map(([title,count])=>{const box=document.createElement('div'),b=document.createElement('strong');box.textContent=title;b.textContent=count;box.append(b);return box}))
 if(fill)for(const [k,value] of Object.entries(v.limits))el('policy').elements[k].value=value
 if(settings)el('error').textContent='限制已生效'
 }catch(e){if(n===epoch||!key)el('error').textContent=e.message}
}
el('login').onsubmit=async e=>{e.preventDefault();logoutTimer();key=el('secret').value;el('secret').value='';await refresh(null,true);if(!main.hidden)timer=setInterval(()=>refresh(),5000)}
function logoutTimer(){epoch++;clearInterval(timer)}
el('logout').onclick=logout
el('policy').onsubmit=e=>{e.preventDefault();refresh(Object.fromEntries([...new FormData(e.target)].map(([k,v])=>[k,Number(v)])),true)}
window.addEventListener('pagehide',logout)
`
type Counts = () => { hosts: number; guests: number; open: number }
export class Monitor {
  private server?: Server
  private readonly token?: string
  private rules: z.infer<typeof limits>
  private rejected = 0
  private bytes = 0
  private buckets = new WeakMap<object, { at: number; balance: number }>()
  constructor(env: NodeJS.ProcessEnv) {
    this.rules = limits.parse({
      hosts: Number(env.STAR_LIMIT_HOSTS ?? 256),
      guests: Number(env.STAR_LIMIT_GUESTS ?? 256),
      kib: Number(env.STAR_LIMIT_KIB ?? 65536),
    })
    this.token = env.STAR_ADMIN_TOKEN
    if (
      this.token &&
      (!/^[a-f0-9]{64}$/.test(this.token) ||
        this.token === env.STAR_TOKEN ||
        this.token === env.STAR_TURN_SECRET)
    )
      throw Error('管理密钥必须是独立生成的 32 字节十六进制密钥')
  }
  admit(kind: 'hosts' | 'guests', current: number) {
    if (current < this.rules[kind]) return true
    this.rejected++
    return false
  }
  transfer(raw: RawData, channel: object, now = performance.now()) {
    const bytes = Array.isArray(raw) ? raw.reduce((acc, b) => acc + b.length, 0) : raw.byteLength
    this.bytes += bytes
    const rate = this.rules.kib * 1024
    const entry = this.buckets.get(channel) ?? { at: now, balance: 2 * rate }
    entry.balance =
      Math.min(rate * 2, entry.balance + (rate * Math.max(0, now - entry.at)) / 1000) - bytes
    entry.at = now
    this.buckets.set(channel, entry)
    if (entry.balance >= 0) return true
    this.rejected++
    return false
  }
  serve(counts: Counts, port = 43828) {
    if (!this.token) return
    const expected = Buffer.from('Bearer ' + this.token)
    const server = (this.server = createServer(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      )
      res.setHeader('X-Content-Type-Options', 'nosniff')
      const fail = (code: number) => res.writeHead(code).end()
      if (!/^(127\.0\.0\.1|localhost):[0-9]+$/.test(req.headers.host || '')) return fail(403)
      if (req.method === 'GET' && req.url === '/')
        return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html)
      if (req.method === 'GET' && req.url === '/panel.js')
        return res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(js)
      const provided = Buffer.from(req.headers.authorization || '')
      if (provided.length !== expected.length || !timingSafeEqual(expected, provided)) return fail(403)
      if (req.url !== '/status') return fail(404)
      if (req.method === 'POST') {
        if (req.headers['content-type'] !== 'application/json') return fail(415)
        try {
          let data = ''
          for await (const part of req) {
            data += part
            if (data.length > 512) return fail(413)
          }
          this.rules = limits.parse(JSON.parse(data))
        } catch {
          return fail(400)
        }
      } else if (req.method !== 'GET') return fail(405)
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(
          JSON.stringify({
            ...counts(),
            limits: this.rules,
            bytes: this.bytes,
            rejected: this.rejected,
            seconds: process.uptime(),
          }),
        )
    }))
    server.requestTimeout = 8000
    server.maxConnections = 16
    return server.listen(port, '127.0.0.1')
  }
  close() {
    this.server?.close()
    this.server?.closeAllConnections()
  }
}
