import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { Pool } from 'pg'
import { WebSocket } from 'ws'
import * as Y from 'yjs'
import { expect, test } from 'vitest'

const origin = process.env.TEST_APP_ORIGIN || 'http://localhost:3000'
const db = process.env.TEST_DATABASE_URL
const port = process.env.TEST_COLLAB_PORT || '3101'
const socketBase = `ws://127.0.0.1:${port}`
const password = 'Restart-check-password-2026'

async function api(path: string, method = 'GET', data?: unknown, cookies?: string) {
  const response = await call(path, method, data, cookies)
  const body = await response.json()
  expect(response.ok, `${method} ${path}: ${response.status} ${JSON.stringify(body)}`).toBe(true)
  return { body, cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' }
}

function call(path: string, method: string, data: unknown, cookie?: string) {
  return fetch(`${origin}/api${path}`, { method, headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: cookie ?? '' },
    body: data === undefined ? undefined : JSON.stringify(data) })
}

async function boot() {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/collab.ts'], {
    env: { ...process.env, DATABASE_URL: db, APP_ORIGIN: origin, COLLAB_PORT: port, COLLAB_HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  })
  let output = ''
  child.stdout?.on('data', data => { output += String(data) })
  child.stderr?.on('data', data => { output += String(data) })
  for (let attempt = 0; attempt < 70 && child.exitCode === null; attempt++) {
    const response = await fetch(`http://127.0.0.1:${port}/health`).catch(() => null)
    if (response?.ok) return child
    await delay(100)
  }
  child.kill()
  throw new Error(`Collaboration server unavailable: ${output}`)
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const stopped = once(child, 'exit')
  child.kill('SIGTERM')
  await stopped
}

type Message = { type: string; update?: string; epoch?: number; id?: string; revision?: number; code?: string; editable?: boolean; reviewAt?: string | null }

class Client {
  doc = new Y.Doc()
  ws: WebSocket
  messages: Message[] = []
  epoch = 1
  constructor(document: string, cookie: string) {
    this.ws = new WebSocket(`${socketBase}/collab?documentId=${document}`, { origin, headers: { Cookie: cookie } })
    this.ws.on('message', bytes => {
      const message: Message = JSON.parse(bytes.toString())
      if (message.type === 'sync' || message.type === 'update') Y.applyUpdate(this.doc, Buffer.from(message.update!, 'base64'))
      if (message.type === 'sync') this.epoch = message.epoch!
      this.messages.push(message)
    })
    this.ws.on('error', () => undefined)
  }
  async wait(check: (message: Message) => boolean) {
    for (let i = 0; i < 500; i++) {
      const message = this.messages.find(check)
      if (message) return message
      await delay(10)
    }
    throw new Error(`Expected packet missing (${this.messages.map(item => item.type + ':' + (item.code ?? '')).join(', ')})`)
  }
  get text() { return this.doc.getXmlFragment('default').toString() }
  write(text: string | string[]) {
    let update: Uint8Array | undefined
    this.doc.once('update', (bytes: Uint8Array) => { update = bytes })
    const fragment = this.doc.getXmlFragment('default')
    const values = Array.isArray(text) ? text : [text]
    this.doc.transact(() => {
      const paragraphs = values.map(value => {
        const paragraph = new Y.XmlElement('paragraph')
        const content = new Y.XmlText()
        content.insert(0, value)
        paragraph.insert(0, [content])
        return paragraph
      })
      const storyboardIndex = fragment.toArray().findIndex(node => node instanceof Y.XmlElement && node.nodeName === 'storyboard')
      fragment.insert(storyboardIndex < 0 ? fragment.length : storyboardIndex, paragraphs)
    })
    const updateId = randomUUID()
    const message = { type: 'update', id: updateId, update: Buffer.from(update!).toString('base64'), epoch: this.epoch }
    this.ws.send(JSON.stringify(message))
    return message
  }
  destroy() { this.ws.terminate(); this.doc.destroy() }
}

