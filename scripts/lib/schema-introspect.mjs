import fs from 'node:fs'
import { createClient } from '@libsql/client'
import { is, SQL } from 'drizzle-orm'
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core'
import * as defaultSchema from '../../server/db/schema.ts'

export function maskDatabaseUrl(url) {
  if (!url) return '(none)'
  if (url.startsWith('file:')) return url
  try {
    const parsed = new URL(url)
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`
  } catch {
    return url.split('@').pop() || 'remote'
  }
}

export function normalizeSqliteType(rawType) {
  const upper = String(rawType || '').trim().toUpperCase()
  if (upper.includes('INT')) return 'INTEGER'
  if (upper.includes('CHAR') || upper.includes('CLOB') || upper.includes('TEXT')) return 'TEXT'
  if (upper.includes('BLOB')) return 'BLOB'
  if (upper.includes('REAL') || upper.includes('FLOA') || upper.includes('DOUB')) return 'REAL'
  return upper || 'TEXT'
}

function sqlTypeForColumn(col) {
  const ct = col.columnType || ''
  if (ct.includes('Integer') || ct.includes('Boolean') || ct.includes('Timestamp')) return 'INTEGER'
  if (ct.includes('Real')) return 'REAL'
  if (ct.includes('Blob')) return 'BLOB'
  return 'TEXT'
}

export function normalizeSqliteDefault(raw) {
  if (raw === null || raw === undefined) return null
  let str = String(raw).trim()
  if (str === '' || str.toUpperCase() === 'NULL') return null

  // Normalize SQLite boolean literals to 0/1
  if (str.toLowerCase() === 'true') return '1'
  if (str.toLowerCase() === 'false') return '0'

  // Unwrap redundant matching single/double quotes for simple string defaults
  if (
    (str.startsWith("'") && str.endsWith("'") && str.length >= 2) ||
    (str.startsWith('"') && str.endsWith('"') && str.length >= 2)
  ) {
    return `'${str.slice(1, -1).replace(/''/g, "'")}'`
  }

  // Normalize expression whitespace & casing; SQLite PRAGMA table_info strips outer parens from DEFAULT (expr)
  str = str.replace(/\s+/g, ' ').trim()
  while (str.startsWith('(') && str.endsWith(')')) {
    str = str.slice(1, -1).trim()
  }
  return str.toLowerCase()
}

function defaultClauseForColumn(col) {
  if (!col.hasDefault || col.default === undefined) return ''
  const def = col.default
  if (def instanceof SQL) {
    const chunks = def.queryChunks || []
    const raw = chunks
      .map((c) => (c && typeof c === 'object' && 'value' in c ? c.value.join('') : String(c)))
      .join('')
    return raw ? `DEFAULT ${raw}` : ''
  }
  if (typeof def === 'boolean') return `DEFAULT ${def ? 1 : 0}`
  if (typeof def === 'number') return `DEFAULT ${def}`
  if (typeof def === 'string') return `DEFAULT '${def.replace(/'/g, "''")}'`
  return ''
}

function normalizedDefaultForColumn(col) {
  const clause = defaultClauseForColumn(col)
  if (!clause) return null
  return normalizeSqliteDefault(clause.replace(/^DEFAULT\s+/i, ''))
}

/**
 * Computes a safe additive ALTER TABLE column definition WITHOUT inventing defaults.
 * Required (NOT NULL) columns that lack an explicit default in `server/db/schema.ts`
 * are marked `safeToAdd: false` so populated tables require an explicit reviewed migration.
 */
function buildAlterSpec(col) {
  const sqlType = sqlTypeForColumn(col)
  const defaultClause = defaultClauseForColumn(col)

  if (col.isUnique) {
    return {
      safeToAdd: false,
      reason: `Column "${col.name}" has a UNIQUE constraint and cannot be added safely via plain ALTER TABLE ADD COLUMN.`,
    }
  }

  if (col.notNull && !defaultClause) {
    return {
      safeToAdd: false,
      reason: `Column "${col.name}" is NOT NULL without an explicit default in server/db/schema.ts; requires an explicit reviewed migration.`,
    }
  }

  const parts = [sqlType.toLowerCase()]
  if (defaultClause) parts.push(defaultClause)
  if (col.notNull) parts.push('NOT NULL')
  return {
    safeToAdd: true,
    definition: parts.join(' '),
  }
}

