import { stages, stageLabels, type Stage } from '../workflow'
import { z } from 'zod'
import { createInitialUpdate } from '../editor/schema'
import { appOrigin, assertWrite, HttpError, member, name, description, uuid, workspaceLock, type Role, type Session } from './auth'
import { camel, pool, query, withTransaction, type Database } from './db'
import { captureReview, cloneContent, documentProjection, liveAccess, loadState, prepareVideoLayout } from './documents'
import { notifyPermissions, projectFields } from './workspaces'

const kind = z.enum(['document', 'video'])
const idOrNull = uuid.nullable().optional()
const moveInput = {
  position: z.number().int().min(0).max(2_000_000_000).optional(), beforeId: idOrNull,
  archivedAt: z.iso.datetime({ offset: true }).nullable().optional(), trashedAt: z.iso.datetime({ offset: true }).nullable().optional(),
}
const projectInput = z.object({ workspaceId: uuid, name, description: description.optional() })
const folderInput = z.object({ projectId: uuid, parentId: idOrNull, name })
export const documentInput = z.object({ projectId: uuid, folderId: idOrNull, parentId: idOrNull, title: name, kind, isNote: z.boolean().optional() })
const projectPatch = z.object({ ...moveInput, name: name.optional(), description: description.optional() })
const folderPatch = z.object({ ...moveInput, projectId: uuid.optional(), parentId: idOrNull, name: name.optional() })
const documentPatch = z.object({ ...moveInput, projectId: uuid.optional(), folderId: idOrNull, parentId: idOrNull, title: name.optional() })
const folderFields = 'id,project_id,parent_id,name,position,archived_at,trashed_at'
const documentFields = 'id,project_id,folder_id,parent_id,title,kind,position,archived_at,trashed_at,updated_at,is_note,stage,review_at,script_words'
type Tree = 'projects' | 'folders' | 'documents'

async function project(db: Database, id: string, active = false) {
  const row = (await db.query(`SELECT ${projectFields} FROM projects WHERE id=$1`, [id])).rows[0]
  if (!row || (active && (row.trashed_at || row.archived_at))) throw new HttpError(404, 'Проект недоступен')
  return row
}

function sameWorkspace(from: string, to: string) {
  if (from !== to) throw new HttpError(400, 'Выберите проект в текущем пространстве')
}

async function assertFolder(db: Database, projectId: string, folderId: string | null | undefined) {
  if (!folderId) return
  const valid = await db.query('SELECT 1 FROM folder_state WHERE id=$1 AND project_id=$2 AND effective_trash IS NULL AND effective_archive IS NULL', [folderId, projectId])
  if (!valid.rowCount) throw new HttpError(400, 'Папка недоступна в выбранном проекте')
}

async function placeDocument(db: Database, projectId: string, folderId: string | null | undefined, parentId: string | null | undefined) {
  if (parentId) {
    const parent = (await db.query(`SELECT d.folder_id FROM documents d JOIN document_state st ON st.id=d.id
      WHERE d.id=$1 AND d.project_id=$2 AND st.effective_trash IS NULL AND st.effective_archive IS NULL`, [parentId, projectId])).rows[0]
    if (!parent) throw new HttpError(400, 'Родительский документ недоступен')
    return parent.folder_id as string | null
  }
  await assertFolder(db, projectId, folderId)
  return folderId ?? null
}

async function avoidCycle(db: Database, table: 'documents' | 'folders', id: string, parentId: string | null) {
  if (!parentId) return
  const cycle = await db.query(`WITH RECURSIVE descendants AS (SELECT id FROM ${table} WHERE id=$1
    UNION ALL SELECT item.id FROM ${table} item JOIN descendants d ON item.parent_id=d.id)
    SELECT 1 FROM descendants WHERE id=$2`, [id, parentId])
  if (cycle.rowCount) throw new HttpError(400, 'Нельзя переместить элемент внутрь себя или вложенного элемента')
}

function siblings(table: Tree, location: string, folderId: string | null, parentId: string | null): [string, Array<string | null>] {
  if (table === 'projects') return ['workspace_id=$1', [location]]
  if (table === 'folders') return ['project_id=$1 AND parent_id IS NOT DISTINCT FROM $2', [location, parentId]]
  return ['project_id=$1 AND folder_id IS NOT DISTINCT FROM $2 AND parent_id IS NOT DISTINCT FROM $3', [location, folderId, parentId]]
}

