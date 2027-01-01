import { isBrowserOrigin, isMeshIp, type Destination } from '../shared/config'
import { DEVICE_ID, FINGERPRINT, type Intent, type StartInfo } from '../shared/protocol'
import {
  MAX_TRAVEL_MS,
  ReturnIssue,
  signedTravelBytes,
  travelId,
  type TravelDevice,
  type TravelChallenge,
  type TravelProof,
} from '../shared/travel'
import {
  pocket,
  bundledRoute,
  privateScope,
  privateState,
  scopeRetired,
  waitForPrivateProof,
} from './pocket'

type Entry = {
  internal?: true
  generation?: string
  id: string
  dest: Pick<Destination, 'origin' | 'id' | 'fingerprint'>
  privateKey: CryptoKey
  expires: number
  mode: Intent
  name: string
}
export type ReturnDevice = Omit<Entry, 'privateKey' | 'generation'> & { retired?: true }
const dbName = 'starferry-private-visits-v1'
const table = 'visits'

function allowed(dest: Entry['dest']) {
  try {
    const url = new URL(dest.origin)
    return (
      url.protocol === 'https:' &&
      url.origin === dest.origin &&
      (pocket || location.origin === dest.origin) &&
      DEVICE_ID.test(dest.id) &&
      ((isMeshIp(url.hostname) && FINGERPRINT.test(dest.fingerprint)) ||
        (isBrowserOrigin(dest.origin) && dest.fingerprint === ''))
    )
  } catch {
    return false
  }
}
function storage<T>(
  mode: IDBTransactionMode,
  perform: (store: IDBObjectStore) => IDBRequest<T>,
  budgetMs = 3000,
) {
  return new Promise<T>((resolve, reject) => {
    const request = indexedDB.open(dbName, 1)
    let closed = false
    let pending: IDBTransaction | undefined
    const fail = () => {
      if (closed) return
      closed = true
      clearTimeout(timeout)
      try {
        pending?.abort()
      } catch {
        /* Already completed or aborted. */
      }
      reject(Error('浏览器没有提供本机密钥存储'))
    }
    const timeout = setTimeout(fail, budgetMs)
    request.onblocked = request.onerror = fail
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(table))
        request.result.createObjectStore(table, { keyPath: 'id' })
    }
    request.onsuccess = () => {
      const db = request.result
      if (closed) {
        db.close()
        return
      }
      try {
        const transaction = db.transaction(table, mode)
        pending = transaction
        transaction.onabort = transaction.onerror = () => {
          db.close()
          fail()
        }
        const task = perform(transaction.objectStore(table))
        transaction.oncomplete = () => {
          clearTimeout(timeout)
          db.close()
          if (closed) return
          closed = true
          resolve(task.result)
        }
      } catch {
        db.close()
        fail()
      }
    }
  })
}
function encoded(bytes: ArrayBuffer) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
}
function valid(row: Entry) {
  const now = Date.now()
  return (
    row &&
    travelId.safeParse(row.id).success &&
    (row.internal === undefined
      ? row.generation === undefined
      : row.internal === true &&
        typeof row.generation === 'string' &&
        /^[a-f0-9]{32}$/.test(row.generation)) &&
    allowed(row.dest) &&
    typeof row.name === 'string' &&
    row.name.length <= 40 &&
    row.privateKey?.type === 'private' &&
    !row.privateKey.extractable &&
    row.privateKey.algorithm?.name === 'ECDSA' &&
    row.privateKey.usages.length === 1 &&
    row.privateKey.usages.includes('sign') &&
    Number.isSafeInteger(row.expires) &&
    row.expires > now &&
    row.expires <= now + MAX_TRAVEL_MS + 5 * 60_000 &&
    (row.mode === 'watch' || row.mode === 'control')
  )
}
// The key and its origin binding never enter the React tree. There is no
// reusable credential in QR codes, URL fragments, localStorage or logs.
export async function enrollPhone(dest: Destination) {
  if (!allowed(dest) || !window.indexedDB || !crypto.subtle) return
  const { origin, id: hostId, fingerprint } = dest
  const internal = pocket && bundledRoute() === 'internal'
  const generation = internal ? privateScope() : undefined
  if (internal && (!generation || scopeRetired(generation))) return
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) =>
    v.toString(16).padStart(2, '0'),
  ).join('')
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
    'verify',
    'sign',
  ])
  const device: TravelDevice = {
    id,
    publicKey: encoded(await crypto.subtle.exportKey('spki', pair.publicKey)),
  }
  // An IndexedDB preflight also tests that this browser can clone CryptoKeys.
  await storage('readwrite', (store) => {
    store.put({ id, privateKey: pair.privateKey })
    return store.delete(id)
  })
  return {
    device,
    save: async (info: StartInfo) => {
      const lease = info.travel
      if (
        !lease ||
        lease.returning ||
        lease.id !== id ||
        info.hostId !== hostId ||
        !info.mobile ||
        info.route !== 'lan' ||
        info.mode === 'files'
      )
        return false
      const item: Entry = {
        id,
        dest: { origin, id: hostId, fingerprint },
        ...(internal ? { internal: true as const, generation } : {}),
        privateKey: pair.privateKey,
        expires: lease.expires,
        mode: info.mode,
        name: info.remoteName,
      }
      const switched = () => internal && (generation !== privateScope() || scopeRetired(generation))
      if (!valid(item) || switched()) return false
      // Avoid a second database open while the first key frame is being
      // decoded. Read back the structured clone in the same transaction
      // and only acknowledge it after the transaction actually commits.
      const stored = await storage<Entry>(
        'readwrite',
        (s) => {
          s.put(item)
          return s.get(id)
        },
        8500,
      )
      if (switched()) {
        await forgetReturn(id).catch(() => {})
        return false
      }
      return (
        !!valid(stored) &&
        stored.id === id &&
        !!stored.internal === internal &&
        stored.generation === generation &&
        stored.dest.origin === origin &&
        stored.dest.id === hostId &&
        stored.dest.fingerprint === fingerprint &&
        stored.mode === item.mode &&
        stored.expires === item.expires
      )
    },
  }
}
export async function returnDevices(): Promise<ReturnDevice[]> {
  if (!pocket && !isMeshIp(location.hostname) && !isBrowserOrigin(location.origin)) return []
  const rows = await storage<Entry[]>('readonly', (s) => s.getAll())
  const active: ReturnDevice[] = []
  for (const row of rows) {
    if (!valid(row)) {
      if (row && typeof row.id === 'string') await forgetReturn(row.id)
      continue
    }
    const { id, dest, expires, mode, name } = row
    if (row.internal) {
      const state = privateState()
      if (!state) continue // wait for the native activity's first report
      const current = privateScope()
      if (
        state === 'cleared' ||
        state === 'off' ||
        scopeRetired(row.generation) ||
        (current && !scopeRetired(current) && current !== row.generation)
      ) {
        try {
          await forgetReturn(id)
        } catch {
          active.push({ id, dest, expires, mode, name, internal: true, retired: true })
        }
        continue
      }
      // A stale native report cannot remove a newer account's valid entry.
      if (scopeRetired(current)) continue
    }
    active.push({ id, dest, expires, mode, name, ...(row.internal ? { internal: true as const } : {}) })
  }
  return active.sort((a, b) => b.expires - a.expires)
}
export async function forgetReturn(id: string) {
  await storage('readwrite', (s) => s.delete(id))
}
// Re-read the key after starting a saved node. The visit may have
// expired, been removed or belonged to a different local identity.
export async function hasSavedReturn(id: string, dest: Entry['dest']) {
  const row = await storage<Entry>('readonly', (s) => s.get(id))
  return matchesReturn(row, id, dest)
}
function matchesReturn(row: Entry, id: string, dest: Entry['dest']) {
  return (
    !!valid(row) &&
    row.id === id &&
    bundledRoute() === (row.internal ? 'internal' : 'system') &&
    (!row.internal || (row.generation === privateScope() && !scopeRetired(row.generation))) &&
    row.dest.origin === dest.origin &&
    row.dest.id === dest.id &&
    row.dest.fingerprint === dest.fingerprint
  )
}
export async function answerChallenge(
  dest: Destination,
  question: TravelChallenge,
  signal: AbortSignal = new AbortController().signal,
): Promise<TravelProof> {
  const deadline = performance.now() + 7800
  const row = await storage<Entry>('readonly', (s) => s.get(question.id)).catch(() => {
    throw new ReturnIssue('storage')
  })
  const confirm = async () => {
    if (signal.aborted || document.hidden) throw new ReturnIssue('hidden')
    if (row?.internal && row.generation)
      await waitForPrivateProof(row.generation, signal, deadline - performance.now())
    if (!matchesReturn(row, question.id, dest) || question.hostId !== dest.id)
      throw Error('授权手机与电脑不匹配')
    if (signal.aborted || document.hidden) throw new ReturnIssue('hidden')
    if (performance.now() >= deadline) throw new ReturnIssue('route')
  }
  await confirm()
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    row.privateKey,
    signedTravelBytes(question),
  )
  await confirm()
  return { type: 'travelProof', id: row.id, signature: encoded(signature) }
}