function normalizeFkAction(action) {
  if (!action) return 'NO ACTION'
  return String(action).trim().toUpperCase()
}

function buildCreateTableSql(config) {
  const colDefs = config.columns.map((col) => {
    const parts = [`"${col.name}"`, sqlTypeForColumn(col).toLowerCase()]
    if (col.primary) parts.push('PRIMARY KEY')
    const defClause = defaultClauseForColumn(col)
    if (defClause) parts.push(defClause)
    if (col.notNull) parts.push('NOT NULL')
    if (col.isUnique && !col.primary) parts.push('UNIQUE')
    return `  ${parts.join(' ')}`
  })

  const fkDefs = (config.foreignKeys || []).map((fk) => {
    const ref = fk.reference()
    const fromCols = ref.columns.map((c) => `"${c.name}"`).join(', ')
    const toTable = getTableConfig(ref.foreignTable).name
    const toCols = ref.foreignColumns.map((c) => `"${c.name}"`).join(', ')
    const onDelete = fk.onDelete ? ` ON DELETE ${fk.onDelete}` : ''
    const onUpdate = fk.onUpdate ? ` ON UPDATE ${fk.onUpdate}` : ''
    return `  FOREIGN KEY (${fromCols}) REFERENCES "${toTable}"(${toCols})${onUpdate}${onDelete}`
  })

  return `CREATE TABLE IF NOT EXISTS "${config.name}" (\n${[...colDefs, ...fkDefs].join(',\n')}\n)`
}

function buildIndexes(config) {
  return (config.indexes || []).map((idx) => {
    const idxCfg = idx.config
    const columnNames = idxCfg.columns.map((c) => c.name)
    const colsSql = columnNames.map((name) => `"${name}"`).join(', ')
    const uniqueKw = idxCfg.unique ? 'UNIQUE ' : ''
    return {
      name: idxCfg.name,
      unique: Boolean(idxCfg.unique),
      columns: columnNames,
      sql: `CREATE ${uniqueKw}INDEX IF NOT EXISTS "${idxCfg.name}" ON "${config.name}" (${colsSql})`,
    }
  })
}

function buildForeignKeys(config) {
  const list = []
  for (const fk of config.foreignKeys || []) {
    const ref = fk.reference()
    const targetTable = getTableConfig(ref.foreignTable).name
    for (let i = 0; i < ref.columns.length; i++) {
      list.push({
        from: ref.columns[i].name,
        table: targetTable,
        to: ref.foreignColumns[i].name,
        onUpdate: normalizeFkAction(fk.onUpdate),
        onDelete: normalizeFkAction(fk.onDelete),
      })
    }
  }
  return list
}

/**
 * Introspects any Drizzle SQLite schema module (defaulting to `server/db/schema.ts`).
 * Allows isolated tests to verify databases against their own modified schema copy.
 */
export function introspectSchemaModule(schemaModule = defaultSchema) {
  const rawTables = Object.values(schemaModule).filter((val) => is(val, SQLiteTable))
  return rawTables.map((table) => {
    const config = getTableConfig(table)
    return {
      name: config.name,
      columns: config.columns.map((col) => ({
        name: col.name,
        sqlType: sqlTypeForColumn(col),
        notNull: Boolean(col.notNull),
        primary: Boolean(col.primary),
        isUnique: Boolean(col.isUnique && !col.primary),
        hasDefault: Boolean(col.hasDefault && col.default !== undefined),
        normalizedDefault: normalizedDefaultForColumn(col),
        alterSpec: buildAlterSpec(col),
      })),
      foreignKeys: buildForeignKeys(config),
      indexes: buildIndexes(config),
      createTableSql: buildCreateTableSql(config),
    }
  })
}

