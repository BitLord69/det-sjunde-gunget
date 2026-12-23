import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const FIXTURE_OWNER = 'gunget-e2e-disposable-fixture'

export const REQUIRED_OUTBOUND_ISOLATION_FLAGS = [
  'E2E_LOCAL_STORAGE',
  'E2E_SKIP_EMAIL',
  'E2E_SKIP_DISCORD',
  'E2E_SKIP_SOCIAL',
  'E2E_MOCK_AI',
]

function normalizeFsPath(p) {
  const resolved = path.resolve(p)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isPathInsideDir(targetPath, parentDir) {
  const normTarget = normalizeFsPath(targetPath)
  const normParent = normalizeFsPath(parentDir)
  return normTarget.startsWith(normParent + path.sep)
}

function resolveFileDbUrlToPath(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('file:')) {
    throw new Error('[E2E Isolation] TURSO_DATABASE_URL must be an explicit disposable file: URL.')
  }
  const body = rawUrl.startsWith('file:///') ? fileURLToPath(rawUrl) : rawUrl.slice('file:'.length)
  if (!body || body.trim() === '' || body === ':memory:') {
    throw new Error('[E2E Isolation] Disposable SQLite file path is missing or invalid.')
  }
  return path.resolve(body)
}

function defaultIsPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err?.code === 'EPERM'
  }
}

/**
 * Validates disposable fixture ownership, dedicated media root, effective outbound isolation,
 * loopback server origin, live isolated server PID, and read-only server-to-DB identity
 * BEFORE any seeding, cleanup, or write-capable request.
 *
 * Fails closed on any uncertainty.
 */
