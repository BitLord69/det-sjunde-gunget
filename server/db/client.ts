import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import * as schema from './schema'

function resolveDatabaseUrl(): string {
  const configured = process.env.TURSO_DATABASE_URL?.trim()
  if (configured) {
    return configured
  }

  const isProductionRuntime =
    process.env.VERCEL === '1' ||
    (process.env.NODE_ENV === 'production' && process.env.ALLOW_LOCAL_DB_IN_PROD !== '1')

  if (isProductionRuntime) {
    throw new Error(
      '[DB] TURSO_DATABASE_URL is not configured in production. Refusing to fall back to local SQLite.',
    )
  }

  return 'file:local.db'
}

const url = resolveDatabaseUrl()
const authToken = process.env.TURSO_AUTH_TOKEN?.trim()

export const tursoClient = createClient({
  url,
  ...(authToken ? { authToken } : {}),
})

export const db = drizzle(tursoClient, { schema })
