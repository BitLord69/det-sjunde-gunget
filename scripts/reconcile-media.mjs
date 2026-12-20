import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { runMediaReconciliation } from '../server/utils/media/reconciliation.ts'
import { checkMediaRegistryAvailability } from '../server/utils/media/registry.ts'
import { resolveMediaIdentity } from '../server/utils/media/resolver.ts'
import { LocalMediaStorageProvider } from '../server/utils/storage/localProvider.ts'

const env = { MEDIA_REGISTRY_MODE: 'required' }
const scope = { storageProvider: 'local', storeNamespace: 'local-public' }
const audit = { ...scope, startedAt: new Date().toISOString() }
class Refusal extends Error {}
function requireSafe(condition, code) {
  if (!condition) throw new Refusal(code)
}

function parse(args) {
  const values = new Map()
  while (args.length) {
    const flag = args.shift()
    requireSafe(['--workspace', '--provider', '--initialize', '--confirm'].includes(flag)
      && !values.has(flag), 'INVALID_ARGUMENTS')
    const value = flag === '--initialize' ? true : args.shift()
    requireSafe(value && (value === true || !value.startsWith('--')), 'INVALID_ARGUMENTS')
    values.set(flag, value)
  }
  requireSafe(values.get('--provider') === 'local', 'LOCAL_PROVIDER_REQUIRED')
  const root = values.get('--workspace')
  requireSafe(root && path.isAbsolute(root) && !/^[\\/]{2}/.test(root)
    && !root.split(/[\\/]/).includes('..'), 'ABSOLUTE_LOCAL_WORKSPACE_REQUIRED')
  const initialize = values.has('--initialize')
  const confirm = values.get('--confirm')
  requireSafe(initialize ? /^[a-f0-9]{64}$/.test(confirm ?? '') : !confirm, 'INVALID_CONFIRMATION')
  return { root: path.resolve(root), initialize, confirm }
}

async function checkPath(file, directory) {
  const stat = await lstat(file)
  requireSafe(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1, 'UNSAFE_PATH')
  return stat
}

