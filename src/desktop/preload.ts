import { contextBridge, ipcRenderer } from 'electron'
import type { DesktopApi, OwnerEvent } from '../shared/config'
declare const __TEST_ENABLED__: boolean
const call = (method: string, ...args: unknown[]) => ipcRenderer.invoke('local:' + method, ...args)
const bridge: DesktopApi = {
  companion: (action) => call('companion', action),
  boot: () => call('boot'),
  platform: process.platform,
  requestMacInput: () => call('requestMacInput'),
  takeLaunch: () => call('takeLaunch'),
  configure: (state) => call('configure', state),
  showPhoneKit: (edition) => call('showPhoneKit', edition),
  setupServer: (domain, web) => call('setupServer', domain, web),
  saveBook: (book) => call('saveBook', book),
  pairs: (forget) => call('pairs', forget),
  checkRelay: (origin, proxy) => call('checkRelay', origin, proxy),
  webLink: () => call('webLink'),
  share: (mode) => call('share', mode),
  mobile: (action) => call('mobile', action),
  displays: (windows) => call('displays', windows),
  host: (command) => call('host', command),
  prepareCapture: (id, screen, audio) => call('capture', id, screen, audio),
  layer: (id, mode, options) => call('layer', id, mode, options),
  mark: (id, drawing) => ipcRenderer.send('desktop-mark', id, drawing),
  inputCheck: (id, epoch) => call('input-check', id, epoch),
  screenInfo: () => call('screen-info'),
  viewerScreen: () => call('viewer-screen'),
  screenTool: (command) => call('screen-tool', command),
  input: (id, event, epoch) => ipcRenderer.send('desktop-input', id, event, epoch),
  dial: (dest, request) => call('dial', dest, request),
  send: (message) => ipcRenderer.send('viewer-message', message),
  events: (callback) => {
    const fn = (_: unknown, e: OwnerEvent) => callback(e)
    ipcRenderer.on('ui-event', fn)
    return () => ipcRenderer.removeListener('ui-event', fn)
  },
  clipboard: (write) => call('clipboard', write),
  clipImage: (session) => call('clipImage', session),
  split: (session, slot, key, show) => call('split', session, slot, key, show),
  movieOpen: (session) => call('movieOpen', session),
  movieAppend: (session, key, offset, data) => call('movieAppend', session, key, offset, data),
  movieEnd: (key) => call('movieEnd', key),
  wake: (mac, broadcast) => call('wake', mac, broadcast),
  travelWake: (command) => call('travel-wake', command),
  assistWake: (session, epoch, origin, device, until) =>
    call('assistWake', session, epoch, origin, device, until),
  nearby: () => call('nearby'),
  changeLock: (oldPin, newPin) => call('changeLock', oldPin, newPin),
  rotateIdentity: (id, pin) => call('rotateIdentity', id, pin),
  customCode: (pin, next) => call('customCode', pin, next),
  lock: (unlock) => call('lock', unlock),
  compact: (session, ratio) => call('compact', session, ratio),
  window: (action) => call('window', action),
  receive: (choice) => call('receive', choice),
  receiveGroup: (items, resume) => call('receiveGroup', items, resume),
  transferCache: (clear) => call('transferCache', clear),
  save: (id, offset, bytes) => call('save', id, offset, bytes),
  finish: (id, done, hash, interrupted) => call('finish', id, done, hash, interrupted),
  bar: (model) => ipcRenderer.send('bar-model', model),
  testOnly: __TEST_ENABLED__ && process.argv.includes('--star-simulation'),
  appFrameOnly: __TEST_ENABLED__ && process.argv.includes('--star-app-frame'),
}
contextBridge.exposeInMainWorld('star', bridge)
