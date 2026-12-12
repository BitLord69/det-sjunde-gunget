import 'dotenv/config'
import { pathToFileURL } from 'node:url'
import {
  getAuthoritativeSchema,
  normalizeSqliteDefault,
  normalizeSqliteType,
  resolveTargetDatabase,
} from './lib/schema-introspect.mjs'

const INTERNAL_SQLITE_PREFIXES = ['sqlite_', '_litestream_', '__drizzle_']

/**
 * Comprehensive, strictly read-only structural schema comparison against `server/db/schema.ts`.
 * Checks tables, columns, types, nullability, primary keys, defaults, unique constraints,
 * foreign keys (including ON UPDATE / ON DELETE rules), indexes (uniqueness + exact column order),
 * and migration tracking metadata.
 */
export async function checkDatabaseSchema(client, { expectedTables = getAuthoritativeSchema() } = {}) {
  const expectedTableMap = new Map(expectedTables.map((t) => [t.name, t]))

  const tablesRes = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
  )
  const actualTableNames = new Set(tablesRes.rows.map((r) => String(r.name)))

  const missingTables = []
  const missingColumns = []
  const incompatibleColumns = []
  const missingUniqueConstraints = []
  const missingForeignKeys = []
  const incompatibleForeignKeys = []
  const missingIndexes = []
  const incompatibleIndexes = []
  const unexpectedColumns = []
  const unexpectedIndexes = []
  const tableRowCounts = {}

  for (const table of expectedTables) {
    if (!actualTableNames.has(table.name)) {
      missingTables.push(table.name)
      continue
    }

    // 1. Inspect columns via PRAGMA table_info
    const colInfoRes = await client.execute(`PRAGMA table_info("${table.name}")`)
    const actualColMap = new Map()
    for (const row of colInfoRes.rows) {
      actualColMap.set(String(row.name), {
        name: String(row.name),
        type: normalizeSqliteType(row.type),
        notNull: Number(row.notnull) === 1,
        primary: Number(row.pk) > 0,
        normalizedDefault: normalizeSqliteDefault(row.dflt_value),
      })
    }

    const expectedColNames = new Set(table.columns.map((c) => c.name))
    for (const actualName of actualColMap.keys()) {
      if (!expectedColNames.has(actualName)) {
        unexpectedColumns.push(`${table.name}.${actualName}`)
      }
    }

    for (const expectedCol of table.columns) {
      const actualCol = actualColMap.get(expectedCol.name)
      if (!actualCol) {
        missingColumns.push(`${table.name}.${expectedCol.name}`)
        continue
      }

      if (actualCol.type !== expectedCol.sqlType) {
        incompatibleColumns.push(
          `${table.name}.${expectedCol.name}: type expected ${expectedCol.sqlType}, got ${actualCol.type}`,
        )
      }
      if (actualCol.notNull !== expectedCol.notNull) {
        incompatibleColumns.push(
          `${table.name}.${expectedCol.name}: notNull expected ${expectedCol.notNull}, got ${actualCol.notNull}`,
        )
      }
      if (actualCol.primary !== expectedCol.primary) {
        incompatibleColumns.push(
          `${table.name}.${expectedCol.name}: primary expected ${expectedCol.primary}, got ${actualCol.primary}`,
        )
      }
      if (actualCol.normalizedDefault !== expectedCol.normalizedDefault) {
        incompatibleColumns.push(
          `${table.name}.${expectedCol.name}: default expected ${expectedCol.normalizedDefault ?? 'NULL'}, got ${actualCol.normalizedDefault ?? 'NULL'}`,
        )
      }
    }

    // 2. Inspect indexes & unique constraints via PRAGMA index_list + PRAGMA index_info
    const idxListRes = await client.execute(`PRAGMA index_list("${table.name}")`)
    const actualIndexes = new Map()
    const uniqueSingleColumns = new Set()

    for (const idxRow of idxListRes.rows) {
      const idxName = String(idxRow.name)
      const isUnique = Number(idxRow.unique) === 1
      const origin = String(idxRow.origin || '')
      const idxInfoRes = await client.execute(`PRAGMA index_info("${idxName}")`)
      const cols = idxInfoRes.rows
        .sort((a, b) => Number(a.seqno) - Number(b.seqno))
        .map((r) => String(r.name))

      actualIndexes.set(idxName, { name: idxName, unique: isUnique, origin, columns: cols })
      if (isUnique && cols.length === 1) {
        uniqueSingleColumns.add(cols[0])
      }
    }

    // Check inline .unique() column constraints
    for (const expectedCol of table.columns) {
      if (expectedCol.isUnique && !uniqueSingleColumns.has(expectedCol.name)) {
        missingUniqueConstraints.push(`${table.name}.${expectedCol.name}`)
      }
    }

    // Check explicit schema indexes (existence, uniqueness, exact column order)
    const expectedIdxNames = new Set(table.indexes.map((i) => i.name))
    for (const expectedIdx of table.indexes) {
      const actualIdx = actualIndexes.get(expectedIdx.name)
      if (!actualIdx) {
        missingIndexes.push(expectedIdx.name)
        continue
      }
      if (actualIdx.unique !== expectedIdx.unique) {
        incompatibleIndexes.push(
          `${expectedIdx.name}: unique expected ${expectedIdx.unique}, got ${actualIdx.unique}`,
        )
      }
      if (actualIdx.columns.join(',') !== expectedIdx.columns.join(',')) {
        incompatibleIndexes.push(
          `${expectedIdx.name}: columns expected (${expectedIdx.columns.join(', ')}), got (${actualIdx.columns.join(', ')})`,
        )
      }
    }

    // Track unexpected user-created indexes (ignore SQLite autoindexes & single-column Drizzle unique indexes for .unique() columns)
    const uniqueColNames = new Set(table.columns.filter((c) => c.isUnique).map((c) => c.name))
    for (const [idxName, idx] of actualIndexes.entries()) {
      if (idxName.startsWith('sqlite_autoindex_')) continue
      if (expectedIdxNames.has(idxName)) continue
      if (idx.unique && idx.columns.length === 1 && uniqueColNames.has(idx.columns[0])) continue
      unexpectedIndexes.push(`${table.name}.${idxName}`)
    }

    // 3. Inspect foreign keys via PRAGMA foreign_key_list
    const fkRes = await client.execute(`PRAGMA foreign_key_list("${table.name}")`)
    const actualFkMap = new Map()
    for (const row of fkRes.rows) {
      const key = `${String(row.from)}->${String(row.table)}.${String(row.to)}`
      actualFkMap.set(key, {
        from: String(row.from),
        table: String(row.table),
        to: String(row.to),
        onUpdate: String(row.on_update || 'NO ACTION').toUpperCase(),
        onDelete: String(row.on_delete || 'NO ACTION').toUpperCase(),
      })
    }

    for (const expectedFk of table.foreignKeys) {
      const key = `${expectedFk.from}->${expectedFk.table}.${expectedFk.to}`
      const actualFk = actualFkMap.get(key)
      if (!actualFk) {
        missingForeignKeys.push(`${table.name}.${key}`)
        continue
      }
      if (actualFk.onDelete !== expectedFk.onDelete || actualFk.onUpdate !== expectedFk.onUpdate) {
        incompatibleForeignKeys.push(
          `${table.name}.${key}: rules expected (ON UPDATE ${expectedFk.onUpdate}, ON DELETE ${expectedFk.onDelete}), got (ON UPDATE ${actualFk.onUpdate}, ON DELETE ${actualFk.onDelete})`,
        )
      }
    }

    const countRes = await client.execute(`SELECT count(*) as count FROM "${table.name}"`)
    tableRowCounts[table.name] = Number(countRes.rows[0]?.count ?? 0)
  }

  const unexpectedTables = [...actualTableNames].filter(
    (name) =>
      !expectedTableMap.has(name) &&
      !INTERNAL_SQLITE_PREFIXES.some((prefix) => name.startsWith(prefix)),
  )

  let appliedMigrations = []
  if (actualTableNames.has('__drizzle_migrations')) {
    const migRes = await client.execute('SELECT hash, created_at FROM "__drizzle_migrations" ORDER BY id ASC')
    appliedMigrations = migRes.rows.map((r) => String(r.hash))
  }

  const hasRequiredDrift =
    missingTables.length > 0 ||
    missingColumns.length > 0 ||
    incompatibleColumns.length > 0 ||
    missingUniqueConstraints.length > 0 ||
    missingForeignKeys.length > 0 ||
    incompatibleForeignKeys.length > 0 ||
    missingIndexes.length > 0 ||
    incompatibleIndexes.length > 0

  return {
    ok: !hasRequiredDrift,
    expectedTableCount: expectedTables.length,
    missingTables,
    missingColumns,
    incompatibleColumns,
    missingUniqueConstraints,
    missingForeignKeys,
    incompatibleForeignKeys,
    missingIndexes,
    incompatibleIndexes,
    unexpectedTables,
    unexpectedColumns,
    unexpectedIndexes,
    appliedMigrations,
    tableRowCounts,
  }
}