test.skipIf(!db)('independent WebSocket clients, replay, compaction, commit durability and latency', async () => {
  const firstEmail = `${randomUUID()}@restart.test`
  const secondEmail = `${randomUUID()}@restart.test`
  const owner = await api('/auth/register', 'POST', { email: firstEmail, name: 'Первый', password })
  const guest = await api('/auth/register', 'POST', { email: secondEmail, name: 'Второй', password })
  const { body: workspace } = await api('/workspaces', 'POST', { name: 'Проверка перезапуска' }, owner.cookie)
  const { body: project } = await api('/projects', 'POST', { workspaceId: workspace.id, name: 'Проект' }, owner.cookie)
  const { body: document } = await api('/documents', 'POST', { projectId: project.id, title: 'Перезапуск', kind: 'document' }, owner.cookie)
  const { body: invite } = await api(`/workspaces/${workspace.id}/invites`, 'POST', { email: secondEmail, role: 'editor' }, owner.cookie)
  await api(`/invitations/${new URL(invite.url).searchParams.get('invite')}`, 'POST', {}, guest.cookie)
  let server = await boot()
  const clients: Client[] = []
  try {
    const first = new Client(document.id, owner.cookie)
    const second = new Client(document.id, guest.cookie)
    const stranger = new Client(document.id, '')
    clients.push(first, second, stranger)
    await Promise.all([first.wait(packet => packet.type === 'sync'), second.wait(packet => packet.type === 'sync')])
    expect((await stranger.wait(packet => packet.type === 'error')).code).toBe('forbidden')
    const left = first.write('Северный берег')
    const right = second.write('Южная дорога')
    await Promise.all([first.wait(packet => packet.type === 'ack' && packet.id === left.id), second.wait(packet => packet.type === 'ack' && packet.id === right.id)])
    await expect.poll(() => first.text === second.text && first.text.includes('Северный берег') && first.text.includes('Южная дорога')).toBe(true)

    const observe = async (content: string | string[]) => {
      const before = performance.now()
      const packet = first.write(content)
      const ack = await first.wait(frame => frame.type === 'ack' && frame.id === packet.id)
      await second.wait(frame => frame.type === 'update' && (frame.revision ?? -1) >= ack.revision!)
      return performance.now() - before
    }
    const series = async (size: number, label: string) => {
      const samples: number[] = []
      for (let i = 0; i < size; i++) samples.push(await observe(`Маркер-${label}-${i}`))
      samples.sort((a, b) => a - b)
      const percentile = (fraction: number) => samples[Math.ceil(samples.length * fraction) - 1].toFixed(1)
      console.log(`WebSocket ${label} (ACK + remote receipt) n=${size}, p50=${percentile(0.5)} ms, p95=${percentile(0.95)} ms`)
    }
    await series(70, 'short')
    const bulk = await observe(Array.from({ length: 2_500 }, (_, index) => `Большой документ, блок ${index + 1}`))
    console.log(`WebSocket 2500-block insertion (ACK + remote receipt): ${bulk.toFixed(1)} ms`)
    await series(20, '2500 blocks')
    const beforeRestart = first.text
    first.destroy()
    second.destroy()
    await stop(server)
    server = await boot()
    const reconnected = new Client(document.id, owner.cookie)
    clients.push(reconnected)
    await reconnected.wait(packet => packet.type === 'sync')
    expect(reconnected.text).toBe(beforeRestart)
    reconnected.ws.send(JSON.stringify(left))
    const replay = await reconnected.wait(packet => packet.type === 'ack' && packet.id === left.id)
    expect(replay.revision).toBeLessThan(3)
    expect(reconnected.text).toBe(beforeRestart)
  } finally {
    for (const client of clients) client.destroy()
    await stop(server)
  }
}, 60_000)

