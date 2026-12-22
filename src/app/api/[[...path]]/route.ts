import { ZodError } from 'zod'
import { appOrigin, authenticate, changePassword, listSessions, revokeOtherSessions, cookie, editProfile, getSession, HttpError, requireSession, uuid } from '@/server/auth'
import { camel, query } from '@/server/db'
import { createComment, listComments, listVersions, resolveComment, restoreVersion, saveVersion, viewVersion } from '@/server/documents'
import { convertIdea, createIdea, getFile, patchIdea, saveFile, uploadLimit } from '@/server/ideas'
import { createDocument, createFolder, createProject, documentAction, getDocument, patchDocument, patchFolder, patchProject, reviewDocument } from '@/server/tree'
import { acceptInvite, changeMember, createInvite, createWorkspace, editWorkspace, getWorkspace, listWorkspaces, searchWorkspace, writableWorkspace } from '@/server/workspaces'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const json = (data: unknown, status = 200, headers: HeadersInit = {}) => Response.json(data, {
  status, headers: { 'Cache-Control': 'private, no-store', ...headers },
})

const clientIp = (request: Request) => process.env.TRUST_PROXY_IP === 'true'
  ? request.headers.get('x-dubl-ip')?.slice(0, 80) ?? 'unknown'
  : 'local'

async function bounded(request: Request, limit: number) {
  const length = request.headers.get('content-length')
  if (length && Number(length) > limit) throw new HttpError(413, 'Запрос слишком большой')
  if (!request.body) return new Uint8Array(0)
  const stream = request.body.getReader()
  let size = 0
  const chunks: Uint8Array[] = []
  try {
    while (true) {
      const part = await stream.read()
      if (part.done) break
      size += part.value.length
      if (size > limit) {
        await stream.cancel()
        throw new HttpError(413, 'Запрос слишком большой')
      }
      chunks.push(part.value)
    }
  } finally { stream.releaseLock() }
  return new Uint8Array(Buffer.concat(chunks, size))
}

async function jsonBody(request: Request) {
  const bytes = await bounded(request, 64 * 1024)
  if (!bytes.length) return {}
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw new HttpError(415, 'Ожидаются данные JSON')
  try { return JSON.parse(new TextDecoder().decode(bytes)) as unknown }
  catch { throw new HttpError(400, 'Не удалось прочитать JSON') }
}

type Context = { params: Promise<{ path?: string[] }> }

