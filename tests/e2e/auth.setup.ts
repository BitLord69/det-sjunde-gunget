import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createClient } from '@libsql/client'
import { test as setup, expect } from '@playwright/test'
import { verifyIsolatedFixtureBeforeMutation } from './lib/disposableFixtureGuard.mjs'

setup('Skapa och spara autentiserad admin-session', async ({ page, context, baseURL }) => {
  // 1. Fail-closed isolation verification BEFORE any DB connection, DELETE, or INSERT.
  //    Uses strictly read-only GET /api/band (SELECT-only) to prove server-to-DB identity.
  const verifiedFixture = await verifyIsolatedFixtureBeforeMutation({
    baseURL,
    fetchReadOnlyBand: async () => {
      const res = await page.request.get('/api/band')
      expect(res.status()).toBe(200)
      return (await res.json()) as Array<{ id?: string }>
    },
  })

  const dbClient = createClient({
    url: verifiedFixture.dbUrl,
  })

  const token = crypto.randomBytes(32).toString('hex')
  const sessionId = `sess-pw-${verifiedFixture.runId}`
  const now = Date.now()
  const expiresAt = now + 7 * 24 * 60 * 60 * 1000

  try {
    const adminsRes = await dbClient.execute({
      sql: 'SELECT id FROM admins LIMIT 1',
      args: [],
    })
    const adminId = String(adminsRes.rows[0]?.id || '')
    if (!adminId) {
      throw new Error('[E2E Auth Setup] Disposable fixture database contains no admin account.')
    }

    await dbClient.execute({
      sql: 'DELETE FROM admin_sessions WHERE id = ?',
      args: [sessionId],
    })
    await dbClient.execute({
      sql: 'INSERT INTO admin_sessions (id, token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
      args: [sessionId, token, adminId, expiresAt, now],
    })
  } finally {
    dbClient.close()
  }

  const parsedBase = new URL(verifiedFixture.serverOrigin)
  await context.addCookies([
    {
      name: 'gunget_session',
      value: token,
      domain: parsedBase.hostname,
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ])

  // Verifiera att sessionen faktiskt fungerar innan vi sparar storageState
  await page.goto('/admin/songs', { waitUntil: 'networkidle' })
  await expect(page).not.toHaveURL(/\/admin\/login/)
  await expect(page.locator('header')).toBeVisible()

  fs.mkdirSync(path.dirname(verifiedFixture.authStateFile), { recursive: true })
  await context.storageState({ path: verifiedFixture.authStateFile })
})
