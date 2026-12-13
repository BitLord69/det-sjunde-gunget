# Frontend-kvalitet, Responsivitet & Visuellt Godkännande

Denna guide dokumenterar hur kvalitet, responsivitet, tillgänglighet och visuella ändringar verifieras på **Det 7:e Gunget** utan att äventyra bandets etablerade vintage blues/rock-identitet eller produktionsdata.

## 1. Testmiljö & Säkerhet

- Alla lokala tester körs **uteslutande** mot lokal SQLite (`TURSO_DATABASE_URL=file:local.db`) med `E2E_SKIP_EMAIL=1` och `E2E_SKIP_DISCORD=1`.
- Formulärinlämningar i E2E-tester mockas med `page.route('**/api/contact', ...)` så inga riktiga meddelanden eller databasposter skapas.
- Kör aldrig tunga sviter, formulärtester eller belastningstester mot `https://www.sjundegunget.se/`.

## 2. Obligatorisk Viewport-matris

Definierad i `tests/e2e/helpers/viewport-matrix.ts`:

- **Mobil porträtt:** `320×568`, `360×800`, `375×812`, `390×844`, `430×932`
- **Mobil landskap:** `844×390`
- **Surfplatta / mellanbredd:** `768×1024`, `1024×768`
- **Desktop:** `1280×720`, `1366×768`, `1440×900`, `1920×1080`
- **Tailwind-brytpunkter:** `639/640/641`, `767/768/769`, `1023/1024/1025`, `1279/1280/1281`, `1535/1536/1537`

## 3. Kommandon

| Kommando | Omfattning |
| :--- | :--- |
| `pnpm test:unit` | Enhetstester (DB, API-cache, auth, jukebox-ljudmotor, musiklänkar m.m.) |
| `pnpm test:responsive` | Dokument-overflow (`MOB-02`), mobiljukebox (`MOB-01`) och desktop-nav (`NAV-01`) |
| `FULL_VIEWPORT_MATRIX=1 pnpm test:responsive` | Kör samtliga 12 obligatoriska viewports + alla brytpunktsgränser |
| `pnpm test:a11y` | Bokningsformulär (`BOOK-02`), nyhetskarusell (`A11Y-01`), musiklänkar (`MUSIC-01`) + `@axe-core/playwright` |
| `pnpm test:journeys` | Besökarresor (förstagångsbesökare, musikfan, eventarrangör) på desktop & mobil |
| `pnpm test:visual` | Visuell skärmdumpsregression (3 nyckelkomponenter) mot godkända PNG-baslinjer (körs ej i CI; kräver att godkända baslinjer genererats) |
| `pnpm test:frontend` | Kör `responsive`, `a11y` och `journeys` samlat på Chromium (snabbmatris om ej `FULL_VIEWPORT_MATRIX=1`) |
| `pnpm test:release` | Kör `test:unit` + `typecheck` + `public` + `responsive` + `a11y` + `journeys` (aktiverar ej automatiskt `FULL_VIEWPORT_MATRIX=1`, `lint`, `build`, `visual` eller `admin`) |

## 4. Hantering av visuella baslinjer (`test:visual`)

- Regenerera **aldrig** skärmdumpsbaslinjer automatiskt bara för att ett test misslyckas.
- Etablera aldrig trasiga layouter som baslinje.
- När en legitim, godkänd designändring gjorts: granska diffen visuellt och uppdatera sedan med `pnpm exec playwright test --project=visual --update-snapshots`.

## 5. Visuellt godkännande (Design Approval)

Se den globala `design-approval`-skillen, [.agents/skills/gunget-frontend-review/SKILL.md](../.agents/skills/gunget-frontend-review/SKILL.md) och [AGENTS.md](../AGENTS.md):
- Mindre tekniska korrigeringar (labels, `href`-klassning, overflow, `inert` på klonade slides) får genomföras direkt när designen bevaras.
- Större visuella eller strukturella ändringar kräver isolerad förhandsvisning (desktop + mobil) och explicit godkännande från Janis innan implementering.
