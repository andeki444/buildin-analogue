import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pool, withTransaction } from './db'

async function migrate() {
  const directory = resolve('migrations')
  const migrations = (await readdir(directory)).filter(name => /^\d+_.+\.sql$/.test(name)).sort()
  await withTransaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(180122, 1)')
    await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, digest text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
    )`)
    for (const name of migrations) {
      const sql = (await readFile(resolve(directory, name), 'utf8')).replace(/\r\n/g, '\n')
      const digest = createHash('sha256').update(sql).digest('hex')
      const previous = (await db.query('SELECT digest FROM schema_migrations WHERE name=$1', [name])).rows[0]
      if (previous) {
        if (previous.digest !== digest) throw new Error(`Applied migration changed: ${name}`)
        continue
      }
      await db.query(sql)
      await db.query('INSERT INTO schema_migrations (name,digest) VALUES ($1,$2)', [name, digest])
      console.log(`Applied ${name}`)
    }
  })
  console.log('PostgreSQL migrations are current')
}

migrate().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => pool().end().catch(() => undefined))
