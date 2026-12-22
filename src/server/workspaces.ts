import { z } from 'zod'
import { appOrigin, assertManage, assertWrite, digest, email, HttpError, member, name, description, opaqueToken, roleSchema, throttle, uuid, workspaceLock, type Role, type User } from './auth'
import { camel, pool, query, withTransaction, type Database } from './db'

export function notifyPermissions(db: Database, workspaceId: string) {
  return db.query(`SELECT pg_notify('dubl_acl', $1)`, [workspaceId])
}

export async function listWorkspaces(userId: string) {
  return (await query(`SELECT w.id,w.name,w.description,m.role FROM workspaces w JOIN members m ON m.workspace_id=w.id
    WHERE m.user_id=$1 ORDER BY w.created_at,w.id`, [userId])).rows
}

const workspaceInput = z.object({ name, description: description.optional() })

export async function createWorkspace(userId: string, body: unknown) {
  const input = workspaceInput.parse(body)
  return withTransaction(async db => {
    const workspace = (await db.query(`INSERT INTO workspaces(name,description) VALUES($1,$2) RETURNING id,name,description`, [input.name, input.description ?? ''])).rows[0]
    await db.query(`INSERT INTO members(workspace_id,user_id,role) VALUES($1,$2,'owner')`, [workspace.id, userId])
    return { ...workspace, role: 'owner' }
  })
}

export async function editWorkspace(workspaceId: string, userId: string, body: unknown) {
  const input = workspaceInput.partial().parse(body)
  return withTransaction(async db => {
    await workspaceLock(db, workspaceId)
    const role = await member(db, workspaceId, userId, true)
    assertManage(role)
    const workspace = (await db.query(`UPDATE workspaces SET name=COALESCE($2,name),description=COALESCE($3,description)
      WHERE id=$1 RETURNING id,name,description`, [workspaceId, input.name, input.description])).rows[0]
    return { ...workspace, role }
  })
}

export const projectFields = 'id,workspace_id,name,description,position,archived_at,trashed_at'
export const ideaFields = 'id,workspace_id,project_id,assignee_id,image_url,title,description,status,tags,document_id,revision,updated_at,created_at'

export async function getWorkspace(workspaceId: string, userId: string) {
  return withTransaction(async db => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const role = await member(db, workspaceId, userId)
    const w = (await db.query('SELECT id,name,description FROM workspaces WHERE id=$1', [workspaceId])).rows[0]
    const projects = (await db.query(`SELECT ${projectFields} FROM projects WHERE workspace_id=$1 AND ($2 OR trashed_at IS NULL) ORDER BY position,id`, [workspaceId, role !== 'viewer'])).rows
    const folders = (await db.query(`SELECT f.id,f.project_id,f.parent_id,f.name,f.position,f.archived_at,f.trashed_at,
      f.effective_archive AS effective_archived_at,f.effective_trash AS effective_trashed_at FROM folder_state f JOIN projects p ON p.id=f.project_id
      WHERE p.workspace_id=$1 AND ($2 OR f.effective_trash IS NULL) ORDER BY f.position,f.id`, [workspaceId, role !== 'viewer'])).rows
    const documents = (await db.query(`SELECT d.id,d.project_id,d.folder_id,d.parent_id,d.title,d.kind,d.position,d.archived_at,d.trashed_at,d.updated_at,d.is_note,d.stage,d.review_at,d.script_words,
      st.effective_archive AS effective_archived_at,st.effective_trash AS effective_trashed_at,COALESCE(dp.favorite,false) AS favorite,dp.last_opened_at
      FROM documents d JOIN projects p ON p.id=d.project_id JOIN document_state st ON st.id=d.id
      LEFT JOIN document_preferences dp ON dp.document_id=d.id AND dp.user_id=$2
      WHERE p.workspace_id=$1 AND ($3 OR st.effective_trash IS NULL) ORDER BY d.position,d.id`, [workspaceId, userId, role !== 'viewer'])).rows
    const members = (await db.query(`SELECT u.id,u.name,CASE WHEN $2 OR u.id=$3 THEN u.email ELSE '' END AS email,u.avatar_url,m.role
      FROM members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=$1 ORDER BY m.role,u.name`, [workspaceId, role === 'owner' || role === 'admin', userId])).rows
    const ideas = (await db.query(`SELECT ${ideaFields} FROM ideas WHERE workspace_id=$1 AND document_id IS NULL ORDER BY updated_at DESC,id`, [workspaceId])).rows
    return { ...w, role, projects: projects.map(camel), folders: folders.map(camel), documents: documents.map(camel), members: members.map(camel), ideas: ideas.map(camel) }
  })
}

const inviteRole = roleSchema.exclude(['owner'])
const inviteInput = z.object({ email, role: inviteRole })

