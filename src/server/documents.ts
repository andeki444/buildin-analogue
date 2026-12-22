import * as Y from 'yjs'
import { getSchema } from '@tiptap/core'
import { yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap'
import { z } from 'zod'
import { appendVideoSections, countScriptWords, documentExtensions, fragmentName, hasVideoSections, validateVideoLayout, type DocumentKind } from '../editor/schema'
import { assertWrite, canWrite, digest, HttpError, workspaceLock, type Role, type Session, type User } from './auth'
import { camel, pool, withTransaction, type Database } from './db'

export const maxUpdateBytes = 2 * 1024 * 1024
const maxStateBytes = 8 * 1024 * 1024
const schema = getSchema(documentExtensions)
type StateRow = { snapshot: Buffer; snapshot_revision: number; revision: number; updates: Buffer[]; tail_size: number; last_version_at: Date; kind: DocumentKind }

export async function loadState(db: Database, documentId: string) {
  const row = (await db.query<StateRow>(`SELECT s.snapshot,s.snapshot_revision,s.revision,s.last_version_at,d.kind,
    ARRAY(SELECT u.data FROM document_updates u WHERE u.document_id=s.document_id ORDER BY u.revision) AS updates,
    COALESCE((SELECT sum(octet_length(u.data)) FROM document_updates u WHERE u.document_id=s.document_id),0)::int AS tail_size
    FROM document_states s JOIN documents d ON d.id=s.document_id WHERE s.document_id=$1`, [documentId])).rows[0]
  if (!row) throw new HttpError(404, 'Документ недоступен')
  const doc = new Y.Doc()
  doc.getXmlFragment(fragmentName)
  try {
    Y.applyUpdate(doc, row.snapshot)
    for (const update of row.updates) Y.applyUpdate(doc, update)
  } catch (error) {
    doc.destroy()
    throw error
  }
  return { doc, revision: row.revision, baseRevision: row.snapshot_revision, lastVersion: row.last_version_at, kind: row.kind, tailSize: row.tail_size }
}

export function cloneContent(source: Y.Doc): Uint8Array {
  const copy = new Y.Doc()
  const fragment = copy.getXmlFragment(fragmentName)
  fragment.insert(0, cloneNodes(source))
  const update = Y.encodeStateAsUpdate(copy)
  copy.destroy()
  return update
}

function cloneNodes(source: Y.Doc) {
  return source.getXmlFragment(fragmentName).toArray().map(node => {
    if (node instanceof Y.XmlHook) throw new HttpError(400, 'Неподдерживаемая структура версии')
    return node.clone()
  })
}

export async function liveAccess(db: Database, documentId: string, sessionHash: string, lock = false) {
  const row = (await db.query<User & { role: Role; workspace_id: string; archived: boolean; review_at: Date | null }>(`SELECT u.id,u.name,u.email,u.avatar_url,m.role,p.workspace_id,d.review_at,
    st.effective_archive IS NOT NULL AS archived FROM document_state st JOIN documents d ON d.id=st.id JOIN projects p ON p.id=st.project_id
    JOIN members m ON m.workspace_id=p.workspace_id JOIN sessions s ON s.user_id=m.user_id JOIN users u ON u.id=m.user_id
    WHERE st.id=$1 AND s.token_hash=$2 AND s.expires_at>now() AND st.effective_trash IS NULL ${lock ? 'FOR SHARE OF m,s' : ''}`, [documentId, sessionHash])).rows[0]
  return row ? { user: { id: row.id, name: row.name, email: row.email, avatar_url: row.avatar_url },
    editable: canWrite(row.role) && !row.archived, archived: row.archived, reviewAt: row.review_at?.toISOString() ?? null,
    workspaceId: row.workspace_id, role: row.role } : null
}

export async function readSync(documentId: string, sessionHash: string) {
  const state = await withTransaction(async db => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const access = await liveAccess(db, documentId, sessionHash)
    if (!access) return null
    const current = await loadState(db, documentId)
    try {
      if (current.kind === 'video' && !hasVideoSections(current.doc)) return { legacy: true as const, workspaceId: access.workspaceId }
      return { ...access, legacy: false as const, update: Y.encodeStateAsUpdate(current.doc), revision: current.revision }
    } finally { current.doc.destroy() }
  })
  if (!state || !state.legacy) return state

  return withTransaction(async db => {
    await workspaceLock(db, state.workspaceId, true)
    const access = await liveAccess(db, documentId, sessionHash, true)
    if (!access) return null
    await db.query('SELECT document_id FROM document_states WHERE document_id=$1 FOR UPDATE', [documentId])
    const current = await loadState(db, documentId)
    try {
      const revision = await upgradeLegacyVideo(db, documentId, current)
      return { ...access, update: Y.encodeStateAsUpdate(current.doc), revision }
    } finally { current.doc.destroy() }
  })
}