async function nextPosition(db: Database, table: Tree, location: string, folderId: string | null = null, parentId: string | null = null) {
  const [where, values] = siblings(table, location, folderId, parentId)
  const row = (await db.query(`SELECT COALESCE(MAX(position)+1,0) AS position FROM ${table} WHERE ${where}`, values)).rows[0]
  return row.position as number
}

async function reorder(db: Database, table: Tree, location: string, folderId: string | null, parentId: string | null, id: string, beforeId: string | null) {
  const [where, values] = siblings(table, location, folderId, parentId)
  const ordered = (await db.query<{ id: string }>(`SELECT id FROM ${table} WHERE ${where} ORDER BY position,id`, values)).rows.map(row => row.id)
  const remaining = ordered.filter(item => item !== id)
  const index = beforeId === null ? remaining.length : remaining.indexOf(beforeId)
  if (index < 0) throw new HttpError(400, 'Выберите соседний элемент')
  remaining.splice(index, 0, id)
  await db.query(`UPDATE ${table} item SET position=ordered.ordinality-1 FROM unnest($1::uuid[]) WITH ORDINALITY AS ordered(id,ordinality)
    WHERE item.id=ordered.id AND item.position<>ordered.ordinality-1`, [remaining])
}

export async function insertProject(db: Database, input: z.infer<typeof projectInput>) {
  const position = await nextPosition(db, 'projects', input.workspaceId)
  const row = (await db.query(`INSERT INTO projects(workspace_id,name,description,position) VALUES($1,$2,$3,$4) RETURNING ${projectFields}`,
    [input.workspaceId, input.name, input.description ?? '', position])).rows[0]
  return { ...camel(row), id: row.id as string }
}

export async function createProject(userId: string, body: unknown) {
  const input = projectInput.parse(body)
  return withTransaction(async db => {
    await workspaceLock(db, input.workspaceId)
    assertWrite(await member(db, input.workspaceId, userId, true))
    return insertProject(db, input)
  })
}

export async function createFolder(userId: string, body: unknown) {
  const input = folderInput.parse(body)
  return withTransaction(async db => {
    const original = await project(db, input.projectId)
    await workspaceLock(db, original.workspace_id)
    assertWrite(await member(db, original.workspace_id, userId, true))
    await project(db, input.projectId, true)
    const parentId = input.parentId ?? null
    await assertFolder(db, input.projectId, parentId)
    const position = await nextPosition(db, 'folders', input.projectId, null, parentId)
    return camel((await db.query(`INSERT INTO folders(project_id,parent_id,name,position) VALUES($1,$2,$3,$4) RETURNING ${folderFields}`,
      [input.projectId, parentId, input.name, position])).rows[0])
  })
}

export async function insertDocument(db: Database, input: Omit<z.infer<typeof documentInput>, 'kind'> & { kind: z.infer<typeof kind> | 'screenplay' }, intro?: string, copyFrom?: string) {
  if (input.isNote && input.kind !== 'document') throw new HttpError(400, 'Выберите тип «Документ» для заметки')
  await project(db, input.projectId, true)
  const parentId = input.parentId ?? null
  const folderId = await placeDocument(db, input.projectId, input.folderId, parentId)
  const position = await nextPosition(db, 'documents', input.projectId, folderId, parentId)
  let update: Uint8Array
  if (copyFrom) {
    const current = await loadState(db, copyFrom)
    try {
      if (input.kind === 'video') prepareVideoLayout(current.doc)
      update = cloneContent(current.doc)
    } finally { current.doc.destroy() }
  } else {
    update = createInitialUpdate(input.kind, intro)
  }
  const { text, words } = documentProjection(update, input.kind)
  const row = (await db.query(`INSERT INTO documents(project_id,folder_id,parent_id,title,kind,position,content_text,script_words,is_note)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${documentFields}`,
  [input.projectId, folderId, parentId, input.title, input.kind, position, text, words, input.isNote ?? false])).rows[0]
  await db.query('INSERT INTO document_states(document_id,snapshot) VALUES($1,$2)', [row.id, Buffer.from(update)])
  await db.query(`INSERT INTO document_versions(document_id,revision,label,snapshot) VALUES($1,0,'Создание', $2)`, [row.id, Buffer.from(update)])
  return { ...camel(row), id: row.id as string, favorite: false, lastOpenedAt: null }
}