export async function createInvite(workspaceId: string, userId: string, body: unknown) {
  const input = inviteInput.parse(body)
  await throttle(`invite:${userId}`, 45, 3600)
  const token = opaqueToken()
  await withTransaction(async db => {
    await workspaceLock(db, workspaceId)
    const role = await member(db, workspaceId, userId, true)
    assertManage(role)
    if (input.role === 'admin' && role !== 'owner') throw new HttpError(403, 'Администратора назначает владелец')
    const existing = await db.query(`SELECT 1 FROM members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=$1 AND u.email=$2`, [workspaceId, input.email])
    if (existing.rowCount) throw new HttpError(409, 'Этот пользователь уже в команде')
    await db.query(`DELETE FROM invites WHERE workspace_id=$1 AND email=$2 AND used_at IS NULL`, [workspaceId, input.email])
    await db.query(`INSERT INTO invites(token_hash,workspace_id,email,role,expires_at) VALUES($1,$2,$3,$4,now()+interval '7 days')`, [digest(token), workspaceId, input.email, input.role])
  })
  return { url: `${appOrigin()}/?invite=${token}` }
}

export async function acceptInvite(token: string, user: User) {
  if (!/^[\w-]{43}$/.test(token)) throw new HttpError(404, 'Приглашение недоступно')
  return withTransaction(async db => {
    const tokenHash = digest(token)
    const initial = (await db.query(`SELECT workspace_id FROM invites WHERE token_hash=$1`, [tokenHash])).rows[0]
    if (!initial) throw new HttpError(404, 'Приглашение недоступно')
    await workspaceLock(db, initial.workspace_id)
    const invite = (await db.query(`SELECT workspace_id,role,email FROM invites WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now() FOR UPDATE`, [tokenHash])).rows[0]
    if (!invite) throw new HttpError(404, 'Ссылка истекла или уже использована')
    if (invite.email !== user.email) throw new HttpError(403, 'Войдите с адресом, на который выдано приглашение')
    await db.query(`INSERT INTO members(workspace_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, [invite.workspace_id, user.id, invite.role])
    await db.query(`UPDATE invites SET used_at=now() WHERE token_hash=$1`, [tokenHash])
    return { workspaceId: invite.workspace_id }
  })
}

export async function changeMember(workspaceId: string, actor: string, target: string, body?: unknown) {
  const input = body === undefined ? undefined : z.object({ role: inviteRole }).parse(body)
  return withTransaction(async db => {
    await workspaceLock(db, workspaceId)
    const role = await member(db, workspaceId, actor, true)
    assertManage(role)
    const targetRole = await member(db, workspaceId, target)
    if (targetRole === 'owner' || (role !== 'owner' && (targetRole === 'admin' || input?.role === 'admin'))) {
      throw new HttpError(403, 'У вас нет прав на изменение роли этого участника')
    }
    if (input) {
      await db.query('UPDATE members SET role=$3 WHERE workspace_id=$1 AND user_id=$2', [workspaceId, target, input.role])
    } else {
      await db.query('UPDATE ideas SET assignee_id=NULL WHERE workspace_id=$1 AND assignee_id=$2', [workspaceId, target])
      await db.query(`DELETE FROM invites WHERE workspace_id=$1 AND email=(SELECT email FROM users WHERE id=$2) AND used_at IS NULL`, [workspaceId, target])
      await db.query('DELETE FROM members WHERE workspace_id=$1 AND user_id=$2', [workspaceId, target])
    }
    await notifyPermissions(db, workspaceId)
    return { ok: true }
  })
}

export async function searchWorkspace(workspaceId: string, userId: string, value: string) {
  const search = z.string().trim().max(200).parse(value)
  if (!search) return { documents: [], projects: [], ideas: [] }
  const pattern = `%${search.replace(/[\\%_]/g, '\\$&')}%`
  return withTransaction(async db => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    await member(db, workspaceId, userId)
    const documents = await db.query(`SELECT d.id,d.project_id,d.folder_id,d.parent_id,d.title,d.kind,d.position,d.archived_at,d.trashed_at,d.updated_at,d.is_note,d.stage,
      COALESCE(dp.favorite,false) AS favorite,dp.last_opened_at FROM documents d JOIN projects p ON p.id=d.project_id
      JOIN document_state ds ON ds.id=d.id LEFT JOIN document_preferences dp ON dp.document_id=d.id AND dp.user_id=$4
      WHERE p.workspace_id=$1 AND ds.effective_trash IS NULL AND ds.effective_archive IS NULL
      AND (lower(d.title) LIKE lower($2) OR d.search_vector @@ websearch_to_tsquery('simple',$3) OR d.search_vector @@ websearch_to_tsquery('russian',$3))
      ORDER BY (lower(d.title) LIKE lower($2)) DESC,d.updated_at DESC LIMIT 50`, [workspaceId, pattern, search, userId])
    const projects = await db.query(`SELECT ${projectFields} FROM projects WHERE workspace_id=$1 AND trashed_at IS NULL AND archived_at IS NULL
      AND (name ILIKE $2 OR description ILIKE $2) ORDER BY position,id LIMIT 30`, [workspaceId, pattern])
    const ideas = await db.query(`SELECT ${ideaFields} FROM ideas WHERE workspace_id=$1 AND document_id IS NULL AND (title ILIKE $2 OR description ILIKE $2
      OR EXISTS(SELECT 1 FROM unnest(tags) AS tag WHERE tag ILIKE $2)) ORDER BY updated_at DESC LIMIT 30`, [workspaceId, pattern])
    return { documents: documents.rows.map(camel), projects: projects.rows.map(camel), ideas: ideas.rows.map(camel) }
  })
}

export async function writableWorkspace(workspaceId: string, userId: string) {
  const role: Role = await member(pool(), workspaceId, userId)
  assertWrite(role)
}
