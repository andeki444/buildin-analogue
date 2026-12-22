import { createHash, randomBytes } from 'node:crypto'
import { hash, verify, type Options } from '@node-rs/argon2'
import { z } from 'zod'
import { PASSWORD_INPUT_MAX, PASSWORD_MAX, passwordLength } from '../password-limits'
import { camel, query, withTransaction, type Database } from './db'
import { newPasswordError } from './password-policy'

export class HttpError extends Error {
  constructor(public status: number, message: string, public retryAfter?: number) { super(message) }
}

export const uuid = z.uuid()
export const name = z.string().trim().min(1).max(140)
export const description = z.string().trim().max(12000)
export const email = z.email().trim().toLowerCase().max(254)
export const roleSchema = z.enum(['owner', 'admin', 'editor', 'viewer'])
export type Role = z.infer<typeof roleSchema>
export type User = { id: string; name: string; email: string; avatar_url: string | null }
export type Session = { user: User; digest: string }
export const canWrite = (role: Role) => role !== 'viewer'
export const canManage = (role: Role) => role === 'owner' || role === 'admin'
export const opaqueToken = () => randomBytes(32).toString('base64url')
export const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
export const appOrigin = () => new URL(process.env.APP_ORIGIN || 'http://localhost:3000').origin
const secureCookie = () => process.env.COOKIE_SECURE === 'true' || new URL(appOrigin()).protocol === 'https:'
const cookieName = () => secureCookie() ? '__Host-dubl_session' : 'dubl_session'
const ttl = 60 * 60 * 24 * 14

export function cookie(value: string, ttlSeconds = ttl) {
  return `${cookieName()}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${ttlSeconds}${secureCookie() ? '; Secure' : ''}`
}

export function tokenDigest(header: string | null | undefined) {
  const key = cookieName() + '='
  const token = header?.split(';').map(part => part.trim()).find(part => part.startsWith(key))?.slice(key.length)
  return token && /^[\w-]{43}$/.test(token) ? digest(token) : null
}

export async function getSession(header: string | null | undefined): Promise<Session | null> {
  const hash = tokenDigest(header)
  if (!hash) return null
  const user = (await query<User>(`SELECT u.id,u.name,u.email,u.avatar_url FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token_hash=$1 AND s.expires_at>now()`, [hash])).rows[0]
  return user ? { user, digest: hash } : null
}

export function requireSession(session: Session | null): Session {
  if (!session) throw new HttpError(401, 'Войдите в аккаунт')
  return session
}

export async function member(db: Database, workspaceId: string, userId: string, lock = false): Promise<Role> {
  const row = (await db.query<{ role: Role }>(`SELECT role FROM members WHERE workspace_id=$1 AND user_id=$2 ${lock ? 'FOR SHARE' : ''}`, [workspaceId, userId])).rows[0]
  if (!row) throw new HttpError(404, 'Материал не найден')
  return row.role
}

export function assertWrite(role: Role) {
  if (!canWrite(role)) throw new HttpError(403, 'Доступ только для чтения')
}

export function assertManage(role: Role) {
  if (!canManage(role)) throw new HttpError(403, 'Нужны права администратора')
}

export async function workspaceLock(db: Database, workspaceId: string, shared = false) {
  await db.query(`SELECT pg_advisory_xact_lock${shared ? '_shared' : ''}(hashtextextended($1,933))`, [workspaceId])
}

export async function throttle(key: string, max: number, seconds: number) {
  const row = (await query<{ hits: number; retry_after: number }>(`INSERT INTO rate_limits(key,hits,expires_at) VALUES($1,1,now()+$2*interval '1 second')
    ON CONFLICT (key) DO UPDATE SET hits=CASE WHEN rate_limits.expires_at<=now() THEN 1 ELSE LEAST(rate_limits.hits+1,1000000) END,
    expires_at=CASE WHEN rate_limits.expires_at<=now() THEN EXCLUDED.expires_at ELSE rate_limits.expires_at END
    RETURNING hits, GREATEST(1,ceil(extract(epoch FROM expires_at-now())))::int AS retry_after`, [digest(key), seconds])).rows[0]
  if (row.hits > max) throw new HttpError(429, 'Слишком много попыток. Попробуйте позже', row.retry_after)
}

const passwordInput = z.string().min(1).max(PASSWORD_INPUT_MAX).refine(value => passwordLength(value) <= PASSWORD_MAX)
const loginInput = z.object({ email, password: passwordInput })
const registerInput = loginInput.extend({ name })
const changePasswordInput = z.object({ currentPassword: passwordInput, newPassword: z.string().max(PASSWORD_INPUT_MAX) })
const profileInput = z.object({ name: name.optional(), avatarUrl: z.union([z.url({ protocol: /^https$/ }).max(2048), z.literal(''), z.null()]).optional() })
const argon = { memoryCost: 65536, timeCost: 3, parallelism: 1 } satisfies Options
const dummyHash = '$argon2id$v=19$m=65536,t=3,p=1$YDgLy8uqh1d7AmHNRsmqIg$to3iKH+re811UKk3djf8WLiXbtSK20bt7UdJq4H8qPs'
let passwordJobs = 0

async function passwordWork<T>(run: () => Promise<T>) {
  if (passwordJobs >= 4) throw new HttpError(429, 'Сервис занят. Повторите попытку через несколько секунд', 3)
  passwordJobs += 1
  try { return await run() } finally { passwordJobs -= 1 }
}

const hashPassword = (password: string) => passwordWork(() => hash(password, argon))
const verifyPassword = (storedHash: string, password: string) => passwordWork(() => verify(storedHash, password).catch(() => false))