export async function createDocument(userId: string, body: unknown) {
  const quick = z.object({ workspaceId: uuid, title: name, kind, isNote: z.boolean().optional() }).strict().safeParse(body)
  if (quick.success) {
    const { workspaceId, title, kind } = quick.data
    return withTransaction(async db => {
      await workspaceLock(db, workspaceId)
      assertWrite(await member(db, workspaceId, userId, true))
      const existing = await db.query('SELECT id FROM projects WHERE workspace_id=$1 AND trashed_at IS NULL AND archived_at IS NULL ORDER BY position,id LIMIT 1', [workspaceId])
      const projectId = existing.rows[0]?.id ?? (await insertProject(db, { workspaceId, name: 'Материалы' })).id
      return insertDocument(db, { projectId, title, kind, isNote: quick.data.isNote })
    })
  }
  const input = documentInput.parse(body)
  return withTransaction(async db => {
    const parent = await project(db, input.projectId)
    await workspaceLock(db, parent.workspace_id)
    assertWrite(await member(db, parent.workspace_id, userId, true))
    return insertDocument(db, input)
  })
}

export async function patchProject(id: string, userId: string, body: unknown) {
  const input = projectPatch.parse(body)
  return withTransaction(async db => {
    const initial = await project(db, id)
    await workspaceLock(db, initial.workspace_id)
    assertWrite(await member(db, initial.workspace_id, userId, true))
    const current = await project(db, id)
    await db.query(`UPDATE projects SET name=$2,description=$3,position=$4,archived_at=$5,trashed_at=$6 WHERE id=$1`,
      [id, input.name ?? current.name, input.description ?? current.description, input.position ?? current.position,
        input.archivedAt === undefined ? current.archived_at : input.archivedAt, input.trashedAt === undefined ? current.trashed_at : input.trashedAt])
    if (input.beforeId !== undefined) await reorder(db, 'projects', current.workspace_id, null, null, id, input.beforeId)
    if (input.trashedAt !== undefined || input.archivedAt !== undefined) await notifyPermissions(db, current.workspace_id)
    return camel(await project(db, id))
  })
}

export async function patchFolder(id: string, userId: string, body: unknown) {
  const input = folderPatch.parse(body)
  return withTransaction(async db => {
    const start = (await db.query(`SELECT p.workspace_id FROM folders f JOIN projects p ON p.id=f.project_id WHERE f.id=$1`, [id])).rows[0]
    if (!start) throw new HttpError(404, 'Папка не найдена')
    await workspaceLock(db, start.workspace_id)
    assertWrite(await member(db, start.workspace_id, userId, true))
    const current = (await db.query(`SELECT ${folderFields} FROM folders WHERE id=$1`, [id])).rows[0]
    const projectId = input.projectId ?? current.project_id
    const parentId = input.parentId === undefined ? current.parent_id : input.parentId
    const moving = projectId !== current.project_id || parentId !== current.parent_id
    if (moving) {
      sameWorkspace(start.workspace_id, (await project(db, projectId, true)).workspace_id)
      await assertFolder(db, projectId, parentId)
      await avoidCycle(db, 'folders', id, parentId)
    }
    if (projectId !== current.project_id) {
      await db.query(`WITH RECURSIVE subtree AS (SELECT id FROM folders WHERE id=$1 UNION ALL SELECT f.id FROM folders f JOIN subtree t ON f.parent_id=t.id)
        UPDATE documents SET project_id=$2 WHERE folder_id IN (SELECT id FROM subtree)`, [id, projectId])
      await db.query(`WITH RECURSIVE subtree AS (SELECT id FROM folders WHERE id=$1 UNION ALL SELECT f.id FROM folders f JOIN subtree t ON f.parent_id=t.id)
        UPDATE folders SET project_id=$2 WHERE id IN (SELECT id FROM subtree)`, [id, projectId])
    }
    const position = input.position ?? (moving ? await nextPosition(db, 'folders', projectId, null, parentId) : current.position)
    await db.query(`UPDATE folders SET name=$2,parent_id=$3,position=$4,archived_at=$5,trashed_at=$6 WHERE id=$1`,
      [id, input.name ?? current.name, parentId, position, input.archivedAt === undefined ? current.archived_at : input.archivedAt,
        input.trashedAt === undefined ? current.trashed_at : input.trashedAt])
    if (input.beforeId !== undefined) await reorder(db, 'folders', projectId, null, parentId, id, input.beforeId)
    if (moving || input.trashedAt !== undefined || input.archivedAt !== undefined) await notifyPermissions(db, start.workspace_id)
    return camel((await db.query(`SELECT ${folderFields} FROM folders WHERE id=$1`, [id])).rows[0])
  })
}