test.skipIf(!db)('legacy video upgrade and editable review preserve permissions across API and WebSocket', async () => {
  const owner = await api('/auth/register', 'POST', { email: `${randomUUID()}@review.test`, name: 'Автор', password })
  const viewerEmail = `${randomUUID()}@review.test`
  const viewer = await api('/auth/register', 'POST', { email: viewerEmail, name: 'Зритель', password })
  const { body: workspace } = await api('/workspaces', 'POST', { name: 'Видеокоманда' }, owner.cookie)
  const { body: project } = await api('/projects', 'POST', { workspaceId: workspace.id, name: 'Видеопроект' }, owner.cookie)
  const { body: invite } = await api(`/workspaces/${workspace.id}/invites`, 'POST', { email: viewerEmail, role: 'viewer' }, owner.cookie)
  await api(`/invitations/${new URL(invite.url).searchParams.get('invite')}`, 'POST', {}, viewer.cookie)
  const { body: document } = await api('/documents', 'POST', { projectId: project.id, title: 'Ранее созданный сценарий', kind: 'video' }, owner.cookie)
  const { body: other } = await api('/documents', 'POST', { projectId: project.id, title: 'Следующий сценарий', kind: 'video' }, owner.cookie)
  const { body: note } = await api('/documents', 'POST', { projectId: project.id, title: 'Обычная заметка', kind: 'document' }, owner.cookie)
  const legacy = new Y.Doc()
  const fragment = legacy.getXmlFragment('default')
  const line = new Y.XmlElement('scriptLine')
  const text = new Y.XmlText()
  fragment.insert(0, [line])
  line.setAttribute('kind', 'hook')
  line.insert(0, [text])
  text.insert(0, 'Привет старый сценарий')
  const anchor = Y.createRelativePositionFromTypeIndex(text, 1)
  const seed = Buffer.from(Y.encodeStateAsUpdate(legacy))
  legacy.destroy()
  const admin = new Pool({ connectionString: db })
  try {
    await admin.query('UPDATE document_states SET snapshot=$2 WHERE document_id=$1', [document.id, seed])
    await admin.query("UPDATE documents SET script_words=NULL,content_text='Привет старый сценарий' WHERE id=$1", [document.id])
    await admin.query('UPDATE document_versions SET snapshot=$2 WHERE document_id=$1', [document.id, seed])
  } finally { await admin.end() }

  const server = await boot()
  const clients: Client[] = []
  const path = `/documents/${document.id}`
  try {
    const ownerClient = new Client(document.id, owner.cookie)
    const viewerClient = new Client(document.id, viewer.cookie)
    clients.push(ownerClient, viewerClient)
    expect((await ownerClient.wait(packet => packet.type === 'sync')).editable).toBe(true)
    expect((await viewerClient.wait(packet => packet.type === 'sync')).editable).toBe(false)
    const nodes = ownerClient.doc.getXmlFragment('default').toArray()
    expect(nodes.map(node => (node as Y.XmlElement).nodeName)).toEqual(['scriptLine', 'storyboard', 'props'])
    expect(Y.createAbsolutePositionFromRelativePosition(anchor, ownerClient.doc)?.index).toBe(1)
    expect((await api(path, 'GET', undefined, owner.cookie)).body.document.scriptWords).toBe(3)

    const storyboard = nodes[1] as Y.XmlElement
    const row = storyboard.get(0) as Y.XmlElement
    const cell = row.get(0) as Y.XmlElement
    const paragraph = cell.get(0) as Y.XmlElement
    const boardText = new Y.XmlText()
    const boardId = randomUUID()
    ownerClient.doc.once('update', (update: Uint8Array) => {
      ownerClient.ws.send(JSON.stringify({ type: 'update', id: boardId, epoch: ownerClient.epoch, update: Buffer.from(update).toString('base64') }))
    })
    ownerClient.doc.transact(() => {
      paragraph.insert(0, [boardText])
      boardText.insert(0, 'Инструкция для второй камеры')
    })
    await ownerClient.wait(packet => packet.type === 'ack' && packet.id === boardId)
    expect((await api(path, 'GET', undefined, owner.cookie)).body.document.scriptWords).toBe(3)

    ownerClient.doc.once('update', (update: Uint8Array) => {
      ownerClient.ws.send(JSON.stringify({ type: 'update', id: randomUUID(), epoch: ownerClient.epoch, update: Buffer.from(update).toString('base64') }))
    })
    ownerClient.doc.getXmlFragment('default').delete(1, 1)
    await ownerClient.wait(packet => packet.type === 'error' && packet.code === 'invalid')

    expect((await call(`${path}/review`, 'PATCH', { review: true }, viewer.cookie)).status).toBe(403)
    expect((await call(`/documents/${note.id}/review`, 'PATCH', { review: true }, owner.cookie)).status).toBe(409)
    const { body: review } = await api(`${path}/review`, 'PATCH', { review: true }, owner.cookie)
    expect(review).toMatchObject({ id: document.id, reviewAt: expect.any(String), scriptWords: 3 })
    await Promise.all([ownerClient, viewerClient].map(client => client.wait(packet => packet.type === 'workflow' && packet.reviewAt === review.reviewAt)))
    expect((await api(`${path}/review`, 'PATCH', { review: true }, owner.cookie)).body).toEqual(review)
    const { body: detail } = await api(`/documents/${other.id}`, 'GET', undefined, viewer.cookie)
    expect(detail.comparison).toEqual([{ id: document.id, title: 'Ранее созданный сценарий', words: 3, reviewAt: review.reviewAt }])
    expect((await api(path, 'GET', undefined, owner.cookie)).body.comparison).toEqual([])
    expect((await call(path, 'PATCH', { title: 'Изменение на отсмотре' }, owner.cookie)).status).toBe(200)
    const { body: history } = await api(`${path}/versions`, 'GET', undefined, owner.cookie)
    expect(history.versions.filter((version: { label: string }) => version.label === 'Передано на проверку')).toHaveLength(1)
    const initial = history.versions.find((version: { label: string }) => version.label === 'Создание')
    expect((await call(`${path}/versions/${initial.id}/restore`, 'POST', {}, viewer.cookie)).status).toBe(403)
    expect((await api(`${path}/comments`, 'POST', { body: 'Комментарий на проверке' }, owner.cookie)).body.body).toBe('Комментарий на проверке')

    const reviewed = new Client(document.id, owner.cookie)
    clients.push(reviewed)
    expect(await reviewed.wait(packet => packet.type === 'sync')).toMatchObject({ editable: true, reviewAt: review.reviewAt })
    const added = reviewed.write('Правка')
    await reviewed.wait(packet => packet.type === 'ack' && packet.id === added.id)
    await expect.poll(() => viewerClient.text).toContain('Правка')
    expect((await call(`${path}/stage`, 'PATCH', { from: 'review', stage: 'shooting' }, viewer.cookie)).status).toBe(403)
    expect((await call(`${path}/stage`, 'PATCH', { from: 'scripts', stage: 'shooting' }, owner.cookie)).status).toBe(409)
    expect((await api(`${path}/review`, 'PATCH', { review: false }, owner.cookie)).body).toMatchObject({ reviewAt: null, scriptWords: 4 })
    const reopened = new Client(document.id, owner.cookie)
    clients.push(reopened)
    expect(await reopened.wait(packet => packet.type === 'sync')).toMatchObject({ editable: true, reviewAt: null })
    expect(reopened.text).toContain('Правка')
    const next = reopened.write('Редактирование снова открыто')
    await reopened.wait(packet => packet.type === 'ack' && packet.id === next.id)
    expect((await api(path, 'GET', undefined, owner.cookie)).body.document.scriptWords).toBe(7)
    await api(`${path}/versions/${initial.id}/restore`, 'POST', {}, owner.cookie)
    expect((await api(path, 'GET', undefined, owner.cookie)).body.document.scriptWords).toBe(3)

    const privateWorkspace = (await api('/workspaces', 'POST', { name: 'Чужое пространство' }, viewer.cookie)).body
    const makeReview = async (workspaceId: string, title: string, cookie: string) => {
      const entry = (await api('/ideas', 'POST', { workspaceId, title, description: 'Три слова здесь' }, cookie)).body
      const video = (await api(`/ideas/${entry.id}/convert`, 'POST', {}, cookie)).body
      const metadata = (await api(`/documents/${video.id}/review`, 'PATCH', { review: true }, cookie)).body
      return { id: video.id, title, words: 3, reviewAt: metadata.reviewAt }
    }
    const recent = []
    for (let number = 1; number <= 4; number++) recent.push(await makeReview(workspace.id, `Пример ${number}`, owner.cookie))
    await makeReview(privateWorkspace.id, 'Чужой сценарий', viewer.cookie)
    const lookback = (await api(`/documents/${other.id}`, 'GET', undefined, viewer.cookie)).body.comparison
    expect(lookback).toEqual(recent.slice(1).reverse())
  } finally {
    for (const client of clients) client.destroy()
    await stop(server)
  }
}, 30_000)