export async function verifyIsolatedFixtureBeforeMutation({
  env = process.env,
  baseURL,
  fetchReadOnlyBand,
  isPidAlive = defaultIsPidAlive,
  tmpRoot = os.tmpdir(),
}) {
  // 1. Require owned fixture manifest (rejects arbitrary temp DBs and local.db)
  const manifestPathRaw = env.E2E_FIXTURE_MANIFEST?.trim()
  if (!manifestPathRaw) {
    throw new Error(
      '[E2E Isolation] Missing E2E_FIXTURE_MANIFEST. Refusing to seed or mutate an unowned database.',
    )
  }

  const manifestPath = path.resolve(manifestPathRaw)
  if (!isPathInsideDir(manifestPath, tmpRoot)) {
    throw new Error(
      `[E2E Isolation] Fixture manifest must live inside the OS temp directory: ${manifestPath}`,
    )
  }

  if (!fs.existsSync(manifestPath)) {
    throw new Error(`[E2E Isolation] Fixture manifest not found: ${manifestPath}`)
  }

  let manifest
  try {
    const rawJson = fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, '')
    manifest = JSON.parse(rawJson)
  } catch {
    throw new Error('[E2E Isolation] Fixture manifest is not valid JSON.')
  }

  if (!manifest || typeof manifest !== 'object' || manifest.owner !== FIXTURE_OWNER) {
    throw new Error('[E2E Isolation] Fixture manifest ownership mismatch.')
  }

  const runId = typeof manifest.runId === 'string' ? manifest.runId.trim() : ''
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(runId)) {
    throw new Error('[E2E Isolation] Fixture manifest is missing a valid per-run identifier.')
  }

  const workspaceDir = typeof manifest.workspaceDir === 'string' ? path.resolve(manifest.workspaceDir) : ''
  if (!workspaceDir || !isPathInsideDir(workspaceDir, tmpRoot)) {
    throw new Error('[E2E Isolation] Fixture workspaceDir must live inside the OS temp directory.')
  }
  if (!isPathInsideDir(manifestPath, workspaceDir)) {
    throw new Error('[E2E Isolation] Fixture manifest must live inside its declared workspaceDir.')
  }

  // 2. Verify disposable database ownership & reject local.db
  const dbPath = resolveFileDbUrlToPath(env.TURSO_DATABASE_URL?.trim())
  const manifestDbPath = typeof manifest.dbPath === 'string' ? path.resolve(manifest.dbPath) : ''
  if (!manifestDbPath || normalizeFsPath(dbPath) !== normalizeFsPath(manifestDbPath)) {
    throw new Error('[E2E Isolation] TURSO_DATABASE_URL does not match the owned fixture manifest dbPath.')
  }
  if (path.basename(dbPath).toLowerCase() === 'local.db') {
    throw new Error('[E2E Isolation] Refusing to seed or mutate local.db.')
  }
  if (!isPathInsideDir(dbPath, workspaceDir)) {
    throw new Error('[E2E Isolation] Fixture database must live inside its owned workspaceDir.')
  }
  if (!fs.existsSync(dbPath) || !fs.statSync(dbPath).isFile()) {
    throw new Error(`[E2E Isolation] Fixture database file does not exist: ${dbPath}`)
  }

  // 3. Verify dedicated media root inside owned disposable workspace
  const mediaRootRaw = env.E2E_MEDIA_ROOT?.trim()
  const manifestMediaRoot = typeof manifest.mediaRoot === 'string' ? path.resolve(manifest.mediaRoot) : ''
  if (!mediaRootRaw || !manifestMediaRoot) {
    throw new Error('[E2E Isolation] Dedicated E2E_MEDIA_ROOT is required.')
  }
  const mediaRoot = path.resolve(mediaRootRaw)
  if (normalizeFsPath(mediaRoot) !== normalizeFsPath(manifestMediaRoot)) {
    throw new Error('[E2E Isolation] E2E_MEDIA_ROOT does not match the owned fixture manifest mediaRoot.')
  }
  if (!isPathInsideDir(mediaRoot, workspaceDir)) {
    throw new Error('[E2E Isolation] E2E_MEDIA_ROOT must live inside the owned disposable workspace.')
  }
  if (!fs.existsSync(mediaRoot) || !fs.statSync(mediaRoot).isDirectory()) {
    throw new Error(`[E2E Isolation] Dedicated E2E_MEDIA_ROOT directory does not exist: ${mediaRoot}`)
  }

  // 3b. Verify per-run authentication state file lives strictly inside owned disposable workspace
  const authStateRaw = env.E2E_AUTH_STATE_FILE?.trim()
  const manifestAuthState = typeof manifest.authStateFile === 'string' ? path.resolve(manifest.authStateFile) : ''
  if (!authStateRaw || !manifestAuthState) {
    throw new Error('[E2E Isolation] Per-run E2E_AUTH_STATE_FILE inside disposable workspace is required.')
  }
  const authStateFile = path.resolve(authStateRaw)
  if (normalizeFsPath(authStateFile) !== normalizeFsPath(manifestAuthState)) {
    throw new Error('[E2E Isolation] E2E_AUTH_STATE_FILE does not match the owned fixture manifest authStateFile.')
  }
  if (!isPathInsideDir(authStateFile, workspaceDir)) {
    throw new Error('[E2E Isolation] E2E_AUTH_STATE_FILE must live inside the owned disposable workspace.')
  }

  // 4. Verify effective outbound isolation flags in both current env and server manifest
  const manifestIsolation = manifest.isolationEnv
  if (!manifestIsolation || typeof manifestIsolation !== 'object') {
    throw new Error('[E2E Isolation] Fixture manifest is missing server isolationEnv declaration.')
  }
  for (const flag of REQUIRED_OUTBOUND_ISOLATION_FLAGS) {
    if (env[flag] !== '1' || manifestIsolation[flag] !== '1') {
      throw new Error(
        `[E2E Isolation] Missing effective outbound isolation flag ${flag}=1 in env or server manifest.`,
      )
    }
  }

  // 5. Verify loopback baseURL matches isolated server origin and live server PID
  let parsedBase
  let parsedManifestOrigin
  try {
    parsedBase = new URL(baseURL || '')
    parsedManifestOrigin = new URL(String(manifest.serverOrigin || ''))
  } catch {
    throw new Error('[E2E Isolation] Missing or invalid baseURL / manifest.serverOrigin.')
  }

  if (parsedBase.hostname !== '127.0.0.1' && parsedBase.hostname !== 'localhost') {
    throw new Error(`[E2E Isolation] Refusing to target non-loopback server: ${parsedBase.origin}`)
  }
  if (parsedBase.origin !== parsedManifestOrigin.origin) {
    throw new Error(
      `[E2E Isolation] Target server origin (${parsedBase.origin}) does not match isolated fixture server (${parsedManifestOrigin.origin}).`,
    )
  }

  if (!isPidAlive(manifest.serverPid)) {
    throw new Error(
      `[E2E Isolation] Declared isolated server PID (${String(manifest.serverPid)}) is not alive.`,
    )
  }

  // 6. Verify read-only server-to-DB identity via GET /api/band (SELECT-only, zero writes)
  const canaryId = typeof manifest.readOnlyCanaryMemberId === 'string'
    ? manifest.readOnlyCanaryMemberId.trim()
    : ''
  if (!canaryId || !canaryId.includes(runId)) {
    throw new Error('[E2E Isolation] Fixture manifest is missing a valid per-run read-only canary ID.')
  }

  if (typeof fetchReadOnlyBand !== 'function') {
    throw new Error('[E2E Isolation] Read-only server probe callback is required.')
  }

  const bandMembers = await fetchReadOnlyBand()
  if (!Array.isArray(bandMembers) || !bandMembers.some((member) => member && member.id === canaryId)) {
    throw new Error(
      '[E2E Isolation] Read-only /api/band probe did not match the disposable fixture canary. Refusing all mutations.',
    )
  }

  return Object.freeze({
    verified: true,
    owner: FIXTURE_OWNER,
    runId,
    workspaceDir,
    dbUrl: env.TURSO_DATABASE_URL.trim(),
    dbPath,
    mediaRoot,
    authStateFile,
    serverOrigin: parsedManifestOrigin.origin,
    serverPid: manifest.serverPid,
    readOnlyCanaryMemberId: canaryId,
  })
}

export function buildOwnedRunIds(verifiedFixture) {
  if (!verifiedFixture?.verified || !verifiedFixture?.runId) {
    throw new Error('[E2E Isolation] Cannot allocate fixture run IDs without a verified disposable fixture.')
  }
  return Object.freeze({
    milestonesFailedId: `pw-${verifiedFixture.runId}-milestones-failed`,
    discordUncertainId: `pw-${verifiedFixture.runId}-discord-uncertain`,
  })
}