function assertNewPassword(password: string, account: { email: string; name: string }) {
  const error = newPasswordError(password, account)
  if (error) throw new HttpError(400, error)
}

type Credentials = User & { password_hash: string }

async function issueSession(db: Database, userId: string) {
  const token = opaqueToken()
  await db.query(`INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+$3*interval '1 second')`, [digest(token), userId, ttl])
  return token
}

async function passwordHashForUpdate(db: Database, userId: string) {
  const row = (await db.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id=$1 FOR UPDATE', [userId])).rows[0]
  return row?.password_hash
}

export async function authenticate(action: 'register' | 'login', body: unknown, ip: string) {
  const ipLimit = process.env.NODE_ENV === 'development' ? 250 : action === 'register' ? 12 : 45
  await throttle(`ip:${action}:${ip}`, ipLimit, 900)
  const { email, password } = loginInput.parse(body)
  await throttle(`${action}:${email}`, action === 'register' ? 5 : 12, 900)
  if (action === 'register') {
    const input = registerInput.parse(body)
    assertNewPassword(password, input)
    const passwordHash = await hashPassword(password)
    return withTransaction(async db => {
      const user = (await db.query<User>(`INSERT INTO users(name,email,password_hash) VALUES($1,$2,$3)
        ON CONFLICT (email) DO NOTHING RETURNING id,name,email,avatar_url`, [input.name, email, passwordHash])).rows[0]
      if (!user) throw new HttpError(409, 'Аккаунт с таким адресом уже зарегистрирован')
      return { user: camel(user), token: await issueSession(db, user.id) }
    })
  }

  // Repeat verification if another login upgraded the legacy hash in the meantime.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const row = (await query<Credentials>('SELECT id,name,email,avatar_url,password_hash FROM users WHERE email=$1', [email])).rows[0]
    if (!await verifyPassword(row?.password_hash ?? dummyHash, password) || !row) break
    const { password_hash: observedHash, ...profile } = row
    const legacy = observedHash.startsWith('$argon2id$v=19$m=19456,t=3,p=1$')
    const upgraded = legacy ? await hashPassword(password) : null
    const result = await withTransaction(async db => {
      if (await passwordHashForUpdate(db, profile.id) !== observedHash) return null
      if (upgraded) await db.query('UPDATE users SET password_hash=$2 WHERE id=$1', [profile.id, upgraded])
      return { user: camel(profile), token: await issueSession(db, profile.id) }
    })
    if (result) return result
  }
  throw new HttpError(401, 'Проверьте адрес и пароль')
}

export async function changePassword(session: Session, body: unknown, ip: string) {
  await throttle(`ip:password:${ip}`, 45, 900)
  await throttle(`password:${session.user.id}`, 8, 900)
  const { currentPassword, newPassword } = changePasswordInput.parse(body)
  const { id } = session.user
  assertNewPassword(newPassword, session.user)
  if (currentPassword === newPassword) throw new HttpError(400, 'Новый пароль должен отличаться от текущего')

  const observed = (await query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id=$1', [id])).rows[0]?.password_hash
  if (!await verifyPassword(observed ?? dummyHash, currentPassword) || !observed) throw new HttpError(403, 'Текущий пароль неверный')
  const updated = await hashPassword(newPassword)

  return withTransaction(async db => {
    if (await passwordHashForUpdate(db, id) !== observed) throw new HttpError(409, 'Пароль уже изменён. Войдите снова')
    const active = await db.query('SELECT 1 FROM sessions WHERE token_hash=$1 AND user_id=$2 AND expires_at>now() FOR UPDATE', [session.digest, id])
    if (!active.rowCount) throw new HttpError(401, 'Войдите в аккаунт')
    await db.query('UPDATE users SET password_hash=$2 WHERE id=$1', [id, updated])
    await db.query(`WITH revoked AS (DELETE FROM sessions WHERE user_id=$1 RETURNING token_hash)
      SELECT pg_notify('dubl_session',token_hash) FROM revoked`, [id])
    return issueSession(db, id)
  })
}

export async function listSessions(session: Session) {
  const result = await query(`SELECT created_at, expires_at, token_hash=$2 AS current
    FROM sessions WHERE user_id=$1 AND expires_at>now() ORDER BY (token_hash=$2) DESC,created_at DESC`,
    [session.user.id, session.digest])
  return result.rows.map(camel)
}

export async function revokeOtherSessions(session: Session) {
  await throttle(`sessions:${session.user.id}`, 10, 900)
  return withTransaction(async db => {
    await db.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [session.user.id])
    const active = await db.query('SELECT 1 FROM sessions WHERE user_id=$1 AND token_hash=$2 AND expires_at>now() FOR UPDATE', [session.user.id, session.digest])
    if (!active.rowCount) throw new HttpError(401, 'Войдите в аккаунт')
    const revoked = await db.query(`WITH revoked AS (
      DELETE FROM sessions WHERE user_id=$1 AND token_hash<>$2 RETURNING token_hash
    ) SELECT pg_notify('dubl_session',token_hash) FROM revoked`, [session.user.id, session.digest])
    return { count: revoked.rowCount }
  })
}

export async function editProfile(userId: string, body: unknown) {
  const input = profileInput.parse(body)
  const row = (await query<User>(`UPDATE users SET name=COALESCE($2,name),avatar_url=CASE WHEN $3 THEN $4 ELSE avatar_url END
    WHERE id=$1 RETURNING id,name,email,avatar_url`, [userId, input.name, input.avatarUrl !== undefined, input.avatarUrl || null])).rows[0]
  return camel(row)
}
