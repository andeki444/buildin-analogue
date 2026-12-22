import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { decoding, encoding } from 'lib0'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import { z } from 'zod'
import { appOrigin, HttpError, tokenDigest, type User } from './auth'
import { pool, query } from './db'
import { getChanges, liveAccess, maxUpdateBytes, readSync, storeUpdate } from './documents'

type Participant = { id: string; name: string; avatarUrl: string | null; color: string }
type Cursor = { id: number; clock: number; state: Record<string, unknown> | null }
type Peer = { socket: WebSocket; hash: string; user: Participant; editable: boolean; reviewAt: string | null; revision: number; alive: boolean; ready: boolean; cursor?: Cursor }
type Room = { id: string; workspaceId: string; peers: Set<Peer>; dirty: boolean; publishing: boolean }
const rooms = new Map<string, Room>()
const colors = ['#146b43', '#375ac0', '#9948a4', '#af4f17', '#ab345d', '#117580', '#805e1a', '#6550a8']
const epoch = 1
const maxConnections = 240
const packetSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('update'), id: z.uuid(), epoch: z.number().int(), update: z.string() }),
  z.object({ type: z.literal('awareness'), update: z.string() }),
])

function participant(user: User, room: Room): Participant {
  const present = [...room.peers].map(peer => peer.user)
  const previous = present.find(person => person.id === user.id)
  const start = Number.parseInt(user.id.slice(0, 4), 16) % colors.length
  const availableColors = [...colors.slice(start), ...colors.slice(0, start)]
  const color = previous?.color ?? availableColors.find(value => !present.some(person => person.color === value)) ?? colors[start]
  return { id: user.id, name: user.name, avatarUrl: user.avatar_url, color }
}

function send(socket: WebSocket, packet: object) {
  if (socket.readyState !== WebSocket.OPEN) return
  if (socket.bufferedAmount > 16 * 1024 * 1024) { socket.terminate(); return }
  socket.send(JSON.stringify(packet))
}

function deny(socket: WebSocket) {
  send(socket, { type: 'error', error: 'Доступ к документу отозван или отсутствует', code: 'forbidden' })
  socket.close(4403, 'Forbidden')
}

function binary(value: string, limit: number) {
  if (value.length > Math.ceil(limit / 3) * 4 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new HttpError(400, 'Повреждённое двоичное сообщение')
  }
  const result = Buffer.from(value, 'base64')
  if (!result.length || result.length > limit) throw new HttpError(413, 'Превышен размер сообщения')
  return result
}

function awarenessPacket(cursors: Cursor[]) {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, cursors.length)
  for (const { id, clock, state } of cursors) {
    encoding.writeVarUint(encoder, id)
    encoding.writeVarUint(encoder, clock)
    encoding.writeVarString(encoder, JSON.stringify(state))
  }
  return { type: 'awareness', update: Buffer.from(encoding.toUint8Array(encoder)).toString('base64') }
}

const pointer = z.object({ type: z.object({ client: z.number().int().nonnegative(), clock: z.number().int().nonnegative() }).nullable().optional(),
  tname: z.string().max(100).nullable().optional(), item: z.object({ client: z.number().int().nonnegative(), clock: z.number().int().nonnegative() }).nullable().optional(),
  assoc: z.number().int().min(-1).max(1).optional() })
const cursorSchema = z.object({ anchor: pointer, head: pointer }).nullable().optional()

function parseAwareness(value: string, peer: Peer, room: Room): Cursor | null {
  try {
    const decoder = decoding.createDecoder(binary(value, 8192))
    if (decoding.readVarUint(decoder) !== 1) throw new Error('One awareness state per connection')
    const id = decoding.readVarUint(decoder)
    const clock = decoding.readVarUint(decoder)
    if (!Number.isSafeInteger(id) || id > 0xffffffff || !Number.isSafeInteger(clock)) throw new Error('Invalid clock or client')
    if (peer.cursor && (peer.cursor.id !== id || peer.cursor.clock >= clock)) return null
    if (Array.from(room.peers).some(item => item !== peer && item.cursor?.id === id)) return null
    const state = JSON.parse(decoding.readVarString(decoder)) as null | { cursor?: unknown }
    if (decoding.hasContent(decoder)) throw new Error('Trailing data')
    if (state === null) return { id, clock, state: null }
    if (typeof state !== 'object' || Array.isArray(state)) throw new Error('Invalid awareness state')
    const cursor = cursorSchema.safeParse(state.cursor)
    return { id, clock, state: { user: peer.user, cursor: cursor.success ? cursor.data : null } }
  } catch { throw new HttpError(400, 'Недействительное состояние присутствия') }
}