export async function getChanges(documentId: string, after: number) {
  const current = (await pool().query<{ snapshot: Buffer; snapshot_revision: number; updates: Buffer[]; revision: number }>(`SELECT s.snapshot,s.snapshot_revision,s.revision,
    ARRAY(SELECT u.data FROM document_updates u WHERE u.document_id=s.document_id AND u.revision>$2 ORDER BY u.revision) AS updates
    FROM document_states s WHERE s.document_id=$1`, [documentId, after])).rows[0]
  if (!current || current.revision <= after) return null
  if (after < current.snapshot_revision) current.updates.unshift(current.snapshot)
  const update = current.updates.length === 1 ? current.updates[0] : Y.mergeUpdates(current.updates)
  return { update, revision: current.revision }
}

function projectContent(doc: Y.Doc, kind?: DocumentKind) {
  if (doc.share.size > 1 || doc.store.pendingStructs || doc.store.pendingDs) throw new HttpError(400, 'Правка ссылается на отсутствующие данные')
  try {
    const json = yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(fragmentName))
    const model = schema.nodeFromJSON(json)
    model.check()
    if (kind === 'video' && !validateVideoLayout(model)) {
      throw new HttpError(400, 'Сохраните раскадровку и таблицу реквизита в конце сценария')
    }
    return { text: model.textBetween(0, model.content.size, '\n').replaceAll('\0', ''),
      words: kind === 'video' ? countScriptWords(model) : null }
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, 'Документ содержит неподдерживаемую структуру')
  }
}

export function documentProjection(update: Uint8Array, kind: DocumentKind) {
  const doc = new Y.Doc()
  try {
    doc.getXmlFragment(fragmentName)
    Y.applyUpdate(doc, update)
    return projectContent(doc, kind)
  } finally { doc.destroy() }
}

export function prepareVideoLayout(doc: Y.Doc) {
  if (hasVideoSections(doc)) return undefined
  let update: Uint8Array | undefined
  const record = (delta: Uint8Array) => { update = delta }
  doc.on('update', record)
  try {
    doc.transact(() => appendVideoSections(doc))
  } finally { doc.off('update', record) }
  return update
}

async function upgradeLegacyVideo(db: Database, documentId: string, current: Awaited<ReturnType<typeof loadState>>) {
  const update = prepareVideoLayout(current.doc)
  return update ? persist(db, documentId, current, update, false) : current.revision
}

