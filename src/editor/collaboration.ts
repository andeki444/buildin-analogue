import type { JSONContent } from '@tiptap/core'
import { yDocToProsemirrorJSON } from '@tiptap/y-tiptap'
import * as Y from 'yjs'
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness'

export type Participant = {
  id: string
  name: string
  color: string
  avatarUrl?: string | null
}

export type EditorState = {
  status: 'connecting' | 'saving' | 'synced' | 'offline' | 'error' | 'forbidden'
  participants: Participant[]
  reviewAt?: string | null
}

type PendingUpdate = { key: string; id: string; bytes: Uint8Array; order: number; quarantined?: boolean }
type LocalState = EditorState & {
  ready: boolean
  editable: boolean
  user: Participant | null
  generation: number
  recovery: JSONContent | null
}

const fromServer = Symbol('collaboration server')
const fromOutbox = Symbol('local outbox')
const storeName = 'pending'

export function toBase64(bytes: Uint8Array): string {
  const parts: string[] = []
  for (let offset = 0; offset < bytes.length; offset += 16_384) {
    parts.push(String.fromCharCode(...bytes.subarray(offset, offset + 16_384)))
  }
  return btoa(parts.join(''))
}

export function fromBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), letter => letter.charCodeAt(0))
}

function openOutbox(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('dubl-editor', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore(storeName, { keyPath: 'id' }).createIndex('document', 'key')
    }
    request.onblocked = () => reject(new Error('IndexedDB is blocked'))
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close()
      resolve(request.result)
    }
  })
}

function changeOutbox<Result>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<Result>,
): Promise<Result> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, mode)
    const request = action(transaction.objectStore(storeName))
    transaction.oncomplete = () => resolve(request.result)
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })
}