async function digest(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

// Walk independently of provider pagination. The local adapter otherwise treats
// a missing directory as empty and skips non-regular directory entries.
async function inventory(root) {
  const hash = createHash('sha256')
  let count = 0
  async function visit(dir) {
    await checkPath(dir, true)
    for (const name of (await readdir(dir)).sort()) {
      const file = path.join(dir, name)
      if ((await lstat(file)).isDirectory()) {
        await visit(file)
        continue
      }
      const stat = await checkPath(file, false)
      const key = path.relative(root, file).split(path.sep).join('/')
      const identity = resolveMediaIdentity('/' + key, env)
      requireSafe(identity?.objectKey === key && identity.storeNamespace === scope.storeNamespace
        && identity.storageProvider === scope.storageProvider, 'AMBIGUOUS_OBJECT_KEY')
      hash.update(JSON.stringify([key, stat.size, stat.mtimeMs, await digest(file)]))
      count++
    }
  }
  await checkPath(root, true)
  await checkPath(path.join(root, 'media'), true)
  await visit(path.join(root, 'media', 'uploads'))
  return { count, digest: hash.digest('hex') }
}

const blockers = [
  'missingReferencedObjects', 'inScopeReferencedUnknownObjects', 'unknownReviewReferences',
  'outOfScopeReferencedManagedObjects', 'ownershipDriftAssets', 'pendingUploads', 'mimeMismatches',
]
const residuals = [
  'missingRegistryReferences', 'obsoleteRegistryReferences', 'mismatchedReferenceKinds',
  'inconsistentLifecycleAssets', 'unregisteredProviderObjects',
]

async function main() {
  const { root, initialize, confirm } = parse(process.argv.slice(2))
  audit.mode = initialize ? 'initialize' : 'dry-run'
  requireSafe(process.env.NODE_ENV !== 'production' && !process.env.VERCEL && !process.env.VERCEL_ENV
    && !Object.keys(process.env).some(k => /^(TURSO_|BLOB_|DETSJUNDEGUNGET_.*TOKEN|MEDIA_|E2E_|DATABASE_URL$)/i.test(k)
      && process.env[k]), 'UNSAFE_ENVIRONMENT')
  await checkPath(root, true)
  requireSafe(await realpath(root) === root, 'UNSAFE_PATH')
  const file = path.join(root, 'registry.sqlite')
  const publicRootDir = path.join(root, 'public')
  requireSafe((await checkPath(file, false)).size > 0, 'EMPTY_DATABASE')
  requireSafe(!(await readdir(root)).some(name => /^registry\.sqlite-(wal|shm|journal)$/i.test(name)),
    'DATABASE_NOT_OFFLINE')
  const files = await inventory(publicRootDir)
  const dbHash = await digest(file)
  const provider = new LocalMediaStorageProvider({ publicRootDir })
  const client = createClient({ url: pathToFileURL(file).href })
  try {
    const db = drizzle(client)
    if (!initialize) await client.execute('PRAGMA query_only = ON')
    const journal = await client.execute('PRAGMA journal_mode')
    requireSafe(journal.rows[0][0] === 'delete', 'OFFLINE_DELETE_JOURNAL_REQUIRED')
    async function run(executor, mode) {
      const report = await runMediaReconciliation({ db: executor, provider, mode, env })
      requireSafe(report.providerScanComplete && report.providerInventoryScope === 'complete-for-store'
        && report.inventoryScope.storageProvider === scope.storageProvider
        && report.inventoryScope.storeNamespace === scope.storeNamespace
        && report.counts.providerObjectsTotal === files.count && !report.providerError
        && report.providerMutationsPerformed === 0, 'INCOMPLETE_INVENTORY')
      return report
    }
    async function review(executor) {
      await checkMediaRegistryAvailability(executor, env, { fullSchemaCheck: true })
      const before = await run(executor, 'dry-run')
      requireSafe(before.databaseWritesPerformed === 0, 'UNEXPECTED_WRITES')
      audit.before = before.counts
      audit.blockers = blockers.filter(key => before.counts[key] !== 0)
      if (!files.count) audit.blockers.push('emptyInventory')
      requireSafe(!audit.blockers.length, 'REVIEW_REQUIRED')
      requireSafe(await digest(file) === dbHash && (await inventory(publicRootDir)).digest === files.digest,
        'INPUT_CHANGED')
      const token = createHash('sha256').update(JSON.stringify([
        'local-v1', root, scope, dbHash, files.digest, before.counts,
      ])).digest('hex')
      if (!initialize) {
        audit.confirmation = token
        audit.databaseWritesPerformed = 0
        return
      }
      requireSafe(token === confirm, 'STALE_CONFIRMATION')
      const result = await run(executor, 'initialize')
      const repeat = await run(executor, 'initialize')
      requireSafe(repeat.databaseWritesPerformed === 0
        && [...blockers, ...residuals].every(key => repeat.counts[key] === 0),
      'POSTCHECK_FAILED')
      requireSafe((await inventory(publicRootDir)).digest === files.digest, 'INPUT_CHANGED')
      return { after: repeat.counts, databaseWritesPerformed: result.databaseWritesPerformed,
        repeatWrites: repeat.databaseWritesPerformed }
    }
    if (initialize) {
      // Hold the write lock across review, both nested savepoints and postchecks.
      Object.assign(audit, await db.transaction(review))
    } else {
      await review(db)
    }
  } finally {
    client.close()
  }
}

try {
  await main()
  audit.status = 'ok'
} catch (error) {
  audit.status = 'refused'
  audit.reason = error instanceof Refusal ? error.message
    : ['MEDIA_REGISTRY_PARTIAL_SCHEMA', 'MEDIA_REGISTRY_UNMIGRATED'].includes(error?.code) ? error.code
    : error?.code === 'ENOENT' ? 'MISSING_INPUT' : 'CHECK_FAILED'
  process.exitCode = 1
}
console.log(JSON.stringify(audit))