export async function docLocation(db: Database, id: string) {
  const row = (await db.query<{ workspace_id: string }>('SELECT p.workspace_id FROM documents d JOIN projects p ON p.id=d.project_id WHERE d.id=$1', [id])).rows[0]
  if (!row) throw new HttpError(404, 'Документ не найден')
  return row.workspace_id
}

export async function documentAccess(db: Database, id: string, userId: string) {
  const row = (await db.query<{ workspace_id: string; role: Role; archived: boolean }>(`SELECT p.workspace_id,m.role,(st.effective_archive IS NOT NULL) AS archived
    FROM document_state st JOIN projects p ON p.id=st.project_id JOIN members m ON m.workspace_id=p.workspace_id AND m.user_id=$2
    WHERE st.id=$1 AND st.effective_trash IS NULL`, [id, userId])).rows[0]
  if (!row) throw new HttpError(404, 'Документ недоступен')
  return row
}

function wsUrl(documentId: string) {
  const publicUrl = process.env.PUBLIC_COLLAB_URL
  const url = publicUrl ? new URL(publicUrl) : new URL('/collab', appOrigin())
  if (url.protocol === 'http:') url.protocol = 'ws:'
  if (url.protocol === 'https:') url.protocol = 'wss:'
  if (!publicUrl && url.protocol === 'ws:' && ['127.0.0.1', 'localhost'].includes(url.hostname) && url.port === '3000') {
    url.port = process.env.COLLAB_PORT || '3001'
  }
  url.searchParams.set('documentId', documentId)
  return url.toString()
}

export async function getDocument(id: string, userId: string) {
  return withTransaction(async db => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const access = await documentAccess(db, id, userId)
    const row = (await db.query(`SELECT d.id,d.project_id,d.folder_id,d.parent_id,d.title,d.kind,d.position,d.archived_at,d.trashed_at,d.updated_at,d.is_note,d.stage,d.review_at,d.script_words,
      st.effective_archive AS effective_archived_at,COALESCE(f.favorite,false) AS favorite,f.last_opened_at FROM documents d
      JOIN document_state st ON st.id=d.id LEFT JOIN document_preferences f ON f.document_id=d.id AND f.user_id=$2 WHERE d.id=$1`, [id, userId])).rows[0]
    const parent = await project(db, row.project_id)
    const workspace = (await db.query('SELECT id,name,description FROM workspaces WHERE id=$1', [access.workspace_id])).rows[0]
    const comparison = row.kind === 'video' ? (await db.query<{ id: string; title: string; words: number; review_at: Date }>(`
      SELECT d.id,d.title,d.script_words AS words,d.review_at
      FROM documents d JOIN projects p ON p.id=d.project_id JOIN document_state st ON st.id=d.id
      WHERE p.workspace_id=$1 AND d.id<>$2 AND d.kind='video' AND d.review_at IS NOT NULL
        AND d.script_words>0 AND st.effective_trash IS NULL
      ORDER BY d.review_at DESC,d.id LIMIT 3`, [access.workspace_id, id])).rows.map(camel) : []
    return { document: camel(row), project: camel(parent), workspace: { ...workspace, role: access.role }, wsUrl: wsUrl(id), comparison }
  })
}

