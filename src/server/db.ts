import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg'

export type Database = Pick<PoolClient, 'query'>

const shared = globalThis as typeof globalThis & { dublPool?: Pool }

export function pool(): Pool {
  if (!shared.dublPool) {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
    shared.dublPool = new Pool({ connectionString: process.env.DATABASE_URL, max: 12, connectionTimeoutMillis: 5000 })
    shared.dublPool.on('error', error => console.error('Idle PostgreSQL connection failed:', error.message))
  }
  return shared.dublPool
}

export function query<T extends QueryResultRow = QueryResultRow>(sql: string, values?: unknown[]): Promise<QueryResult<T>> {
  return pool().query<T>(sql, values)
}

export async function withTransaction<T>(run: (db: PoolClient) => Promise<T>): Promise<T> {
  const db = await pool().connect()
  try {
    await db.query('BEGIN')
    const result = await run(db)
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    db.release()
  }
}

export function camel<T extends Record<string, unknown>>(row: T) {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key.replace(/_([a-z])/g, (_, char: string) => char.toUpperCase()), value]))
}