async function persist(db: Database, documentId: string, current: Awaited<ReturnType<typeof loadState>>, update: Uint8Array, authored = true) {
  const { text, words } = projectContent(current.doc, current.kind)
  const snapshot = Buffer.from(Y.encodeStateAsUpdate(current.doc))
  if (snapshot.length > maxStateBytes || text.length > 2_000_000) throw new HttpError(413, 'Достигнут предел размера документа')
  const revision = current.revision + 1
  if (revision - current.baseRevision >= 64 || current.tailSize + update.length >= 1024 * 1024) {
    await db.query(`UPDATE document_states SET snapshot=$2,snapshot_revision=$3,revision=$3 WHERE document_id=$1`, [documentId, snapshot, revision])
    await db.query('DELETE FROM document_updates WHERE document_id=$1', [documentId])
  } else {
    await db.query(`INSERT INTO document_updates(document_id,revision,data) VALUES($1,$2,$3)`, [documentId, revision, Buffer.from(update)])
    await db.query('UPDATE document_states SET revision=$2 WHERE document_id=$1', [documentId, revision])
  }
  if (authored && Date.now() - current.lastVersion.getTime() > 10 * 60 * 1000) {
    await db.query(`INSERT INTO document_versions(document_id,revision,label,snapshot) VALUES($1,$2,'Автоснимок',$3)`, [documentId, revision, snapshot])
    await db.query('UPDATE document_states SET last_version_at=now() WHERE document_id=$1', [documentId])
  }
  await db.query('UPDATE documents SET content_text=$2,script_words=$3,updated_at=CASE WHEN $4 THEN now() ELSE updated_at END WHERE id=$1',
    [documentId, text, words, authored])
  await db.query(`SELECT pg_notify('dubl_document', $1)`, [documentId])
  return revision
}

async function lockDocument(db: Database, documentId: string, access: Awaited<ReturnType<typeof liveAccess>>, sessionHash: string) {
  if (!access) throw new HttpError(403, 'Доступ к документу отозван')
  await workspaceLock(db, access.workspaceId, true)
  const active = await liveAccess(db, documentId, sessionHash, true)
  if (!active?.editable) throw new HttpError(403, 'Доступ к редактированию отозван')
  await db.query('SELECT document_id FROM document_states WHERE document_id=$1 FOR UPDATE', [documentId])
  return active
}

export async function storeUpdate(documentId: string, sessionHash: string, updateId: string, update: Buffer) {
  return withTransaction(async db => {
    const access = await lockDocument(db, documentId, await liveAccess(db, documentId, sessionHash), sessionHash)
    const checksum = digest(update)
    const previous = (await db.query<{ digest: string; revision: number }>(`SELECT digest,revision FROM update_receipts
      WHERE document_id=$1 AND user_id=$2 AND update_id=$3`, [documentId, access.user.id, updateId])).rows[0]
    if (previous) {
      if (previous.digest !== checksum) throw new HttpError(400, 'Идентификатор правки уже использован')
      return previous.revision
    }
    const current = await loadState(db, documentId)
    try {
      let integrated: Uint8Array | undefined
      current.doc.once('update', (delta: Uint8Array) => { integrated = delta })
      try { Y.applyUpdate(current.doc, update) } catch { throw new HttpError(400, 'Не удалось разобрать правку') }
      if (current.doc.store.pendingStructs || current.doc.store.pendingDs) throw new HttpError(400, 'В правке отсутствуют необходимые изменения')
      const revision = integrated ? await persist(db, documentId, current, integrated) : current.revision
      await db.query(`INSERT INTO update_receipts(document_id,user_id,update_id,digest,revision) VALUES($1,$2,$3,$4,$5)`,
        [documentId, access.user.id, updateId, checksum, revision])
      return revision
    } finally { current.doc.destroy() }
  })
}

export async function listVersions(documentId: string, session: Session) {
  return withTransaction(async db => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    if (!await liveAccess(db, documentId, session.digest)) throw new HttpError(404, 'Документ недоступен')
    const versions = await db.query('SELECT id,created_at,label,revision FROM document_versions WHERE document_id=$1 ORDER BY created_at DESC,id LIMIT 200', [documentId])
    return { versions: versions.rows.map(camel) }
  })
}

