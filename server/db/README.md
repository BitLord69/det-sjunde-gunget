# Databasarkitektur & Underhåll – Det 7:e Gunget

## 1. Auktoritativt schema & etablerad baseline-gräns
- **Enda schemakälla:** `server/db/schema.ts` (28 tabeller, 9 explicita index, kolumnunika begränsningar, främmande nycklar och Drizzle-relationer).
- **Auktoritativ migrationshistorik:** `server/db/migrations/` med `meta/_journal.json`, `meta/0000_snapshot.json` och `meta/0001_snapshot.json`.
- **Etablerad historisk baseline-gräns:**
  - `0000_futuristic_iron_monger`
  - `0001_consolidate_schema_hardening` (representerad av `meta/0001_snapshot.json`)
  - Varken `--adopt-baseline` eller `--upgrade-legacy` får någonsin reconciliera eller registrera framtida migreringar bortom denna gräns (`0002+`).
- **Databasklient (`server/db/client.ts`):** Lokalt används `file:local.db`; i produktion (`VERCEL=1` / `NODE_ENV=production`) krävs `TURSO_DATABASE_URL` (ingen tyst lokal fallback).
- **Ingen runtime-DDL & inga automatiska data-inserts.**

## 2. Stödda driftskommandon (`package.json`)

| Kommando | Syfte | Läs/Skriv | Standardmål | Produktion? |
|---|---|---|---|---|
| `pnpm db:check` | Strikt read-only strukturell schemakontroll mot `server/db/schema.ts` | Read-only | `file:local.db` | Nej |
| `pnpm db:check-remote` | Strikt read-only strukturell schemakontroll mot Turso Cloud | Read-only | Turso Cloud | Ja (read-only) |
| `pnpm db:generate` | Genererar nästa versionerade Drizzle-SQL-migrering + snapshot utan att tillämpa den | Lokal fil | — | Nej |
| `pnpm db:migrate` | Kör väntande journal-migreringar atomiskt i en transaktion per fil mot lokal DB | Skriv | `file:local.db` | Nej |
| `pnpm db:migrate-remote` | Samma mot Turso Cloud — kräver explicit `-- --confirm-remote` (eller `CONFIRM_REMOTE_MIGRATION=1`) | Skriv | Turso Cloud | Ja (efter backup & dry-run) |
| `pnpm db:pull-remote` | Read-only kopia från Turso till staging-fil + backup + atomiskt byte av `local.db` | Read remote / Write local | `local.db` | Läser prod säkert |
| `pnpm db:sync-merch` | Synkar merch-produkter från Spreadshop | Skriv | Konfigurerad DB | Ja |
| `pnpm test:unit` | Kör samtliga 28 isolerade enhets-, drift-, baseline-, livscykel- och återhämtningstester | Temporär DB | `os.tmpdir()` | Nej |

## 3. De 6 databaslägena & exakt arbetsflöde

### 1. Ny tom databas
```bash
pnpm db:migrate
pnpm db:check
```
Exekverar samtliga journal-migreringar (`0000` → `0001` → ev. `0002+`) atomiskt i tur och ordning och verifierar slutresultatet strukturellt mot `server/db/schema.ts`.

### 2. Befintlig kompatibel databas utan `__drizzle_migrations`
```bash
node scripts/migrate-database.mjs --adopt-baseline
```
Verifierar full strukturell kompatibilitet mot `meta/0001_snapshot.json` **först**. Vid avvikelse nekas adoption och `__drizzle_migrations` lämnas helt orörd. Vid godkänd verifiering registreras **enbart** `0000_futuristic_iron_monger` och `0001_consolidate_schema_hardening`. Alla eventuella framtida migreringar (`0002+`, strukturella eller datamigreringar) förblir väntande och körs sedan via normal `pnpm db:migrate`.

### 3. Befintlig äldre legacy-databas som kräver strukturell uppgradering (t.ex. `0000`)
```bash
node scripts/migrate-database.mjs --upgrade-legacy
```
Reconcilierar additiva tabeller, kolumner och index **enbart** upp till historisk baseline (`meta/0001_snapshot.json`, aldrig påhittade defaults för `NOT NULL`-kolumner) i en egen `client.transaction('write')`, verifierar mot `0001_snapshot.json`, registrerar enbart `0000`/`0001`, och kör därefter eventuella efterföljande versionerade migreringar (`0002+`) atomiskt via journalen.

### 4. Befintlig databas med giltig `__drizzle_migrations`
```bash
pnpm db:migrate
```
Identifierar enbart väntande journalposter som inte redan är registrerade i `__drizzle_migrations` och kör dem atomiskt i ordning utan föregående schema-reconciliation.

### 5. Framtida versionerade migreringar (`0002+`)
1. Ändra `server/db/schema.ts`.
2. Generera migrering: `pnpm db:generate -- --name beskrivning`.
3. Granska genererad SQL i `server/db/migrations/`.
4. Tillämpa lokalt: `pnpm db:migrate` (körs exakt en gång) och verifiera med `pnpm db:check`.

### 6. Återhämtning efter avbruten migrering
- **Versionerade SQL-migreringar (`0000+`):** Varje fil och dess `INSERT INTO "__drizzle_migrations"` körs i samma `libSQL` skrivtransaktion (`client.transaction('write')`). Vid fel rullas hela filen tillbaka atomiskt, `__drizzle_migrations` lämnas orörd och omkörning efter korrigering är säker.
- **Legacy-uppgradering (`--upgrade-legacy`):** All additiv baseline-DDL körs i en egen `client.transaction('write')` och rullas tillbaka vid fel under tabell-, kolumn- eller indexskapande. Även om ett avbrott skett före spårningsregistrering (t.ex. vid misslyckad efterkontroll) förblir `__drizzle_migrations` orörd och omkörning är säkert återupptagningsbar och idempotent.
- **SQLite-begränsning:** Om en framtida migrering kräver tabellåterskapning med `PRAGMA foreign_keys = OFF` utanför transaktion ska den granskas manuellt och återställas från verifierad Turso-backup vid avbrott.

## 4. Produktionsförutsättningar
1. Ta en verifierad Turso-backup.
2. Kör `pnpm db:check-remote` och `node scripts/migrate-database.mjs --remote --dry-run`.
3. Kör explicit bekräftad migrering (`pnpm db:migrate-remote -- --confirm-remote`, eller `--adopt-baseline` / `--upgrade-legacy` beroende på punkt 2) **före** Vercel-deployment.
4. Verifiera med `pnpm db:check-remote` innan deploy.
