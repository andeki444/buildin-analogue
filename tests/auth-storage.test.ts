import { hash, verify } from '@node-rs/argon2'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { expect, test } from 'vitest'

const database = process.env.TEST_DATABASE_URL
const origin = process.env.TEST_APP_ORIGIN || 'http://localhost:3000'

test.skipIf(!database)('an existing short password is still accepted and its hash is upgraded after login', async () => {
  const pool = new Pool({ connectionString: database })
  const email = `${randomUUID()}@legacy.test`
  const password = 'Старый-2026'
  try {
    const legacy = await hash(password, { memoryCost: 19456, timeCost: 3, parallelism: 1 })
    await pool.query('INSERT INTO users(name,email,password_hash) VALUES($1,$2,$3)', ['Автор', email, legacy])
    const login = await fetch(`${origin}/api/auth/login`, {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
    })
    expect(login.status).toBe(200)
    expect(login.headers.get('set-cookie')).toContain('HttpOnly')
    const actual = (await pool.query('SELECT password_hash FROM users WHERE email=$1', [email])).rows[0].password_hash as string
    expect(actual).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/)
    expect(await verify(actual, password)).toBe(true)
  } finally {
    await pool.query('DELETE FROM users WHERE email=$1', [email])
    await pool.end()
  }
})
