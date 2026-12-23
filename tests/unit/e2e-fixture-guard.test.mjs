import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  FIXTURE_OWNER,
  buildOwnedRunIds,
  verifyIsolatedFixtureBeforeMutation,
} from '../e2e/lib/disposableFixtureGuard.mjs'

function createValidFixtureHarness() {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gunget-guard-unit-'))
  const runId = 'run_20261223_abc123'
  const dbPath = path.join(workspaceDir, 'disposable.db')
  const mediaRoot = path.join(workspaceDir, 'media')
  const authStateFile = path.join(workspaceDir, 'admin-auth.json')
  fs.mkdirSync(mediaRoot, { recursive: true })
  fs.writeFileSync(dbPath, '')

  const manifestPath = path.join(workspaceDir, 'fixture-manifest.json')
  const readOnlyCanaryMemberId = `e2e-canary-${runId}`
  const isolationEnv = {
    E2E_LOCAL_STORAGE: '1',
    E2E_SKIP_EMAIL: '1',
    E2E_SKIP_DISCORD: '1',
    E2E_SKIP_SOCIAL: '1',
    E2E_MOCK_AI: '1',
  }

  const manifest = {
    owner: FIXTURE_OWNER,
    runId,
    workspaceDir,
    dbPath,
    mediaRoot,
    authStateFile,
    serverOrigin: 'http://127.0.0.1:3199',
    serverPid: process.pid,
    isolationEnv,
    readOnlyCanaryMemberId,
  }
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))

  const env = {
    E2E_FIXTURE_MANIFEST: manifestPath,
    TURSO_DATABASE_URL: `file:${dbPath.replace(/\\/g, '/')}`,
    E2E_MEDIA_ROOT: mediaRoot,
    E2E_AUTH_STATE_FILE: authStateFile,
    ...isolationEnv,
  }

  return {
    workspaceDir,
    manifestPath,
    manifest,
    env,
    baseURL: 'http://127.0.0.1:3199',
    fetchReadOnlyBand: async () => [{ id: readOnlyCanaryMemberId, name: 'Canary' }],
    cleanup: () => fs.rmSync(workspaceDir, { recursive: true, force: true }),
  }
}