test.skipIf(!db)('an idea in an empty workspace creates one video and one project on retries', async () => {
  const owner = await api('/auth/register', 'POST', { email: `${randomUUID()}@idea.test`, name: 'Автор идеи', password })
  const { body: workspace } = await api('/workspaces', 'POST', { name: 'Пустая видеокоманда' }, owner.cookie)
  const { body: idea } = await api('/ideas', 'POST', { workspaceId: workspace.id, title: 'Съёмка утром', description: 'Рано утром город пуст' }, owner.cookie)
  const convert = () => api(`/ideas/${idea.id}/convert`, 'POST', {}, owner.cookie)
  const [one, two] = await Promise.all([convert(), convert()])
  expect(one.body.id).toBe(two.body.id)
  const { body: snapshot } = await api(`/workspaces/${workspace.id}`, 'GET', undefined, owner.cookie)
  expect(snapshot.projects).toHaveLength(1)
  expect(snapshot.projects[0].name).toBe('Ролики')
  expect(snapshot.documents).toHaveLength(1)
  expect(snapshot.documents[0]).toMatchObject({ title: 'Съёмка утром', kind: 'video', scriptWords: 4, reviewAt: null })
  expect(snapshot.ideas).toEqual([])
  expect((await call(`/ideas/${idea.id}`, 'PATCH', { title: 'Поздняя правка' }, owner.cookie)).status).toBe(409)
}, 15_000)

test.skipIf(!db)('concurrent idea edits and duplicate transfers are checked against the saved revision', async () => {
  const owner = await api('/auth/register', 'POST', { email: `${randomUUID()}@idea.test`, name: 'Автор', password })
  const { body: workspace } = await api('/workspaces', 'POST', { name: 'Редакция' }, owner.cookie)
  const { body: idea } = await api('/ideas', 'POST', { workspaceId: workspace.id, title: 'Замысел' }, owner.cookie)
  const path = '/ideas/' + idea.id
  const writes = await Promise.all(['Первое описание', 'Второе описание'].map(description =>
    call(path, 'PATCH', { description, revision: idea.revision }, owner.cookie)))
  expect(writes.map(write => write.status).sort()).toEqual([200, 409])
  expect((await call(path + '/convert', 'POST', { revision: idea.revision }, owner.cookie)).status).toBe(409)
  const { body: note } = await api('/documents', 'POST', { workspaceId: workspace.id, title: 'Памятка', kind: 'document', isNote: true }, owner.cookie)
  expect(note.isNote).toBe(true)
  expect((await call('/documents/' + note.id + '/stage', 'PATCH', { from: 'scripts', stage: 'editing' }, owner.cookie)).status).toBe(409)
})