async function runCli() {
  const target = resolveTargetDatabase(process.argv.slice(2), { requireConfirmForRemote: false })
  console.log(`\n🔍 DB CHECK (strikt read-only): ${target.label}`)
  console.log('------------------------------------------------------')

  const report = await checkDatabaseSchema(target.client)
  target.client.close()

  console.log(`Auktoritativt schema : ${report.expectedTableCount} tabeller (server/db/schema.ts)`)
  console.log(
    `Registrerade migr.   : ${report.appliedMigrations.length > 0 ? report.appliedMigrations.join(', ') : '(ingen __drizzle_migrations-tabell än)'}`,
  )

  const printSection = (icon, title, items) => {
    if (items.length === 0) return
    console.log(`\n${icon} ${title} (${items.length}):`)
    for (const item of items) console.log(`   - ${item}`)
  }

  printSection('❌', 'Saknade tabeller', report.missingTables)
  printSection('❌', 'Saknade kolumner', report.missingColumns)
  printSection('❌', 'Inkompatibla kolumndefinitioner', report.incompatibleColumns)
  printSection('❌', 'Saknade UNIQUE-begränsningar', report.missingUniqueConstraints)
  printSection('❌', 'Saknade främmande nycklar', report.missingForeignKeys)
  printSection('❌', 'Inkompatibla FK-regler', report.incompatibleForeignKeys)
  printSection('❌', 'Saknade index', report.missingIndexes)
  printSection('❌', 'Inkompatibla index', report.incompatibleIndexes)
  printSection('ℹ️ ', 'Oväntade extra tabeller', report.unexpectedTables)
  printSection('ℹ️ ', 'Oväntade extra kolumner', report.unexpectedColumns)
  printSection('ℹ️ ', 'Oväntade extra index', report.unexpectedIndexes)

  console.log('\nRadantal per tabell:')
  for (const [name, count] of Object.entries(report.tableRowCounts)) {
    console.log(`  - ${name.padEnd(24)}: ${count} rader`)
  }

  if (!report.ok) {
    console.log('\n❌ Schemaavvikelse eller inkompatibilitet upptäckt. Kör inte blind migrering utan granskning.\n')
    process.exit(1)
  }

  console.log('\n✅ Databasen stämmer strukturellt överens med server/db/schema.ts!\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().catch((err) => {
    console.error('❌ db:check misslyckades:', err instanceof Error ? err.message : String(err))
    process.exit(1)
  })
}