async function activePeers(room: Room) {
  const peers = [...room.peers].filter(peer => peer.ready && peer.socket.readyState === WebSocket.OPEN)
  if (!peers.length) return []
  const rows = (await query<{ token_hash: string; editable: boolean; review_at: Date | null }>(`SELECT s.token_hash,d.review_at,
    (m.role<>'viewer' AND st.effective_archive IS NULL) AS editable
    FROM document_state st JOIN documents d ON d.id=st.id JOIN projects p ON p.id=st.project_id
    JOIN members m ON m.workspace_id=p.workspace_id JOIN sessions s ON s.user_id=m.user_id
    WHERE st.id=$1 AND s.token_hash=ANY($2::text[]) AND s.expires_at>now() AND st.effective_trash IS NULL`, [room.id, peers.map(peer => peer.hash)])).rows
  const authorizations = new Map(rows.map(row => [row.token_hash, row]))
  return peers.filter(peer => {
    const access = authorizations.get(peer.hash)
    if (!access) { deny(peer.socket); return false }
    const reviewAt = access.review_at?.toISOString() ?? null
    if (reviewAt !== peer.reviewAt) {
      peer.reviewAt = reviewAt
      send(peer.socket, { type: 'workflow', reviewAt })
    }
    if (access.editable !== peer.editable) {
      peer.socket.close(1012, 'Document access changed')
      return false
    }
    return peer.socket.readyState === WebSocket.OPEN
  })
}

async function notifyAwareness(room: Room, cursor: Cursor, sender: Peer) {
  const peers = await activePeers(room)
  if (cursor.state && (sender.socket.readyState !== WebSocket.OPEN || !peers.includes(sender))) return
  const packet = awarenessPacket([cursor])
  for (const peer of peers) if (peer !== sender) send(peer.socket, packet)
}

async function publish(room: Room) {
  room.dirty = true
  if (room.publishing) return
  room.publishing = true
  try {
    while (room.dirty && room.peers.size) {
      room.dirty = false
      const peers = await activePeers(room)
      if (!peers.length) continue
      const patch = await getChanges(room.id, Math.min(...peers.map(peer => peer.revision)))
      if (!patch) continue
      const subscribers = await activePeers(room)
      const message = { type: 'update', update: Buffer.from(patch.update).toString('base64'), revision: patch.revision }
      for (const peer of subscribers) if (peer.revision < patch.revision) {
        send(peer.socket, message)
        peer.revision = patch.revision
      }
    }
  } catch (error) {
    console.error('Collaboration delivery:', error instanceof Error ? error.message : 'Unknown error')
  } finally { room.publishing = false }
}

async function handleMessage(room: Room, peer: Peer, data: RawData, isBinary: boolean) {
  if (peer.socket.readyState !== WebSocket.OPEN) return
  try {
    if (isBinary) throw new HttpError(400, 'Ожидается текстовое сообщение')
    let value: unknown
    try { value = JSON.parse(data.toString()) } catch { throw new HttpError(400, 'Не удалось прочитать сообщение') }
    const parsed = packetSchema.safeParse(value)
    if (!parsed.success) throw new HttpError(400, 'Недействительное сообщение')
    const packet = parsed.data
    if (packet.type === 'update') {
      if (packet.epoch !== epoch) { send(peer.socket, { type: 'error', code: 'reset', error: 'Версия соединения устарела' }); return }
      const revision = await storeUpdate(room.id, peer.hash, packet.id, binary(packet.update, maxUpdateBytes))
      send(peer.socket, { type: 'ack', id: packet.id, revision })
      void publish(room)
    } else {
      const cursor = parseAwareness(packet.update, peer, room)
      if (!cursor) return
      peer.cursor = cursor
      await notifyAwareness(room, cursor, peer)
    }
  } catch (error) {
    if (error instanceof HttpError) {
      if (error.status === 403 || error.status === 404) {
        const access = await liveAccess(pool(), room.id, peer.hash).catch(() => null)
        if (access) peer.socket.close(1012, 'Role changed')
        else deny(peer.socket)
      } else send(peer.socket, { type: 'error', code: 'invalid', error: error.message })
      return
    }
    console.error('Collaboration write:', error instanceof Error ? error.message : 'Unknown error')
    send(peer.socket, { type: 'error', code: 'storage', error: 'Не удалось подтвердить запись в базе' })
    peer.socket.close(1011, 'Storage unavailable')
  }
}

const http = createServer(async (req, res) => {
  if (req.url !== '/health' || req.method !== 'GET') { res.writeHead(404).end(); return }
  try {
    await query('SELECT 1 FROM schema_migrations LIMIT 1')
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}')
  } catch { res.writeHead(503).end('{"ok":false}') }
})
const wss = new WebSocketServer({ noServer: true, maxPayload: 3 * 1024 * 1024, perMessageDeflate: false })

