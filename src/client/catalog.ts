import {
  CATALOG_LIMIT,
  catalogAction,
  catalogEntry,
  type CatalogAction,
  type Entry,
} from '../shared/protocol'
import { sensitivePath, type SelectedFile } from './bundle'
import { randomId } from './transfer'

type List = { id: string; items: Entry[] }
type Order = { id: string; req: string; indexes: number[] }
export type CatalogState = { local?: List; remote?: List; incoming?: Order; outgoing?: Order }
type Environment = {
  enabled: () => boolean
  send: (action: CatalogAction) => boolean
  notify: (message: string) => void
  change: (value: CatalogState) => void
  offer: (files: File[]) => void
}

/** The other endpoint can request only indexes from the currently visible list.
 * Local File handles are retained solely until withdrawal, revocation or disconnection. */
export class Catalog {
  private state: CatalogState = {}
  private sources: File[] = []
  private collecting?: List & { total: number }
  private announced = 0
  constructor(private env: Environment) {}
  get value() {
    return this.state
  }
  private change(patch: Partial<CatalogState>) {
    this.state = { ...this.state, ...patch }
    this.env.change(this.state)
  }
  publish(selection: SelectedFile[]) {
    if (!this.env.enabled()) throw Error('文件权限不可用')
    if (selection.length < 1 || selection.length > CATALOG_LIMIT)
      throw Error('每份清单可共享 1 至 ' + CATALOG_LIMIT + ' 项')
    if (selection.some(sensitivePath)) throw Error('清单不允许包含可能存放凭证的路径')
    const items = selection.map(({ path, file }) => {
      const parsed = catalogEntry.safeParse({ path, size: file.size })
      if (!parsed.success || path.split('/').at(-1) !== file.name)
        throw Error('文件路径太长或包含不支持的字符，请分批选择')
      return parsed.data
    })
    if (new Set(items.map((i) => i.path)).size !== items.length)
      throw Error('清单包含重复文件名，请分开选择')
    this.withdraw()
    const id = randomId()
    for (let offset = 0; offset < items.length; offset += 8) {
      if (
        !this.env.send({
          op: 'part',
          id,
          offset,
          total: items.length,
          items: items.slice(offset, offset + 8),
        })
      ) {
        this.env.send({ op: 'clear', id })
        throw Error('共享清单未发出，请稍后重试')
      }
    }
    this.sources = selection.map((s) => s.file)
    this.change({ local: { id, items }, incoming: undefined })
  }
  withdraw() {
    if (this.state.local) this.env.send({ op: 'clear', id: this.state.local.id })
    this.sources = []
    this.change({ local: undefined, incoming: undefined })
  }
  reset() {
    this.collecting = undefined
    this.state = {}
    this.sources = []
    this.env.change(this.state)
  }
  ask(id: string, indexes: number[]) {
    const list = this.state.remote
    if (!this.env.enabled() || !list || list.id !== id || this.state.outgoing) return false
    const req = randomId()
    const action = catalogAction.safeParse({ op: 'ask', id, req, indexes })
    if (!action.success || indexes.some((i) => !list.items[i]) || !this.env.send(action.data))
      return false
    this.change({ outgoing: { id, req, indexes: [...indexes] } })
    return true
  }
  cancel() {
    const order = this.state.outgoing
    if (order) this.env.send({ op: 'cancel', id: order.id, req: order.req })
    this.change({ outgoing: undefined })
  }
  answer(request: string, accepted: boolean) {
    const order = this.state.incoming
    if (!order || !this.env.enabled() || order.req !== request || order.id !== this.state.local?.id)
      return
    const files = order.indexes.map((i) => this.sources[i])
    if (!files.length || files.some((f) => !f)) return
    if (!this.env.send({ op: 'answer', id: order.id, req: order.req, accepted })) {
      this.env.notify('暂时无法回复文件申请，请重试')
      return
    }
    this.change({ incoming: undefined })
    if (accepted) this.env.offer(files)
  }
  receive(action: CatalogAction) {
    if (!this.env.enabled()) return
    const { id } = action
    switch (action.op) {
      case 'part': {
        const { offset, total, items } = action
        if (offset === 0) this.collecting = { id, total, items: [] }
        const pending = this.collecting
        if (
          pending?.id !== id ||
          pending.total !== total ||
          offset !== pending.items.length ||
          offset + items.length > total
        ) {
          this.collecting = undefined
          return
        }
        pending.items.push(...items)
        if (pending.items.length === total) {
          this.collecting = undefined
          if (new Set(pending.items.map((item) => item.path)).size !== total) return
          this.change({ remote: { id, items: pending.items }, outgoing: undefined })
          if (Date.now() - this.announced > 5000) {
            this.env.notify('对方共享了 ' + total + ' 项文件清单，在文件面板中按需申请')
            this.announced = Date.now()
          }
        }
        break
      }
      case 'clear':
        if (this.collecting?.id === id) this.collecting = undefined
        if (this.state.remote?.id === id) this.change({ remote: undefined, outgoing: undefined })
        break
      case 'ask':
        if (
          this.state.local?.id !== id ||
          this.state.incoming ||
          action.indexes.some((i) => !this.sources[i])
        ) {
          this.env.send({ op: 'answer', id, req: action.req, accepted: false })
          return
        }
        this.change({ incoming: { id, req: action.req, indexes: action.indexes } })
        this.env.notify('对方申请接收 ' + action.indexes.length + ' 项文件，请在文件面板中核对')
        break
      case 'cancel':
        if (this.state.incoming?.id === id && this.state.incoming.req === action.req)
          this.change({ incoming: undefined })
        break
      case 'answer':
        if (this.state.outgoing?.id === id && this.state.outgoing.req === action.req) {
          this.change({ outgoing: undefined })
          this.env.notify(action.accepted ? '对方同意发送，请确认接收文件' : '对方未同意本次文件申请')
        }
        break
    }
  }
}
