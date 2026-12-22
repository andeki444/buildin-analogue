import { z } from 'zod'
import { assertWrite, description, HttpError, member, name, throttle, uuid, workspaceLock } from './auth'
import { camel, withTransaction, type Database } from './db'
import { insertDocument, insertProject } from './tree'
import { ideaFields } from './workspaces'

const ideaInput = z.object({
  title: name, description: description.optional(), status: z.enum(['new', 'developing', 'approved', 'produced', 'archived']).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(), projectId: uuid.nullable().optional(), assigneeId: uuid.nullable().optional(),
  imageUrl: z.union([z.string().regex(/^\/api\/files\/[a-f0-9-]{36}$/i), z.url({ protocol: /^https$/ }).max(2048), z.literal(''), z.null()]).optional(),
})

async function checkReferences(db: Database, workspaceId: string, input: Partial<z.infer<typeof ideaInput>>) {
  if (input.projectId && !(await db.query('SELECT 1 FROM projects WHERE id=$1 AND workspace_id=$2 AND trashed_at IS NULL AND archived_at IS NULL', [input.projectId, workspaceId])).rowCount) {
    throw new HttpError(400, 'Проект недоступен')
  }
  if (input.assigneeId && !(await db.query('SELECT 1 FROM members WHERE user_id=$1 AND workspace_id=$2', [input.assigneeId, workspaceId])).rowCount) {
    throw new HttpError(400, 'Выберите участника пространства')
  }
  if (input.imageUrl?.startsWith('/api/files/')) {
    const id = uuid.parse(input.imageUrl.slice('/api/files/'.length))
    if (!(await db.query(`SELECT 1 FROM files WHERE id=$1 AND workspace_id=$2 AND mime LIKE 'image/%'`, [id, workspaceId])).rowCount) {
      throw new HttpError(400, 'Изображение недоступно в этом пространстве')
    }
  }
}

export async function createIdea(userId: string, body: unknown) {
  const input = ideaInput.extend({ workspaceId: uuid }).parse(body)
  return withTransaction(async db => {
    await workspaceLock(db, input.workspaceId)
    assertWrite(await member(db, input.workspaceId, userId, true))
    await checkReferences(db, input.workspaceId, input)
    const row = (await db.query(`INSERT INTO ideas(workspace_id,title,description,status,tags,project_id,assignee_id,image_url)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${ideaFields}`, [input.workspaceId, input.title, input.description ?? '', input.status ?? 'new',
        [...new Set(input.tags ?? [])], input.projectId ?? null, input.assigneeId ?? null, input.imageUrl || null])).rows[0]
    return camel(row)
  })
}

async function lockIdea(db: Database, ideaId: string, userId: string) {
  const found = (await db.query('SELECT workspace_id FROM ideas WHERE id=$1', [ideaId])).rows[0]
  if (!found) throw new HttpError(404, 'Идея не найдена')
  await workspaceLock(db, found.workspace_id)
  assertWrite(await member(db, found.workspace_id, userId, true))
  return (await db.query(`SELECT ${ideaFields} FROM ideas WHERE id=$1`, [ideaId])).rows[0]
}

export async function patchIdea(ideaId: string, userId: string, body: unknown) {
  const input = ideaInput.partial().extend({ revision: z.int().nonnegative().optional() }).parse(body)
  return withTransaction(async db => {
    const current = await lockIdea(db, ideaId, userId)
    if (current.document_id) throw new HttpError(409, 'Идея уже перенесена в сценарии')
    if (input.revision !== undefined && current.revision !== input.revision) {
      throw new HttpError(409, 'Другой участник изменил идею. Скопируйте свой текст перед обновлением страницы')
    }
    await checkReferences(db, current.workspace_id, input)
    const row = (await db.query(`UPDATE ideas SET title=$2,description=$3,status=$4,tags=$5,project_id=$6,assignee_id=$7,image_url=$8,revision=revision+1,updated_at=now()
      WHERE id=$1 RETURNING ${ideaFields}`, [ideaId, input.title ?? current.title, input.description ?? current.description, input.status ?? current.status,
        input.tags ? [...new Set(input.tags)] : current.tags, input.projectId === undefined ? current.project_id : input.projectId,
        input.assigneeId === undefined ? current.assignee_id : input.assigneeId, input.imageUrl === undefined ? current.image_url : input.imageUrl || null])).rows[0]
    return camel(row)
  })
}

