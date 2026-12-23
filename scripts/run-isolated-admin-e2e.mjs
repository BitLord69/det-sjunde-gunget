/**
 * Reproducible isolated runner for Playwright admin E2E specs.
 *
 * Establishes a freshly migrated disposable SQLite database, dedicated E2E_MEDIA_ROOT,
 * sanitized server environment with all outbound isolation flags enabled, a per-run
 * read-only /api/band canary, and an owned fixture manifest BEFORE launching Playwright.
 *
 * Usage:
 *   pnpm test:ui:admin                                        (full admin suite)
 *   pnpm test:ui:admin tests/e2e/admin/scheduled-jobs.spec.ts (targeted spec)
 *   node scripts/run-isolated-admin-e2e.mjs [playwright-args...]
 */

import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createClient } from '@libsql/client'
import { FIXTURE_OWNER } from '../tests/e2e/lib/disposableFixtureGuard.mjs'

function allocateLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 3199
      server.close(() => resolve(port))
    })
  })
}

function buildSanitizedBaseEnv() {
  const safeKeys = /^(path|home|userprofile|appdata|localappdata|temp|tmp|systemroot|windir|comspec|pathext|ci|programfiles|programfiles\(x86\)|programdata|systemdrive|os|number_of_processors|processor_architecture)$/i
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => safeKeys.test(key)),
  )
}

function killProcessTree(child) {
  if (!child || child.exitCode !== null || !child.pid) return
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    } else {
      process.kill(child.pid, 'SIGTERM')
    }
  } catch {
    try {
      child.kill('SIGKILL')
    } catch {
      // Ignore already-exited child
    }
  }
}

async function waitForReadOnlyCanary(serverOrigin, canaryId, child, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Isolated Nuxt dev server exited early with code ${child.exitCode}`)
    }
    try {
      const res = await fetch(`${serverOrigin}/api/band`, { signal: AbortSignal.timeout(2000) })
      if (res.ok) {
        const body = await res.json()
        if (Array.isArray(body) && body.some((m) => m && m.id === canaryId)) {
          return
        }
        throw new Error('Read-only /api/band response did not contain the expected disposable canary ID.')
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('canary ID')) {
        throw err
      }
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
  throw new Error(`Timed out waiting for isolated server at ${serverOrigin}/api/band`)
}

async function main() {
  const forwardedArgs = process.argv.slice(2).filter((arg) => arg !== '--')

  const runId = `e2e_${randomUUID().replace(/-/g, '').slice(0, 16)}`
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), `gunget-admin-${runId}-`))
  const mediaRoot = path.join(workspaceDir, 'media')
  fs.mkdirSync(mediaRoot, { recursive: true })

  const emptyEnvPath = path.join(workspaceDir, 'empty.env')
  fs.writeFileSync(emptyEnvPath, '', 'utf8')

  const dbPath = path.join(workspaceDir, 'disposable.db')
  const dbUrl = `file:${dbPath.replace(/\\/g, '/')}`
  const authStateFile = path.join(workspaceDir, 'admin-auth.json')
  const manifestPath = path.join(workspaceDir, 'fixture-manifest.json')
  const canaryId = `e2e-canary-${runId}`
  const adminId = `admin-${runId}`

  const isolationEnv = {
    E2E_LOCAL_STORAGE: '1',
    E2E_SKIP_EMAIL: '1',
    E2E_SKIP_DISCORD: '1',
    E2E_SKIP_SOCIAL: '1',
    E2E_MOCK_AI: '1',
  }

  const port = await allocateLoopbackPort()
  const serverOrigin = `http://127.0.0.1:${port}`

  const isolatedEnv = {
    ...buildSanitizedBaseEnv(),
    ...isolationEnv,
    TURSO_DATABASE_URL: dbUrl,
    TURSO_AUTH_TOKEN: '',
    DOTENV_CONFIG_PATH: emptyEnvPath,
    E2E_MEDIA_ROOT: mediaRoot,
    E2E_AUTH_STATE_FILE: authStateFile,
    E2E_MOCK_YOUTUBE_API: 'ok',
    NUXT_TELEMETRY_DISABLED: '1',
    E2E_FIXTURE_MANIFEST: manifestPath,
    TEST_BASE_URL: serverOrigin,
  }

  let serverProcess = null
  let exitCode

  try {
    // 1. Migrate fresh disposable SQLite database (0000..latest + structural check)
    execFileSync(process.execPath, ['scripts/migrate-database.mjs'], {
      env: isolatedEnv,
      stdio: 'inherit',
    })

    // 2. Seed disposable admin account + read-only /api/band canary
    const dbClient = createClient({ url: dbUrl })
    try {
      await dbClient.execute({
        sql: 'INSERT INTO admins (id, name, email, username, role, provider) VALUES (?, ?, ?, ?, ?, ?)',
        args: [adminId, 'Isolated E2E Admin', `${runId}@example.invalid`, runId, 'Bandmedlem', 'credentials'],
      })
      await dbClient.execute({
        sql: 'INSERT INTO band_members (id, name, role, bio_sv) VALUES (?, ?, ?, ?)',
        args: [canaryId, 'Fixture Canary', 'Test', 'Disposable E2E canary'],
      })
    } finally {
      dbClient.close()
    }

    // 3. Start isolated local Nuxt dev server with empty .env
    serverProcess = spawn(
      process.execPath,
      [
        './node_modules/nuxt/bin/nuxt.mjs',
        'dev',
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '--no-fork',
        '--dotenv',
        emptyEnvPath,
      ],
      {
        env: isolatedEnv,
        stdio: 'inherit',
      },
    )

    // 4. Write owned fixture manifest
    const manifest = {
      owner: FIXTURE_OWNER,
      runId,
      workspaceDir,
      dbPath,
      mediaRoot,
      authStateFile,
      serverOrigin,
      serverPid: serverProcess.pid,
      isolationEnv,
      readOnlyCanaryMemberId: canaryId,
    }
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')

    // 5. Verify read-only /api/band returns our exact canary before invoking Playwright
    await waitForReadOnlyCanary(serverOrigin, canaryId, serverProcess)

    // 6. Execute Playwright admin project against the verified isolated server
    //    (empty forwardedArgs runs full admin suite; provided args run targeted specs/options)
    const pwArgs = [
      './node_modules/@playwright/test/cli.js',
      'test',
      ...forwardedArgs,
      '--project=admin',
    ]
    exitCode = await new Promise((resolve) => {
      const pw = spawn(process.execPath, pwArgs, {
        env: isolatedEnv,
        stdio: 'inherit',
      })
      pw.on('exit', (code) => resolve(code ?? 1))
      pw.on('error', () => resolve(1))
    })
  } finally {
    killProcessTree(serverProcess)
    await new Promise((r) => setTimeout(r, 400))
    try {
      fs.rmSync(workspaceDir, { recursive: true, force: true, maxRetries: 5 })
    } catch {
      // Ignore Windows handle release lag
    }
  }

  process.exit(exitCode)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