export function getAuthoritativeSchema() {
  return introspectSchemaModule(defaultSchema)
}

function buildSnapshotDefaultClause(rawDefault) {
  if (rawDefault === null || rawDefault === undefined) return ''
  if (typeof rawDefault === 'boolean') return `DEFAULT ${rawDefault ? 1 : 0}`
  if (typeof rawDefault === 'number') return `DEFAULT ${rawDefault}`
  const str = String(rawDefault).trim()
  if (!str) return ''
  if (str === 'true') return 'DEFAULT 1'
  if (str === 'false') return 'DEFAULT 0'
  return `DEFAULT ${str}`
}

/**
 * Loads the exact historical schema from a Drizzle-generated snapshot JSON
 * (e.g. `server/db/migrations/meta/0001_snapshot.json`) without duplicating schema code.
 */
export function loadSchemaFromDrizzleSnapshot(snapshotPath) {
  const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'))
  const tablesObj = snapshot.tables || {}

  return Object.values(tablesObj).map((tbl) => {
    const rawColumns = Object.values(tbl.columns || {})
    const rawIndexes = Object.values(tbl.indexes || {})
    const rawFks = Object.values(tbl.foreignKeys || {})

    const columns = rawColumns.map((col) => {
      const sqlType = normalizeSqliteType(col.type)
      const defaultClause = buildSnapshotDefaultClause(col.default)
      const hasDefault = defaultClause.length > 0
      const normalizedDefault = hasDefault
        ? normalizeSqliteDefault(defaultClause.replace(/^DEFAULT\s+/i, ''))
        : null

      const alterSpec =
        col.notNull && !hasDefault
          ? {
              safeToAdd: false,
              reason: `Column "${col.name}" is NOT NULL without an explicit default in baseline snapshot; requires an explicit reviewed migration.`,
            }
          : {
              safeToAdd: true,
              definition: [sqlType.toLowerCase(), defaultClause, col.notNull ? 'NOT NULL' : '']
                .filter(Boolean)
                .join(' '),
            }

      return {
        name: col.name,
        sqlType,
        notNull: Boolean(col.notNull),
        primary: Boolean(col.primaryKey),
        isUnique: false, // Represented explicitly in snapshot `indexes`
        hasDefault,
        normalizedDefault,
        alterSpec,
      }
    })

    const indexes = rawIndexes.map((idx) => {
      const cols = Array.isArray(idx.columns) ? idx.columns : []
      const colsSql = cols.map((c) => `"${c}"`).join(', ')
      const uniqueKw = idx.isUnique ? 'UNIQUE ' : ''
      return {
        name: idx.name,
        unique: Boolean(idx.isUnique),
        columns: cols,
        sql: `CREATE ${uniqueKw}INDEX IF NOT EXISTS "${idx.name}" ON "${tbl.name}" (${colsSql})`,
      }
    })

    const foreignKeys = []
    for (const fk of rawFks) {
      const fromCols = fk.columnsFrom || []
      const toCols = fk.columnsTo || []
      for (let i = 0; i < fromCols.length; i++) {
        foreignKeys.push({
          from: fromCols[i],
          table: fk.tableTo,
          to: toCols[i],
          onUpdate: normalizeFkAction(fk.onUpdate),
          onDelete: normalizeFkAction(fk.onDelete),
        })
      }
    }

    const colDefs = rawColumns.map((col) => {
      const parts = [`"${col.name}"`, normalizeSqliteType(col.type).toLowerCase()]
      if (col.primaryKey) parts.push('PRIMARY KEY')
      const defClause = buildSnapshotDefaultClause(col.default)
      if (defClause) parts.push(defClause)
      if (col.notNull) parts.push('NOT NULL')
      return `  ${parts.join(' ')}`
    })

    const fkDefs = rawFks.map((fk) => {
      const fromCols = (fk.columnsFrom || []).map((c) => `"${c}"`).join(', ')
      const toCols = (fk.columnsTo || []).map((c) => `"${c}"`).join(', ')
      const onUpdate = fk.onUpdate ? ` ON UPDATE ${fk.onUpdate}` : ''
      const onDelete = fk.onDelete ? ` ON DELETE ${fk.onDelete}` : ''
      return `  FOREIGN KEY (${fromCols}) REFERENCES "${fk.tableTo}"(${toCols})${onUpdate}${onDelete}`
    })

    return {
      name: tbl.name,
      columns,
      foreignKeys,
      indexes,
      createTableSql: `CREATE TABLE IF NOT EXISTS "${tbl.name}" (\n${[...colDefs, ...fkDefs].join(',\n')}\n)`,
    }
  })
}

