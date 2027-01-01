import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdirSync } from 'node:fs'
import { openBrowser } from './browser.mjs'
const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
import {createRoot} from 'react-dom/client'
import {WakeGuide} from './src/ui/WakeGuide'
import './src/ui/style.css'
import './src/ui/companion.css'
let scan=0
window.star={companion:async()=>{scan++;if(scan===2)throw Error('检测超时')
 return {adapters:[{online:true,name:'以太网',mac:'02-00-00-00-00-01',s5:true,magic:true,armed:true},{online:false,name:'备用网卡',mac:'02-00-00-00-00-02',s5:null,magic:true,armed:false}]}}}
createRoot(document.getElementById('root')).render(<div className="companion"><WakeGuide locked={false}/></div>)
`,
  },
  jsx: 'automatic',
  bundle: true,
  write: false,
  outdir: 'build/wizard-ui',
})
const browser = await openBrowser()
try {
  mkdirSync('test-results', { recursive: true })
  const p = await browser.newPage({ viewport: { width: 620, height: 750 } })
  p.setDefaultTimeout(5000)
  await p.setContent(
    '<main id="root" style="width:540px;margin:24px auto;background:white;padding:16px"></main>',
  )
  for (const o of outputFiles) if (o.path.endsWith('.css')) await p.addStyleTag({ content: o.text })
  for (const o of outputFiles) if (o.path.endsWith('.js')) await p.addScriptTag({ content: o.text })
  const click = (name) => p.getByRole('button', { name }).click()
  await click('检测网络唤醒')
  await p.getByText('已确认开启 3 / 3 项').waitFor()
  await p.locator('.wake-guide').screenshot({ path: 'test-results/guide.png' })
  await click('下一步')
  await p.getByText('用手机试一次').waitFor()
  await click('返回检测结果')
  await p.getByLabel('目标网卡').selectOption('1')
  assert.equal(
    await p
      .locator('.wake-line b')
      .allTextContents()
      .then((x) => x.join('/')),
    '需核对/已开启/已关闭',
  )
  await click('重新检测')
  await p.getByText('检测超时').waitFor()
  assert.equal(await p.locator('.wake-line').count(), 0)
  await click('重新检测')
  await p.getByText('已确认开启 3 / 3 项').waitFor()
  await click('收起')
  assert.equal(await p.locator('.wake-line').count(), 0)
  console.log('Wake guide UI passed')
} finally {
  await browser.close()
}