async function route(request: Request, context: Context) {
  try {
    const { path: parts = [] } = await context.params
    const [resource, id, action, subId, operation] = parts
    const method = request.method
    const read = method === 'GET'
    const post = method === 'POST'
    const patch = method === 'PATCH'
    const remove = method === 'DELETE'
    const body = () => jsonBody(request)

    if (!read && request.headers.get('origin') !== appOrigin()) throw new HttpError(403, 'Источник запроса не разрешён')
    if (read && resource === 'health' && parts.length === 1) {
      await query('SELECT 1 FROM schema_migrations LIMIT 1')
      return json({ ok: true })
    }
    if (post && resource === 'auth' && parts.length === 2 && (id === 'register' || id === 'login')) {
      const result = await authenticate(id, await body(), clientIp(request))
      return json({ user: result.user }, id === 'register' ? 201 : 200, { 'Set-Cookie': cookie(result.token) })
    }
    const session = await getSession(request.headers.get('cookie'))
    if (read && resource === 'session' && parts.length === 1) {
      return json(session ? { user: camel(session.user), workspaces: await listWorkspaces(session.user.id) } : { user: null, workspaces: [] })
    }
    if (post && resource === 'auth' && id === 'logout' && parts.length === 2) {
      if (session) await query(`WITH revoked AS (DELETE FROM sessions WHERE token_hash=$1 RETURNING token_hash)
        SELECT pg_notify('dubl_session',token_hash) FROM revoked`, [session.digest])
      return json({ ok: true }, 200, { 'Set-Cookie': cookie('', 0) })
    }

    const active = requireSession(session)
    if (post && resource === 'auth' && id === 'password' && parts.length === 2) {
      const token = await changePassword(active, await body(), clientIp(request))
      return json({ ok: true }, 200, { 'Set-Cookie': cookie(token) })
    }
    if (resource === 'auth' && id === 'sessions' && parts.length === 2) {
      if (read) return json(await listSessions(active))
      if (remove) return json(await revokeOtherSessions(active))
    }
    const userId = active.user.id
    if (patch && resource === 'profile' && parts.length === 1) return json(await editProfile(userId, await body()))
    if (resource === 'invitations' && post && parts.length === 2) return json(await acceptInvite(id, active.user))
    if (parts.length === 1 && post) {
      if (resource === 'workspaces') return json(await createWorkspace(userId, await body()), 201)
      if (resource === 'projects') return json(await createProject(userId, await body()), 201)
      if (resource === 'folders') return json(await createFolder(userId, await body()), 201)
      if (resource === 'documents') return json(await createDocument(userId, await body()), 201)
      if (resource === 'ideas') return json(await createIdea(userId, await body()), 201)
    }

    if (!id || !['workspaces', 'projects', 'folders', 'documents', 'ideas', 'files'].includes(resource)) throw new HttpError(404, 'Маршрут не найден')
    const key = uuid.parse(id)
    if (parts.length === 2) {
      if (read && resource === 'workspaces') return json(await getWorkspace(key, userId))
      if (patch && resource === 'workspaces') return json(await editWorkspace(key, userId, await body()))
      if (patch && resource === 'projects') return json(await patchProject(key, userId, await body()))
      if (patch && resource === 'folders') return json(await patchFolder(key, userId, await body()))
      if (patch && resource === 'documents') return json(await patchDocument(key, userId, await body()))
      if (read && resource === 'documents') return json(await getDocument(key, userId))
      if (patch && resource === 'ideas') return json(await patchIdea(key, userId, await body()))
      if (read && resource === 'files') return await getFile(key, userId)
    }
    if (parts.length === 3) {
      if (resource === 'workspaces' && action === 'search' && read) return json(await searchWorkspace(key, userId, new URL(request.url).searchParams.get('q') ?? ''))
      if (resource === 'workspaces' && action === 'invites' && post) return json(await createInvite(key, userId, await body()), 201)
      if (resource === 'workspaces' && action === 'files' && post) {
        await writableWorkspace(key, userId)
        const type = request.headers.get('content-type') ?? ''
        if (!type.startsWith('multipart/form-data;')) throw new HttpError(415, 'Ожидается multipart форма')
        const bytes = await bounded(request, uploadLimit + 24 * 1024)
        const form = await new Response(bytes, { headers: { 'Content-Type': type } }).formData().catch(() => { throw new HttpError(400, 'Не удалось прочитать файл') })
        return json(await saveFile(key, userId, form.get('file')), 201)
      }
      if (resource === 'ideas' && action === 'convert' && post) return json(await convertIdea(key, userId, await body()), 201)
      if (resource === 'documents' && ['favorite','open','duplicate'].includes(action) && post) return json(await documentAction(key, userId, action, await body()))
      if (resource === 'documents' && (action === 'review' || action === 'stage') && patch) return json(await reviewDocument(key, active, await body()))
      if (resource === 'documents' && action === 'comments') {
        if (read) return json(await listComments(key, active))
        if (post) return json(await createComment(key, active, await body()), 201)
      }
      if (resource === 'documents' && action === 'versions') {
        if (read) return json(await listVersions(key, active))
        if (post) return json(await saveVersion(key, active, await body()), 201)
      }
    }
    if (parts.length === 4 && resource === 'workspaces' && action === 'members' && (patch || remove)) {
      return json(await changeMember(key, userId, uuid.parse(subId), patch ? await body() : undefined))
    }
    if (parts.length === 4 && resource === 'documents' && action === 'comments' && patch) return json(await resolveComment(key, uuid.parse(subId), active, await body()))
    if (parts.length === 4 && resource === 'documents' && action === 'versions' && read) return json(await viewVersion(key, uuid.parse(subId), active))
    if (parts.length === 5 && resource === 'documents' && action === 'versions' && operation === 'restore' && post) return json(await restoreVersion(key, uuid.parse(subId), active))
    throw new HttpError(404, 'Маршрут не найден')
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status, error.retryAfter ? { 'Retry-After': String(error.retryAfter) } : {})
    if (error instanceof ZodError) return json({ error: 'Проверьте обязательные поля и формат данных', fields: error.issues.map(issue => issue.path.join('.')) }, 400)
    console.error('HTTP route failed:', error instanceof Error ? error.message : 'Unknown error')
    return json({ error: 'Сервис временно недоступен' }, 503)
  }
}

export { route as GET, route as POST, route as PATCH, route as DELETE }
