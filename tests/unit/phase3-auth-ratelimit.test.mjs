import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createClient } from '@libsql/client'
import { migrateDatabase } from '../../scripts/migrate-database.mjs'
import {
  hashRateLimitKey,
  checkDistributedRateLimit,
  checkLocalRateLimit,
} from '../../server/utils/rateLimit.ts'

function createSharedFileDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd7g-phase3-'))
  const dbPath = path.join(dir, 'test.db')
  const url = pathToFileURL(dbPath).href
  const clientA = createClient({ url })
  const clientB = createClient({ url })
  return {
    clientA,
    clientB,
    cleanup() {
      clientA.close()
      clientB.close()
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      } catch {
        // Windows SQLite handle release delay
      }
    },
  }
}

test('AUTH-02: hashRateLimitKey never exposes raw IP and isolates scopes', () => {
  const ip = '203.0.113.42'
  const loginKey = hashRateLimitKey('login', ip)
  const contactKey = hashRateLimitKey('contact', ip)

  assert.ok(!loginKey.includes(ip), 'Raw IP must not appear in storage key')
  assert.ok(loginKey.startsWith('login:'))
  assert.ok(contactKey.startsWith('contact:'))
  assert.notEqual(loginKey, contactKey)
})

test('AUTH-02: distributed rate limiting enforces thresholds consistently across two instances and expires cleanly', async () => {
  const env = createSharedFileDb()
  try {
    await migrateDatabase(env.clientA, { silent: true })

    const key = hashRateLimitKey('login', '198.51.100.7')
    const otherScopeKey = hashRateLimitKey('contact', '198.51.100.7')
    const t0 = 1_700_000_000_000
    const windowMs = 60_000
    const maxRequests = 3

    // Instance A handles request 1, Instance B handles request 2, Instance A handles request 3
    const r1 = await checkDistributedRateLimit(env.clientA, key, 'login', t0, windowMs, maxRequests)
    const r2 = await checkDistributedRateLimit(env.clientB, key, 'login', t0 + 1000, windowMs, maxRequests)
    const r3 = await checkDistributedRateLimit(env.clientA, key, 'login', t0 + 2000, windowMs, maxRequests)
    assert.equal(r1.allowed, true)
    assert.equal(r2.allowed, true)
    assert.equal(r3.allowed, true)
    assert.equal(r3.count, 3)

    // Instance B rejects request 4 within the same window
    const r4 = await checkDistributedRateLimit(env.clientB, key, 'login', t0 + 3000, windowMs, maxRequests)
    assert.equal(r4.allowed, false)
    assert.equal(r4.count, 4)
    assert.ok(r4.retryAfterMs > 0)

    // Independent scope for the same IP is NOT blocked
    const rOther = await checkDistributedRateLimit(env.clientB, otherScopeKey, 'contact', t0 + 3000, windowMs, maxRequests)
    assert.equal(rOther.allowed, true)
    assert.equal(rOther.count, 1)

    // After window expiration, counter resets cleanly to 1
    const rExpired = await checkDistributedRateLimit(env.clientA, key, 'login', t0 + windowMs + 1, windowMs, maxRequests)
    assert.equal(rExpired.allowed, true)
    assert.equal(rExpired.count, 1)
  } finally {
    env.cleanup()
  }
})

test('AUTH-02: local fallback enforces thresholds and window expiration', () => {
  const key = hashRateLimitKey('fallback-test', '192.0.2.99')
  const t0 = 1_800_000_000_000
  const windowMs = 10_000

  assert.equal(checkLocalRateLimit(key, t0, windowMs, 2).allowed, true)
  assert.equal(checkLocalRateLimit(key, t0 + 100, windowMs, 2).allowed, true)
  assert.equal(checkLocalRateLimit(key, t0 + 200, windowMs, 2).allowed, false)
  assert.equal(checkLocalRateLimit(key, t0 + windowMs + 1, windowMs, 2).allowed, true)
})

test('AUTH-01: all server/api/admin handlers require admin auth and contain zero role-based restrictions', () => {
  const adminDir = path.resolve('server/api/admin')
  const files = []
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.ts')) files.push(full)
    }
  }
  walk(adminDir)

  assert.ok(files.length >= 20, `Expected >=20 admin API endpoints, found ${files.length}`)
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8')
    assert.ok(
      /requireAdminAuth|getAdminFromSession|getAdminSession/.test(content),
      `Admin endpoint missing auth check: ${path.relative(process.cwd(), file)}`,
    )
    assert.ok(
      !/admin\.role\s*===|currentAdmin\.role\s*===|role\s*!==\s*['"]super/i.test(content),
      `Unexpected role-based restriction found in ${path.relative(process.cwd(), file)}`,
    )
  }
})