function participant(value: unknown): Participant | null {
  if (!value || typeof value !== 'object') return null
  const entry = value as Partial<Participant>
  if (typeof entry.id !== 'string' || typeof entry.name !== 'string' ||
    typeof entry.color !== 'string' || !/^#[\da-f]{6}$/i.test(entry.color)) return null
  return {
    id: entry.id,
    name: entry.name.slice(0, 128),
    color: entry.color,
    avatarUrl: typeof entry.avatarUrl === 'string' ? entry.avatarUrl : null,
  }
}

export class DocumentConnection {
  doc = new Y.Doc()
  awareness = new Awareness(this.doc)
  private readonly key: string
  private readonly userId: string
  private readonly endpoint: URL
  private readonly onState: (state: LocalState) => void
  private state: LocalState = {
    ready: false, editable: false, user: null, status: 'connecting', participants: [], generation: 0, recovery: null,
  }
  private pending = new Map<string, PendingUpdate>()
  private quarantined = new Map<string, PendingUpdate>()
  private sent = new Set<string>()
  private volatile = new Set<string>()
  private outbox?: IDBDatabase
  private socket?: WebSocket
  private timer?: ReturnType<typeof setTimeout>
  private handshake?: ReturnType<typeof setTimeout>
  private acknowledgement?: ReturnType<typeof setTimeout>
  private retry = 350
  private epoch?: number
  private authorized = false
  private rejected = false
  private disposed = false
  private clock = 0
  private generation = 0

  constructor(documentId: string, userId: string, wsUrl: string | undefined, onState: (state: LocalState) => void) {
    this.key = `${userId}/${documentId}`
    this.userId = userId
    this.endpoint = new URL(wsUrl || '/collab', window.location.href)
    if (this.endpoint.protocol === 'https:') this.endpoint.protocol = 'wss:'
    if (this.endpoint.protocol === 'http:') this.endpoint.protocol = 'ws:'
    this.endpoint.searchParams.set('documentId', documentId)
    this.onState = onState
    this.listenDocument()
    window.addEventListener('online', this.onOnline)
    window.addEventListener('offline', this.onOffline)
    void this.start()
  }

  private publish(patch: Partial<LocalState>) {
    this.state = { ...this.state, ...patch }
    this.onState(this.state)
  }

  private listenDocument() {
    this.doc.on('update', this.onLocalUpdate)
    this.awareness.on('update', this.onAwareness)
    this.awareness.on('change', this.updateParticipants)
  }

  private detachDocument() {
    this.doc.off('update', this.onLocalUpdate)
    this.awareness.off('update', this.onAwareness)
    this.awareness.off('change', this.updateParticipants)
  }

  private replaceDocument(canonical: Uint8Array) {
    const previous = this.doc
    this.detachDocument()
    this.doc = new Y.Doc()
    this.awareness = new Awareness(this.doc)
    Y.applyUpdate(this.doc, canonical, fromServer)
    this.listenDocument()
    this.generation += 1
    setTimeout(() => previous.destroy(), 0)
  }

  private recoveryDocument(canonical: Uint8Array, editable: boolean): JSONContent | null {
    const entries = [...this.quarantined.values(), ...(editable ? [] : this.pending.values())]
    if (!entries.length) return null
    const recovery = new Y.Doc()
    try {
      Y.applyUpdate(recovery, canonical)
      for (const entry of entries.sort((a, b) => a.order - b.order)) Y.applyUpdate(recovery, entry.bytes)
      return yDocToProsemirrorJSON(recovery, 'default')
    } catch {
      return null
    } finally {
      recovery.destroy()
    }
  }

  private async start() {
    try {
      const outbox = await openOutbox()
      if (this.disposed) {
        outbox.close()
        return
      }
      this.outbox = outbox
      const entries = await changeOutbox(outbox, 'readonly', store =>
        store.index('document').getAll(this.key) as IDBRequest<PendingUpdate[]>)
      for (const entry of entries.sort((a, b) => a.order - b.order)) {
        const queue = entry.quarantined ? this.quarantined : this.pending
        queue.set(entry.id, entry)
        this.clock = Math.max(this.clock, entry.order)
      }
    } catch {
      this.outbox?.close()
      this.outbox = undefined
    }
    if (!this.disposed) this.connect()
  }

  private onLocalUpdate = (bytes: Uint8Array, origin: unknown) => {
    if (origin === fromServer || origin === fromOutbox || this.disposed || !this.state.editable) return
    this.clock = Math.max(Date.now(), this.clock + 1)
    const entry = { key: this.key, id: crypto.randomUUID(), bytes, order: this.clock }
    this.pending.set(entry.id, entry)
    if (this.outbox) {
      void changeOutbox(this.outbox, 'readwrite', store => store.put(entry))
        .catch(() => {
          if (!this.pending.has(entry.id) || this.disposed) return
          this.volatile.add(entry.id)
          if (!this.authorized) this.publish({ status: 'error' })
        })
    } else {
      this.volatile.add(entry.id)
      if (!this.authorized) this.publish({ status: 'error' })
    }
    this.flush()
  }

  private onAwareness = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
    if (origin === fromServer || !this.authorized) return
    const ownId = this.awareness.clientID
    if (!added.includes(ownId) && !updated.includes(ownId) && !removed.includes(ownId)) return
    this.send({ type: 'awareness', update: toBase64(encodeAwarenessUpdate(this.awareness, [ownId])) })
  }

  private updateParticipants = () => {
    const participants = new Map<string, Participant>()
    if (this.authorized) {
      for (const state of this.awareness.getStates().values()) {
        const member = participant(state.user)
        if (member) participants.set(member.id, member)
      }
    }
    const next = Array.from(participants.values())
    if (JSON.stringify(next) !== JSON.stringify(this.state.participants)) this.publish({ participants: next })
  }

  private clearRemotePresence() {
    const ids = [...this.awareness.getStates().keys()].filter(id => id !== this.awareness.clientID)
    removeAwarenessStates(this.awareness, ids, fromServer)
    for (const id of ids) this.awareness.meta.delete(id)
  }

  private onOnline = () => {
    if (this.state.status === 'forbidden' || this.disposed || this.socket) return
    clearTimeout(this.timer)
    this.connect()
  }

  private onOffline = () => {
    if (this.state.status === 'forbidden' || this.disposed) return
    const socket = this.socket
    this.resetSocket()
    socket?.close()
    this.publish({ status: this.volatile.size ? 'error' : 'offline', participants: [] })
  }

  private resetSocket() {
    this.socket = undefined
    clearTimeout(this.handshake)
    clearTimeout(this.acknowledgement)
    this.acknowledgement = undefined
    this.authorized = false
    this.sent.clear()
    this.clearRemotePresence()
    this.updateParticipants()
  }

  private scheduleRetry() {
    if (!navigator.onLine || this.disposed || this.state.status === 'forbidden') return
    clearTimeout(this.timer)
    const delay = this.retry + Math.random() * 150
    this.retry = Math.min(this.retry * 2, 8_000)
    this.timer = setTimeout(() => this.connect(), delay)
  }

  private connect() {
    if (this.socket || this.disposed || this.state.status === 'forbidden') return
    if (!navigator.onLine) {
      this.publish({ status: 'offline' })
      return
    }
    if (!this.state.ready) this.publish({ status: 'connecting' })
    let socket: WebSocket
    try {
      socket = new WebSocket(this.endpoint)
    } catch {
      this.publish({ status: 'error' })
      this.scheduleRetry()
      return
    }
    this.socket = socket
    this.handshake = setTimeout(() => socket.close(), 8_000)
    socket.onclose = event => {
      if (this.socket !== socket || this.disposed) return
      this.resetSocket()
      if (event.code === 4401 || event.code === 4403) this.deny()
      if (this.state.status === 'forbidden') return
      if (this.state.status !== 'error') this.publish({ status: this.volatile.size ? 'error' : 'offline' })
      this.scheduleRetry()
    }
    socket.onmessage = event => {
      if (this.socket !== socket || this.disposed || typeof event.data !== 'string') return
      try {
        this.receive(JSON.parse(event.data))
      } catch {
        this.publish({ status: 'error' })
        socket.close()
      }
    }
  }

  private receive(message: {
    type: string; update?: string; epoch?: number; editable?: boolean; user?: unknown; id?: string; code?: string; reviewAt?: unknown
  }) {
    if (message.type === 'error') {
      if (message.code === 'forbidden' || message.code === 'unauthorized') this.deny()
      else {
        this.publish({ status: 'error' })
        if (message.code === 'storage') this.socket?.close()
        if (message.code === 'invalid' || message.code === 'reset') {
          this.rejected = true
          for (const entry of this.pending.values()) {
            const saved = { ...entry, quarantined: true }
            this.quarantined.set(entry.id, saved)
            if (this.outbox) {
              void changeOutbox(this.outbox, 'readwrite', store => store.put(saved)).catch(() => undefined)
            }
          }
          this.pending.clear()
          this.authorized = false
          this.publish({ editable: false })
          this.socket?.close()
        }
      }
      return
    }
    if (message.type === 'sync') {
      const user = participant(message.user)
      if (!user || typeof message.update !== 'string' || !Number.isSafeInteger(message.epoch)) {
        throw new Error('Invalid sync packet')
      }
      if (user.id !== this.userId) { this.deny(); return }
      this.epoch = message.epoch
      const editable = Boolean(message.editable)
      const canonical = fromBase64(message.update)
      clearTimeout(this.handshake)
      if (this.rejected || (!editable && this.state.editable && this.pending.size > 0)) {
        this.replaceDocument(canonical)
      } else {
        Y.applyUpdate(this.doc, canonical, fromServer)
      }
      if (editable) {
        for (const entry of this.pending.values()) Y.applyUpdate(this.doc, entry.bytes, fromOutbox)
      }
      this.rejected = false
      const recovery = this.recoveryDocument(canonical, editable)
      this.authorized = true
      this.retry = 350
      this.awareness.setLocalStateField('user', user)
      this.updateParticipants()
      const status = !editable && this.pending.size ? 'error' : editable && this.pending.size ? 'saving' : 'synced'
      const reviewAt = typeof message.reviewAt === 'string' || message.reviewAt === null ? message.reviewAt : undefined
      this.publish({ ready: true, editable, user, status, generation: this.generation, recovery, reviewAt })
      this.flush()
      return
    }
    if (!this.authorized) return
    if (message.type === 'workflow' && (typeof message.reviewAt === 'string' || message.reviewAt === null)) {
      this.publish({ reviewAt: message.reviewAt })
    } else if (message.type === 'update' && message.update) {
      Y.applyUpdate(this.doc, fromBase64(message.update), fromServer)
    } else if (message.type === 'awareness' && message.update) {
      applyAwarenessUpdate(this.awareness, fromBase64(message.update), fromServer)
    } else if (message.type === 'ack' && message.id) {
      const id = message.id
      this.sent.delete(id)
      this.pending.delete(id)
      this.volatile.delete(id)
      clearTimeout(this.acknowledgement)
      this.acknowledgement = undefined
      if (this.outbox) {
        void changeOutbox(this.outbox, 'readwrite', store => store.delete(id)).catch(() => undefined)
      }
      this.flush()
    }
  }

  private deny() {
    this.authorized = false
    this.publish({ editable: false, ready: false, status: 'forbidden', participants: [], recovery: null })
    this.socket?.close()
  }

  private send(packet: object) {
    if (this.socket?.readyState !== WebSocket.OPEN) return false
    this.socket.send(JSON.stringify(packet))
    return true
  }

  private flush() {
    if (!this.authorized || !this.state.editable) return
    if (this.state.status !== 'error') {
      const status = this.pending.size ? 'saving' : 'synced'
      if (this.state.status !== status) this.publish({ status })
    }
    for (const entry of this.pending.values()) {
      if (this.sent.size >= 8) break
      if (this.sent.has(entry.id)) continue
      if (!this.send({ type: 'update', id: entry.id, update: toBase64(entry.bytes), epoch: this.epoch })) break
      this.sent.add(entry.id)
    }
    if (this.sent.size && !this.acknowledgement) {
      this.acknowledgement = setTimeout(() => this.socket?.close(), 8_000)
    }
  }

  destroy() {
    this.disposed = true
    clearTimeout(this.timer)
    clearTimeout(this.handshake)
    clearTimeout(this.acknowledgement)
    window.removeEventListener('online', this.onOnline)
    window.removeEventListener('offline', this.onOffline)
    this.detachDocument()
    this.socket?.close()
    this.outbox?.close()
    this.doc.destroy()
  }
}