export async function viewVersion(documentId: string, versionId: string, session: Session) {
  return withTransaction(async db => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    if (!await liveAccess(db, documentId, session.digest)) throw new HttpError(404, 'Документ недоступен')
    const row = (await db.query<{ id: string; created_at: Date; label: string; revision: number; snapshot: Buffer }>(
      'SELECT id,created_at,label,revision,snapshot FROM document_versions WHERE document_id=$1 AND id=$2', [documentId, versionId])).rows[0]
    if (!row) throw new HttpError(404, 'Версия не найдена')
    const { snapshot, ...meta } = row
    const doc = new Y.Doc()
    try {
      doc.getXmlFragment(fragmentName)
      Y.applyUpdate(doc, snapshot)
      return { version: camel(meta), text: projectContent(doc).text }
    } finally { doc.destroy() }
  })
}

export async function saveVersion(documentId: string, session: Session, body: unknown) {
  const { label } = z.object({ label: z.string().trim().min(1).max(140) }).parse(body)
  return withTransaction(async db => {
    await lockDocument(db, documentId, await liveAccess(db, documentId, session.digest), session.digest)
    const current = await loadState(db, documentId)
    try {
      const snapshot = Buffer.from(Y.encodeStateAsUpdate(current.doc))
      const row = (await db.query(`INSERT INTO document_versions(document_id,revision,label,snapshot) VALUES($1,$2,$3,$4)
        RETURNING id,created_at,label,revision`, [documentId, current.revision, label, snapshot])).rows[0]
      await db.query('UPDATE document_states SET last_version_at=now() WHERE document_id=$1', [documentId])
      return camel(row)
    } finally { current.doc.destroy() }
  })
}

export async function captureReview(db: Database, documentId: string, label: string) {
  await db.query('SELECT document_id FROM document_states WHERE document_id=$1 FOR UPDATE', [documentId])
  const current = await loadState(db, documentId)
  try {
    const revision = await upgradeLegacyVideo(db, documentId, current)
    const { words } = projectContent(current.doc, current.kind)
    await db.query(`INSERT INTO document_versions(document_id,revision,label,snapshot) VALUES($1,$2,$4,$3)`,
      [documentId, revision, Buffer.from(Y.encodeStateAsUpdate(current.doc)), label])
    await db.query('UPDATE document_states SET last_version_at=now() WHERE document_id=$1', [documentId])
    return words
  } finally { current.doc.destroy() }
}

export async function restoreVersion(documentId: string, versionId: string, session: Session) {
  return withTransaction(async db => {
    await lockDocument(db, documentId, await liveAccess(db, documentId, session.digest), session.digest)
    const version = (await db.query<{ snapshot: Buffer; label: string }>('SELECT snapshot,label FROM document_versions WHERE id=$1 AND document_id=$2', [versionId, documentId])).rows[0]
    if (!version) throw new HttpError(404, 'Версия не найдена')
    const current = await loadState(db, documentId)
    const restored = new Y.Doc()
    try {
      Y.applyUpdate(restored, version.snapshot)
      if (current.kind === 'video') prepareVideoLayout(restored)
      const before = Buffer.from(Y.encodeStateAsUpdate(current.doc))
      await db.query(`INSERT INTO document_versions(document_id,revision,label,snapshot) VALUES($1,$2,'До восстановления',$3)`, [documentId, current.revision, before])
      await db.query('UPDATE document_states SET last_version_at=now() WHERE document_id=$1', [documentId])
      const fragment = current.doc.getXmlFragment(fragmentName)
      const nodes = cloneNodes(restored)
      let update: Uint8Array | undefined
      current.doc.once('update', (delta: Uint8Array) => { update = delta })
      current.doc.transact(() => { fragment.delete(0, fragment.length); fragment.insert(0, nodes) })
      const revision = update ? await persist(db, documentId, current, update) : current.revision
      await db.query(`INSERT INTO document_versions(document_id,revision,label,snapshot) VALUES($1,$2,$3,$4)`,
        [documentId, revision, `Восстановлено: ${version.label.slice(0, 120)}`, Buffer.from(Y.encodeStateAsUpdate(current.doc))])
      return { revision }
    } finally { current.doc.destroy(); restored.destroy() }
  })
}

