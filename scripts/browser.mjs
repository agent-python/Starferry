import { chromium } from 'playwright'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
export async function openBrowser(extra = []) {
  const cache = join(process.env.LOCALAPPDATA || '.', 'ms-playwright')
  const installed =
    process.platform === 'win32' && existsSync(cache)
      ? readdirSync(cache)
          .filter((d) => /^chromium_headless_shell-\d+$/.test(d))
          .sort()
          .reverse()
          .map((d) => join(cache, d, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe'))
          .find((p) => existsSync(p))
      : undefined
  return chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH || installed,
    args: [
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-background-networking',
      '--no-first-run',
      ...extra,
    ],
  })
}
export function collect(page, label, errors = []) {
  page.on('pageerror', (error) => {
    console.error(label, error)
    errors.push(String(error))
  })
  page.on('console', (m) => {
    if (['warning', 'error'].includes(m.type()) || process.env.VERBOSE)
      console.log('[' + label + ']', m.type(), m.text().slice(0, 600))
  })
  return errors
}
export async function eventually(check, label, timeout = 12000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 80))
  }
  throw Error('Timed out waiting for ' + label)
}