export async function patchDocument(id: string, userId: string, body: unknown) {
  const input = documentPatch.parse(body)
  return withTransaction(async db => {
    const workspaceId = await docLocation(db, id)
    await workspaceLock(db, workspaceId)
    assertWrite(await member(db, workspaceId, userId, true))
    const current = (await db.query(`SELECT ${documentFields} FROM documents WHERE id=$1`, [id])).rows[0]
    const projectId = input.projectId ?? current.project_id
    const parentId = input.parentId === undefined ? current.parent_id : input.parentId
    let folderId = input.folderId === undefined ? current.folder_id : input.folderId
    const moving = projectId !== current.project_id || parentId !== current.parent_id || folderId !== current.folder_id
    if (moving) {
      sameWorkspace(workspaceId, (await project(db, projectId, true)).workspace_id)
      folderId = await placeDocument(db, projectId, folderId, parentId)
      await avoidCycle(db, 'documents', id, parentId)
      await db.query(`WITH RECURSIVE subtree AS (SELECT id FROM documents WHERE id=$1 UNION ALL SELECT d.id FROM documents d JOIN subtree t ON d.parent_id=t.id)
        UPDATE documents SET project_id=$2,folder_id=$3 WHERE id<>$1 AND id IN (SELECT id FROM subtree)`, [id, projectId, folderId])
    }
    const position = input.position ?? (moving ? await nextPosition(db, 'documents', projectId, folderId, parentId) : current.position)
    await db.query(`UPDATE documents SET title=$2,project_id=$3,folder_id=$4,parent_id=$5,position=$6,archived_at=$7,trashed_at=$8,updated_at=now() WHERE id=$1`,
      [id, input.title ?? current.title, projectId, folderId, parentId, position,
        input.archivedAt === undefined ? current.archived_at : input.archivedAt, input.trashedAt === undefined ? current.trashed_at : input.trashedAt])
    if (input.beforeId !== undefined) await reorder(db, 'documents', projectId, folderId, parentId, id, input.beforeId)
    if (moving || input.trashedAt !== undefined || input.archivedAt !== undefined) await notifyPermissions(db, workspaceId)
    return camel((await db.query(`SELECT ${documentFields} FROM documents WHERE id=$1`, [id])).rows[0])
  })
}

export async function reviewDocument(id: string, session: Session, body: unknown) {
  const input = z.union([
    z.object({ stage: z.enum(stages), from: z.enum(stages) }).strict(),
    z.object({ review: z.boolean() }).strict(),
  ]).parse(body)
  const stage = 'stage' in input ? input.stage : input.review ? 'review' : 'scripts'
  return withTransaction(async db => {
    const workspaceId = await docLocation(db, id)
    await workspaceLock(db, workspaceId)
    const access = await liveAccess(db, id, session.digest, true)
    if (!access) throw new HttpError(404, 'Документ недоступен')
    assertWrite(access.role)
    if (access.archived) throw new HttpError(403, 'Восстановите сценарий из архива')
    const current = (await db.query<{ id: string; kind: string; stage: Stage; review_at: Date | null; script_words: number | null }>(
      'SELECT id,kind,stage,review_at,script_words FROM documents WHERE id=$1 FOR UPDATE', [id])).rows[0]
    if (current.kind !== 'video') throw new HttpError(409, 'Менять этап можно только у сценария ролика')
    if (current.stage === stage) return camel(current)
    if ('from' in input ? current.stage !== input.from : !['scripts', 'review'].includes(current.stage)) {
      throw new HttpError(409, 'Этап уже изменён другим участником. Обновите список')
    }
    const label = stage === 'review' ? 'Передано на проверку' : 'Этап «' + stageLabels[stage] + '»'
    const words = await captureReview(db, id, label)
    const updated = (await db.query(`UPDATE documents SET stage=$2,
      review_at=CASE WHEN $2='scripts' THEN NULL ELSE clock_timestamp() END,
      script_words=$3,updated_at=now() WHERE id=$1 RETURNING id,kind,stage,review_at,script_words`, [id, stage, words])).rows[0]
    await notifyPermissions(db, workspaceId)
    return camel(updated)
  })
}

export async function documentAction(id: string, userId: string, action: string, body: unknown) {
  if (action === 'duplicate') {
    return withTransaction(async db => {
      const workspaceId = await docLocation(db, id)
      await workspaceLock(db, workspaceId)
      const access = await documentAccess(db, id, userId)
      assertWrite(access.role)
      const source = (await db.query(`SELECT ${documentFields} FROM documents WHERE id=$1`, [id])).rows[0]
      return insertDocument(db, { projectId: source.project_id, folderId: source.folder_id, parentId: source.parent_id,
        kind: source.kind, isNote: source.is_note, title: `${source.title.slice(0, 132)} (копия)` }, undefined, id)
    })
  }
  await documentAccess(pool(), id, userId)
  if (action === 'favorite') {
    const { favorite } = z.object({ favorite: z.boolean() }).parse(body)
    await query(`INSERT INTO document_preferences(document_id,user_id,favorite) VALUES($1,$2,$3)
      ON CONFLICT (document_id,user_id) DO UPDATE SET favorite=EXCLUDED.favorite`, [id, userId, favorite])
  } else {
    await query(`INSERT INTO document_preferences(document_id,user_id,last_opened_at) VALUES($1,$2,now())
      ON CONFLICT (document_id,user_id) DO UPDATE SET last_opened_at=EXCLUDED.last_opened_at`, [id, userId])
  }
  return { ok: true }
}
