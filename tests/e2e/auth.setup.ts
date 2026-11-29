import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createClient } from '@libsql/client'
import { test as setup, expect } from '@playwright/test'
import 'dotenv/config'

const AUTH_FILE = 'playwright/.auth/admin.json'

setup('Skapa och spara autentiserad admin-session', async ({ page, context, baseURL }) => {
  const dbClient = createClient({
    url: process.env.TURSO_DATABASE_URL || 'file:local.db',
    ...(process.env.TURSO_AUTH_TOKEN ? { authToken: process.env.TURSO_AUTH_TOKEN } : {}),
  })

  // Städa gamla e2e-sessioner för att hålla databasen ren
  await dbClient.execute({
    sql: "DELETE FROM admin_sessions WHERE id LIKE 'sess-pw-%'",
    args: [],
  })

  const adminsRes = await dbClient.execute({
    sql: 'SELECT id FROM admins LIMIT 1',
    args: [],
  })
  const adminId = String(adminsRes.rows[0]?.id || 'admin-janis')

  const token = crypto.randomBytes(32).toString('hex')
  const sessionId = `sess-pw-${Date.now()}`
  const now = Date.now()
  const expiresAt = now + 7 * 24 * 60 * 60 * 1000

  await dbClient.execute({
    sql: 'INSERT INTO admin_sessions (id, token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
    args: [sessionId, token, adminId, expiresAt, now],
  })

  const parsedBase = new URL(baseURL || 'http://127.0.0.1:3000')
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

  fs.mkdirSync(path.dirname(AUTH_FILE), { recursive: true })
  await context.storageState({ path: AUTH_FILE })
})
