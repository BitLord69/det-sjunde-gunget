# Databasmigreringar

Se den auktoritativa databasdokumentationen i [`server/db/README.md`](../README.md) för samtliga 6 databaslägen, baseline-gräns (`0000`–`0001`), `pnpm db:generate`, `pnpm db:migrate`, `--adopt-baseline`, `--upgrade-legacy` och återhämtning.

## Filer i denna mapp
- `0000_futuristic_iron_monger.sql` — Historisk initial Drizzle-migrering (11 grundtabeller).
- `0001_consolidate_schema_hardening.sql` — Äkta `drizzle-kit generate`-migrering som etablerar baseline med alla 28 tabeller och 9 explicita index.
- `meta/_journal.json`, `meta/0000_snapshot.json`, `meta/0001_snapshot.json` — Auktoritativ Drizzle-journal och snapshots (`0001_snapshot.json` definierar den exakta historiska baseline-gränsen).