/**
 * Safely resolves the target database from CLI arguments.
 * Defaults to local SQLite (`file:local.db`) so local maintenance commands can NEVER
 * accidentally target production through ambiguous .env defaults.
 * Remote writes require explicit operator confirmation (`--confirm-remote` or `CONFIRM_REMOTE_MIGRATION=1`).
 */
export function resolveTargetDatabase(argv = process.argv.slice(2), { requireConfirmForRemote = false } = {}) {
  const urlArg = argv.find((a) => a.startsWith('--url='))?.slice('--url='.length)
  const useRemote = argv.includes('--remote')
  const confirmedRemote =
    argv.includes('--confirm-remote') || process.env.CONFIRM_REMOTE_MIGRATION === '1'

  const remoteConfirmError =
    'Säkerhetsspärr: Skrivning mot fjärrdatabas kräver uttrycklig bekräftelse.\n' +
    '  1. Ta en verifierad Turso-backup.\n' +
    '  2. Kör först: pnpm db:check-remote && node scripts/migrate-database.mjs --remote --dry-run\n' +
    '  3. Bekräfta sedan explicit med: pnpm db:migrate-remote -- --confirm-remote (eller CONFIRM_REMOTE_MIGRATION=1).'

  if (urlArg) {
    const isRemoteUrl = !urlArg.startsWith('file:') && urlArg !== ':memory:'
    if (isRemoteUrl && requireConfirmForRemote && !confirmedRemote) {
      throw new Error(remoteConfirmError)
    }
    const authToken = isRemoteUrl
      ? (process.env.TURSO_REMOTE_AUTH_TOKEN || process.env.TURSO_AUTH_TOKEN)
      : undefined
    return {
      label: isRemoteUrl ? `Remote (${maskDatabaseUrl(urlArg)})` : `Local (${urlArg})`,
      url: urlArg,
      isRemote: isRemoteUrl,
      client: createClient({ url: urlArg, ...(authToken ? { authToken } : {}) }),
    }
  }

  if (useRemote) {
    const remoteUrl =
      process.env.TURSO_REMOTE_URL ||
      (!process.env.TURSO_DATABASE_URL?.startsWith('file:') ? process.env.TURSO_DATABASE_URL : null)
    if (!remoteUrl) {
      throw new Error('Ingen fjärrdatabas konfigurerad (TURSO_REMOTE_URL eller TURSO_DATABASE_URL saknas).')
    }
    if (requireConfirmForRemote && !confirmedRemote) {
      throw new Error(remoteConfirmError)
    }
    const authToken = process.env.TURSO_REMOTE_AUTH_TOKEN || process.env.TURSO_AUTH_TOKEN
    return {
      label: `Turso Cloud (${maskDatabaseUrl(remoteUrl)})`,
      url: remoteUrl,
      isRemote: true,
      client: createClient({ url: remoteUrl, ...(authToken ? { authToken } : {}) }),
    }
  }

  const localUrl = process.env.TURSO_DATABASE_URL?.startsWith('file:')
    ? process.env.TURSO_DATABASE_URL
    : 'file:local.db'

  return {
    label: `Lokal SQLite (${localUrl})`,
    url: localUrl,
    isRemote: false,
    client: createClient({ url: localUrl }),
  }
}