test('disposableFixtureGuard fails closed on unowned, arbitrary, local.db, unisolated, or mismatched server targets', async () => {
  const harness = createValidFixtureHarness()
  try {
    // 1. Valid owned fixture passes and allocates unique per-run IDs
    const verified = await verifyIsolatedFixtureBeforeMutation({
      env: harness.env,
      baseURL: harness.baseURL,
      fetchReadOnlyBand: harness.fetchReadOnlyBand,
    })
    assert.equal(verified.verified, true)
    assert.equal(verified.runId, harness.manifest.runId)
    const ids = buildOwnedRunIds(verified)
    assert.ok(ids.milestonesFailedId.includes(harness.manifest.runId))
    assert.ok(ids.discordUncertainId.includes(harness.manifest.runId))

    // 2. Missing manifest (arbitrary temp DB) -> rejects
    await assert.rejects(
      () =>
        verifyIsolatedFixtureBeforeMutation({
          env: { ...harness.env, E2E_FIXTURE_MANIFEST: '' },
          baseURL: harness.baseURL,
          fetchReadOnlyBand: harness.fetchReadOnlyBand,
        }),
      /Missing E2E_FIXTURE_MANIFEST/,
    )

    // 3. local.db target -> rejects even if listed in manifest
    const localDbPath = path.join(harness.workspaceDir, 'local.db')
    fs.writeFileSync(localDbPath, '')
    const localDbManifestPath = path.join(harness.workspaceDir, 'localdb-manifest.json')
    fs.writeFileSync(
      localDbManifestPath,
      JSON.stringify({ ...harness.manifest, dbPath: localDbPath }),
    )
    await assert.rejects(
      () =>
        verifyIsolatedFixtureBeforeMutation({
          env: {
            ...harness.env,
            E2E_FIXTURE_MANIFEST: localDbManifestPath,
            TURSO_DATABASE_URL: `file:${localDbPath.replace(/\\/g, '/')}`,
          },
          baseURL: harness.baseURL,
          fetchReadOnlyBand: harness.fetchReadOnlyBand,
        }),
      /Refusing to seed or mutate local\.db/,
    )

    // 4. Media root outside owned workspace -> rejects
    const outsideMedia = path.join(os.tmpdir(), 'outside-media-root')
    const badMediaManifestPath = path.join(harness.workspaceDir, 'bad-media-manifest.json')
    fs.writeFileSync(
      badMediaManifestPath,
      JSON.stringify({ ...harness.manifest, mediaRoot: outsideMedia }),
    )
    await assert.rejects(
      () =>
        verifyIsolatedFixtureBeforeMutation({
          env: {
            ...harness.env,
            E2E_FIXTURE_MANIFEST: badMediaManifestPath,
            E2E_MEDIA_ROOT: outsideMedia,
          },
          baseURL: harness.baseURL,
          fetchReadOnlyBand: harness.fetchReadOnlyBand,
        }),
      /E2E_MEDIA_ROOT must live inside the owned disposable workspace/,
    )

    // 5. Missing outbound isolation flag -> rejects
    await assert.rejects(
      () =>
        verifyIsolatedFixtureBeforeMutation({
          env: { ...harness.env, E2E_SKIP_DISCORD: '0' },
          baseURL: harness.baseURL,
          fetchReadOnlyBand: harness.fetchReadOnlyBand,
        }),
      /E2E_SKIP_DISCORD=1/,
    )

    // 6. Non-loopback or mismatched server origin -> rejects
    await assert.rejects(
      () =>
        verifyIsolatedFixtureBeforeMutation({
          env: harness.env,
          baseURL: 'https://www.sjundegunget.se',
          fetchReadOnlyBand: harness.fetchReadOnlyBand,
        }),
      /non-loopback server/,
    )
    await assert.rejects(
      () =>
        verifyIsolatedFixtureBeforeMutation({
          env: harness.env,
          baseURL: 'http://127.0.0.1:3000',
          fetchReadOnlyBand: harness.fetchReadOnlyBand,
        }),
      /does not match isolated fixture server/,
    )

    // 7. Dead server PID -> rejects
    await assert.rejects(
      () =>
        verifyIsolatedFixtureBeforeMutation({
          env: harness.env,
          baseURL: harness.baseURL,
          fetchReadOnlyBand: harness.fetchReadOnlyBand,
          isPidAlive: () => false,
        }),
      /is not alive/,
    )

    // 8. Server read-only /api/band probe missing unique canary (wrong DB behind server) -> rejects
    await assert.rejects(
      () =>
        verifyIsolatedFixtureBeforeMutation({
          env: harness.env,
          baseURL: harness.baseURL,
          fetchReadOnlyBand: async () => [{ id: 'other-member-id', name: 'Other' }],
        }),
      /did not match the disposable fixture canary/,
    )

    // 9. Non-existent dbPath or mediaRoot directory -> rejects
    const missingDbManifestPath = path.join(harness.workspaceDir, 'missing-db-manifest.json')
    const missingDbPath = path.join(harness.workspaceDir, 'does-not-exist.db')
    fs.writeFileSync(
      missingDbManifestPath,
      JSON.stringify({ ...harness.manifest, dbPath: missingDbPath }),
    )
    await assert.rejects(
      () =>
        verifyIsolatedFixtureBeforeMutation({
          env: {
            ...harness.env,
            E2E_FIXTURE_MANIFEST: missingDbManifestPath,
            TURSO_DATABASE_URL: `file:${missingDbPath.replace(/\\/g, '/')}`,
          },
          baseURL: harness.baseURL,
          fetchReadOnlyBand: harness.fetchReadOnlyBand,
        }),
      /Fixture database file does not exist/,
    )

    const missingMediaManifestPath = path.join(harness.workspaceDir, 'missing-media-manifest.json')
    const missingMediaDir = path.join(harness.workspaceDir, 'missing-media')
    fs.writeFileSync(
      missingMediaManifestPath,
      JSON.stringify({ ...harness.manifest, mediaRoot: missingMediaDir }),
    )
    await assert.rejects(
      () =>
        verifyIsolatedFixtureBeforeMutation({
          env: {
            ...harness.env,
            E2E_FIXTURE_MANIFEST: missingMediaManifestPath,
            E2E_MEDIA_ROOT: missingMediaDir,
          },
          baseURL: harness.baseURL,
          fetchReadOnlyBand: harness.fetchReadOnlyBand,
        }),
      /Dedicated E2E_MEDIA_ROOT directory does not exist/,
    )

    // 10. buildOwnedRunIds refuses unverified fixture
    assert.throws(() => buildOwnedRunIds(null), /without a verified disposable fixture/)

    // 11. auth.setup.ts enforces verifyIsolatedFixtureBeforeMutation before any DB write,
    //     never defaults to local.db, and never performs wildcard session DELETE
    const authSetupSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'tests/e2e/auth.setup.ts'),
      'utf8',
    )
    assert.ok(
      authSetupSrc.includes('verifyIsolatedFixtureBeforeMutation'),
      'auth.setup.ts must verify disposable fixture isolation before writes',
    )
    assert.ok(
      authSetupSrc.indexOf('verifyIsolatedFixtureBeforeMutation') <
        authSetupSrc.indexOf('createClient('),
      'auth.setup.ts must verify isolation BEFORE opening a database client',
    )
    assert.ok(!authSetupSrc.includes('local.db'), 'auth.setup.ts must never default to local.db')
    assert.ok(
      !authSetupSrc.includes("LIKE 'sess-pw-%'"),
      'auth.setup.ts must not perform wildcard session deletion',
    )
    assert.ok(
      !authSetupSrc.includes('playwright/.auth/admin.json'),
      'auth.setup.ts must store auth state inside the per-run disposable workspace, never shared playwright/.auth/admin.json',
    )

    // 12. Per-run auth state outside owned disposable workspace (e.g. shared playwright/.auth/admin.json) -> rejects
    const sharedAuthPath = path.resolve(process.cwd(), 'playwright/.auth/admin.json')
    const badAuthManifestPath = path.join(harness.workspaceDir, 'bad-auth-manifest.json')
    fs.writeFileSync(
      badAuthManifestPath,
      JSON.stringify({ ...harness.manifest, authStateFile: sharedAuthPath }),
    )
    await assert.rejects(
      () =>
        verifyIsolatedFixtureBeforeMutation({
          env: {
            ...harness.env,
            E2E_FIXTURE_MANIFEST: badAuthManifestPath,
            E2E_AUTH_STATE_FILE: sharedAuthPath,
          },
          baseURL: harness.baseURL,
          fetchReadOnlyBand: harness.fetchReadOnlyBand,
        }),
      /E2E_AUTH_STATE_FILE must live inside the owned disposable workspace/,
    )
    await assert.rejects(
      () =>
        verifyIsolatedFixtureBeforeMutation({
          env: { ...harness.env, E2E_AUTH_STATE_FILE: '' },
          baseURL: harness.baseURL,
          fetchReadOnlyBand: harness.fetchReadOnlyBand,
        }),
      /E2E_AUTH_STATE_FILE inside disposable workspace is required/,
    )

    // 13. Runner never touches shared playwright/.auth/admin.json and package.json wires test:ui:admin to it
    const runnerSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'scripts/run-isolated-admin-e2e.mjs'),
      'utf8',
    )
    assert.ok(
      !runnerSrc.includes('playwright/.auth/admin.json'),
      'run-isolated-admin-e2e.mjs must never overwrite or delete shared playwright/.auth/admin.json',
    )
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'))
    assert.equal(pkg.scripts['test:ui:admin'], 'node scripts/run-isolated-admin-e2e.mjs')
  } finally {
    harness.cleanup()
  }
})