export async function convertIdea(ideaId: string, userId: string, body: unknown) {
  const input = z.object({ projectId: uuid.optional(), revision: z.int().nonnegative().optional() }).parse(body)
  return withTransaction(async db => {
    const idea = await lockIdea(db, ideaId, userId)
    if (idea.document_id) return { id: idea.document_id }
    if (input.revision !== undefined && idea.revision !== input.revision) throw new HttpError(409, 'Идея изменилась. Откройте её заново')
    let projectId = input.projectId
    if (projectId) {
      await checkReferences(db, idea.workspace_id, { projectId })
    } else {
      const project = (await db.query<{ id: string }>(`SELECT id FROM projects
        WHERE workspace_id=$1 AND trashed_at IS NULL AND archived_at IS NULL
        ORDER BY (id IS NOT DISTINCT FROM $2::uuid) DESC,position,id LIMIT 1`, [idea.workspace_id, idea.project_id])).rows[0]
      projectId = project?.id ?? (await insertProject(db, { workspaceId: idea.workspace_id, name: 'Ролики' })).id
    }
    const document = await insertDocument(db, { projectId, title: idea.title, kind: 'video' }, idea.description)
    await db.query('UPDATE ideas SET document_id=$2,project_id=$3,updated_at=now() WHERE id=$1', [ideaId, document.id, projectId])
    return { id: document.id }
  })
}

export const uploadLimit = 8 * 1024 * 1024
const magic = (data: Buffer, text: string, offset = 0) => data.subarray(offset, offset + text.length).toString('ascii') === text

function fileMime(file: File, data: Buffer) {
  if (data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png'
  if (data.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg'
  if (magic(data, 'GIF87a') || magic(data, 'GIF89a')) return 'image/gif'
  if (magic(data, 'RIFF') && magic(data, 'WEBP', 8)) return 'image/webp'
  if (magic(data, '%PDF-')) return 'application/pdf'
  if (/\.(md|txt|fountain)$/i.test(file.name)) {
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(data)
      if (!text.includes('\0')) return 'text/plain; charset=utf-8'
    } catch { /* Filename alone does not identify text. */ }
  }
  throw new HttpError(415, 'Поддерживаются PNG, JPEG, GIF, WebP, PDF и UTF-8 текст')
}

export async function saveFile(workspaceId: string, userId: string, file: unknown) {
  await throttle(`files:${userId}`, 40, 3600)
  if (!(file instanceof File) || file.size === 0) throw new HttpError(400, 'Выберите файл')
  if (file.size > uploadLimit) throw new HttpError(413, 'Файл больше 8 МБ')
  const data = Buffer.from(await file.arrayBuffer())
  const mime = fileMime(file, data)
  const name = file.name.replace(/[\u0000-\u001f\u007f/\\]/g, '_').slice(0, 180) || 'file'
  return withTransaction(async db => {
    await workspaceLock(db, workspaceId, true)
    assertWrite(await member(db, workspaceId, userId, true))
    const row = (await db.query('INSERT INTO files(workspace_id,uploader_id,name,mime,data) VALUES($1,$2,$3,$4,$5) RETURNING id', [workspaceId, userId, name, mime, data])).rows[0]
    return { url: `/api/files/${row.id}`, name, mime, size: file.size }
  })
}

export async function getFile(id: string, userId: string) {
  return withTransaction(async db => {
    const file = (await db.query<{ name: string; mime: string; data: Buffer }>(`SELECT f.name,f.mime,f.data FROM files f
      JOIN members m ON m.workspace_id=f.workspace_id AND m.user_id=$2 WHERE f.id=$1`, [id, userId])).rows[0]
    if (!file) throw new HttpError(404, 'Файл недоступен')
    const disposition = file.mime.startsWith('image/') ? 'inline' : 'attachment'
    const filename = encodeURIComponent(file.name.toWellFormed()).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16)}`)
    return new Response(new Uint8Array(file.data), { headers: {
      'Content-Type': file.mime, 'Content-Disposition': `${disposition}; filename*=UTF-8''${filename}`,
      'Cache-Control': 'private, no-store', 'Content-Security-Policy': "default-src 'none'; sandbox", 'X-Content-Type-Options': 'nosniff',
    } })
  })
}
