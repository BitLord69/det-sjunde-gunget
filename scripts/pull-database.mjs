import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import { createClient } from '@libsql/client'
import { maskDatabaseUrl } from './lib/schema-introspect.mjs'

const remoteUrl =
  process.env.TURSO_REMOTE_URL ||
  (!process.env.TURSO_DATABASE_URL?.startsWith('file:') ? process.env.TURSO_DATABASE_URL : null)
const remoteAuthToken = process.env.TURSO_REMOTE_AUTH_TOKEN || process.env.TURSO_AUTH_TOKEN

if (!remoteUrl) {
  console.error('❌ Ingen TURSO_REMOTE_URL eller fjärrdatabas konfigurerad i .env.')
  console.log('Kontrollera TURSO_REMOTE_URL och TURSO_REMOTE_AUTH_TOKEN.')
  process.exit(1)
}

const localDbFile = path.resolve(process.cwd(), 'local.db')
const stagingDbFile = path.resolve(process.cwd(), `local.db.staging-${Date.now()}`)

console.log('\n======================================================')
console.log('📥 PULL DATABASE: Hämtar läskopia från Turso Cloud')
console.log('======================================================')
console.log(`Källa (Remote, read-only): ${maskDatabaseUrl(remoteUrl)}`)
console.log(`Mål   (Lokal)            : ${localDbFile}\n`)

const remoteClient = createClient({
  url: remoteUrl,
  authToken: remoteAuthToken,
})

const stagingClient = createClient({
  url: `file:${stagingDbFile}`,
})

async function pullDatabase() {
  try {
    // 1. Hämta alla tabeller från Turso Cloud (read-only)
    const tablesResult = await remoteClient.execute(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_litestream_%' ORDER BY name",
    )

    if (!tablesResult.rows.length) {
      throw new Error('Inga tabeller hittades i fjärrdatabasen — avbryter utan att röra local.db.')
    }

    console.log(`Hittade ${tablesResult.rows.length} tabeller i fjärrdatabasen:`)

    // 2. Skapa tabeller och index i temporär staging-fil så befintlig local.db aldrig skadas vid fel
    await stagingClient.execute('PRAGMA foreign_keys = OFF;')

    for (const table of tablesResult.rows) {
      if (table.sql) {
        const createSql = String(table.sql).replace(/^CREATE TABLE\s+/i, 'CREATE TABLE IF NOT EXISTS ')
        await stagingClient.execute(createSql)
      }
    }

    const indexesResult = await remoteClient.execute(
      "SELECT sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL",
    )
    for (const idx of indexesResult.rows) {
      if (idx.sql) {
        const idxSql = String(idx.sql).replace(/^CREATE (UNIQUE )?INDEX\s+/i, 'CREATE $1INDEX IF NOT EXISTS ')
        await stagingClient.execute(idxSql)
      }
    }

    // 3. Kopiera rader tabell för tabell till staging-filen
    let totalRowsPulled = 0

    for (const table of tablesResult.rows) {
      const tableName = String(table.name)
      const remoteData = await remoteClient.execute(`SELECT * FROM "${tableName}"`)
      const rows = remoteData.rows

      if (rows.length > 0) {
        const columns = remoteData.columns
        const placeholders = columns.map(() => '?').join(', ')
        const colNames = columns.map((c) => `"${c}"`).join(', ')
        const sql = `INSERT INTO "${tableName}" (${colNames}) VALUES (${placeholders})`

        const statements = rows.map((row) => ({
          sql,
          args: columns.map((col) => row[col]),
        }))

        const CHUNK_SIZE = 200
        for (let i = 0; i < statements.length; i += CHUNK_SIZE) {
          const chunk = statements.slice(i, i + CHUNK_SIZE)
          await stagingClient.batch(chunk, 'write')
        }

        console.log(`  ✓ ${tableName.padEnd(24)}: ${rows.length} rader kopierade`)
        totalRowsPulled += rows.length
      } else {
        console.log(`  - ${tableName.padEnd(24)}: 0 rader`)
      }
    }

    stagingClient.close()
    remoteClient.close()

    // 4. Säkerhetskopiera befintlig local.db och byt atomiskt in den nya filen
    if (fs.existsSync(localDbFile)) {
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
      const backupFile = path.resolve(process.cwd(), `local.db.backup-${timestamp}`)
      fs.copyFileSync(localDbFile, backupFile)
      console.log(`\n🛡️  Säkerhetskopia skapad av local.db -> ${path.basename(backupFile)}`)
    }

    fs.renameSync(stagingDbFile, localDbFile)
    console.log(`\n🎉 Klart! Totalt ${totalRowsPulled} rader hämtades till local.db (fjärrdatabasen modifierades ej).\n`)
  } catch (err) {
    stagingClient.close()
    remoteClient.close()
    if (fs.existsSync(stagingDbFile)) {
      try {
        fs.unlinkSync(stagingDbFile)
      } catch {
        // Ignorera städning om filhandtaget fortfarande släpps
      }
    }
    throw err
  }
}

pullDatabase().catch((err) => {
  console.error('❌ Kritiskt fel under pull-operationen (befintlig local.db är orörd):', err instanceof Error ? err.message : String(err))
  process.exit(1)
})