const bodyText = z.string().trim().min(1).max(5000)
const position = z.string().min(2).max(512).regex(/^[\w+/=-]+$/)
const commentInput = z.object({ body: bodyText, parentId: z.uuid().nullable().optional(),
  anchor: z.object({ from: position, to: position, quote: z.string().max(320).optional() }).nullable().optional() })

export async function listComments(documentId: string, session: Session) {
  return withTransaction(async db => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    if (!await liveAccess(db, documentId, session.digest)) throw new HttpError(404, 'Документ недоступен')
    const rows = (await db.query(`SELECT c.id,c.body,c.anchor,c.parent_id,c.resolved_at,c.created_at,
      jsonb_build_object('id',u.id,'name',u.name,'avatarUrl',u.avatar_url) AS author FROM comments c JOIN users u ON u.id=c.author_id
      WHERE c.document_id=$1 ORDER BY c.created_at,c.id`, [documentId])).rows
    const replies = new Map<string, ReturnType<typeof camel>[]>()
    for (const row of rows) if (row.parent_id) {
      const bucket = replies.get(row.parent_id) ?? []
      bucket.push(camel(row))
      replies.set(row.parent_id, bucket)
    }
    return { threads: rows.filter(row => !row.parent_id).map(row => ({ ...camel(row), replies: replies.get(row.id) ?? [] })) }
  })
}

async function mayComment(db: Database, documentId: string, session: Session) {
  const access = await liveAccess(db, documentId, session.digest)
  if (!access) throw new HttpError(404, 'Документ недоступен')
  await workspaceLock(db, access.workspaceId, true)
  const current = await liveAccess(db, documentId, session.digest, true)
  if (!current) throw new HttpError(404, 'Документ недоступен')
  assertWrite(current.role)
  if (current.archived) throw new HttpError(403, 'Архивный документ доступен для чтения')
}

export async function createComment(documentId: string, session: Session, body: unknown) {
  const input = commentInput.parse(body)
  return withTransaction(async db => {
    await mayComment(db, documentId, session)
    if (input.parentId) {
      const parent = await db.query('SELECT 1 FROM comments WHERE id=$1 AND document_id=$2 AND parent_id IS NULL FOR SHARE', [input.parentId, documentId])
      if (!parent.rowCount) throw new HttpError(404, 'Обсуждение не найдено')
    }
    if (input.anchor && !input.parentId) {
      try { for (const value of [input.anchor.from, input.anchor.to]) Y.decodeRelativePosition(Buffer.from(value, 'base64')) }
      catch { throw new HttpError(400, 'Недействительная привязка к тексту') }
    }
    const row = (await db.query(`INSERT INTO comments(document_id,author_id,parent_id,body,anchor) VALUES($1,$2,$3,$4,$5)
      RETURNING id,body,created_at,anchor,resolved_at`, [documentId, session.user.id, input.parentId ?? null, input.body, input.parentId ? null : input.anchor ?? null])).rows[0]
    return { ...camel(row), author: camel(session.user), replies: [] }
  })
}

export async function resolveComment(documentId: string, commentId: string, session: Session, body: unknown) {
  const { resolved } = z.object({ resolved: z.boolean() }).parse(body)
  return withTransaction(async db => {
    await mayComment(db, documentId, session)
    const result = await db.query(`UPDATE comments SET resolved_at=CASE WHEN $3 THEN now() ELSE NULL END
      WHERE document_id=$1 AND id=$2 AND parent_id IS NULL`, [documentId, commentId, resolved])
    if (!result.rowCount) throw new HttpError(404, 'Обсуждение не найдено')
    return { ok: true }
  })
}