async function connect(socket: WebSocket, documentId: string, hash: string | null) {
  socket.on('error', () => undefined)
  if (!hash) { deny(socket); return }
  try {
    const state = await readSync(documentId, hash)
    if (!state) { deny(socket); return }
    if (socket.readyState !== WebSocket.OPEN) return
    let room = rooms.get(documentId)
    if (!room) {
      room = { id: documentId, workspaceId: state.workspaceId, peers: new Set(), dirty: false, publishing: false }
      rooms.set(documentId, room)
    }
    if (room.peers.size >= 40) { socket.close(1013, 'Room full'); return }
    const peer: Peer = { socket, hash, user: participant(state.user, room), editable: state.editable, reviewAt: state.reviewAt, revision: state.revision, alive: true, ready: false }
    const joined = room
    joined.peers.add(peer)
    socket.on('pong', () => { peer.alive = true })
    socket.once('close', () => {
      joined.peers.delete(peer)
      if (!joined.peers.size) { rooms.delete(documentId); return }
      if (peer.cursor) void notifyAwareness(joined, { ...peer.cursor, state: null }, peer).catch(() => undefined)
    })
    let queue = Promise.resolve()
    let pending = 0
    let frames = 0
    let frameWindow = Date.now()
    socket.on('message', (data, isBinary) => {
      const now = Date.now()
      if (now - frameWindow >= 10_000) { frameWindow = now; frames = 0 }
      if (++frames > 360 || ++pending > 48) { socket.close(1008, 'Rate limit'); return }
      queue = queue.then(() => handleMessage(joined, peer, data, isBinary)).catch(error => {
        console.error('Collaboration message:', error instanceof Error ? error.message : 'Unknown error')
        socket.close(1011, 'Message failed')
      }).finally(() => { pending-- })
    })
    const access = await liveAccess(pool(), documentId, hash)
    if (!access) { deny(socket); return }
    peer.editable = access.editable
    peer.reviewAt = access.reviewAt
    send(socket, { type: 'sync', update: Buffer.from(state.update).toString('base64'), revision: state.revision, epoch,
      user: peer.user, editable: peer.editable, reviewAt: peer.reviewAt })
    peer.ready = true
    const authorized = await activePeers(joined)
    const present = authorized.flatMap(other => other !== peer && other.cursor?.state ? [other.cursor] : [])
    if (present.length) send(socket, awarenessPacket(present))
    void publish(joined)
  } catch (error) {
    console.error('Collaboration handshake:', error instanceof Error ? error.message : 'Unknown error')
    socket.close(1011, 'Storage unavailable')
  }
}

http.on('upgrade', (request, socket, head) => {
  try {
    const url = new URL(request.url || '/', appOrigin())
    const id = z.uuid().safeParse(url.searchParams.get('documentId'))
    if (url.pathname !== '/collab' || !id.success || request.headers.origin !== appOrigin() || wss.clients.size >= maxConnections) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    wss.handleUpgrade(request, socket, head, connection => { void connect(connection, id.data, tokenDigest(request.headers.cookie)) })
  } catch { socket.destroy() }
})

let stopping = false
async function listenDatabase() {
  while (!stopping) {
    try {
      const db = await pool().connect()
      try {
        await new Promise<void>((resolve, reject) => {
          db.once('end', resolve)
          db.once('error', reject)
          db.on('notification', event => {
            if (event.channel === 'dubl_document') {
              const room = rooms.get(event.payload ?? '')
              if (room) void publish(room)
            } else {
              for (const room of rooms.values()) {
                if (event.channel === 'dubl_acl' && room.workspaceId === event.payload) void publish(room)
                if (event.channel === 'dubl_session') for (const peer of room.peers) if (peer.hash === event.payload) deny(peer.socket)
              }
            }
          })
          void db.query('LISTEN dubl_document; LISTEN dubl_acl; LISTEN dubl_session').catch(reject)
        })
      } finally { db.release(true) }
    } catch (error) { if (!stopping) console.error('Collaboration notifications:', error instanceof Error ? error.message : 'Unknown error') }
    if (!stopping) await delay(1000)
  }
}

const poll = setInterval(() => { for (const room of rooms.values()) void publish(room) }, 2000)
const heartbeat = setInterval(() => {
  for (const room of rooms.values()) for (const peer of room.peers) {
    if (!peer.alive) { peer.socket.terminate(); continue }
    if (peer.socket.readyState === WebSocket.OPEN) { peer.alive = false; peer.socket.ping() }
  }
}, 15_000)
const cleanup = setInterval(() => {
  void query(`DELETE FROM sessions WHERE expires_at<=now(); DELETE FROM rate_limits WHERE expires_at<=now();
    DELETE FROM invites WHERE expires_at<=now(); DELETE FROM update_receipts WHERE received_at<now()-interval '30 days'`).catch(() => undefined)
}, 60 * 60 * 1000)

http.listen(Number(process.env.COLLAB_PORT || 3001), process.env.COLLAB_HOST || '0.0.0.0', () => console.log('Collaboration service ready'))
void listenDatabase()

function stop() {
  stopping = true
  clearInterval(poll)
  clearInterval(heartbeat)
  clearInterval(cleanup)
  for (const socket of wss.clients) socket.close(1012, 'Restarting')
  http.close()
  setTimeout(() => process.exit(0), 500).unref()
}

process.once('SIGTERM', stop)
process.once('SIGINT', stop)
