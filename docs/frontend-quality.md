# Frontend-kvalitet, Responsivitet & Visuellt Godkännande

Denna guide dokumenterar hur kvalitet, responsivitet, tillgänglighet och visuella ändringar verifieras på **Det 7:e Gunget** utan att äventyra bandets etablerade vintage blues/rock-identitet eller produktionsdata.

## 1. Testmiljö & Säkerhet

- Kör lokala E2E-tester endast med tillstånd, en verifierad engångsdatabas i SQLite och en separat mediekatalog. Kontrollera serverns faktiska `TURSO_DATABASE_URL`, `E2E_MEDIA_ROOT`, `E2E_LOCAL_STORAGE=1`, `E2E_SKIP_EMAIL=1`, `E2E_SKIP_DISCORD=1`, `E2E_SKIP_SOCIAL=1` och `E2E_MOCK_AI=1`. En befintlig `local.db` kan innehålla värdefulla data.
- När Playwright hanterar servern kontrollerar konfigurationen att databasadressen börjar med `file:`. Ange alltid en verifierad engångsdatabas explicit. Utan inställning används fortfarande `file:local.db`. Playwright startar som standard en egen server. Utanför CI kan en separat verifierad testserver återanvändas med `PLAYWRIGHT_REUSE_SERVER=1`. Med `TEST_BASE_URL` eller `--live` hoppas både serverstarten och den lokala databaskontrollen över, även för en lokal adress.
- Verifiera att externa anrop är isolerade innan testet startar. Vid en ren läsgranskning får du bara granska befintliga testresultat och kod. Testkörningar kan skriva lokala filer.
- Formulärinlämningar i publika E2E-tester mockas med `page.route('**/api/contact', ...)` så inga riktiga meddelanden eller databasposter skapas.
- Autentiserade CMS-tester (`pnpm test:ui:admin`) körs via `scripts/run-isolated-admin-e2e.mjs` mot en färsk engångsdatabas, egen `E2E_MEDIA_ROOT`, isolerade externa flaggor och en körningsspecifik autentiseringsfil (`admin-auth.json`) inuti en tillfällig arbetskatalog (rör aldrig `local.db` eller delad `playwright/.auth/admin.json`). Kör hela adminsviten med `pnpm test:ui:admin` eller en riktad specifikation med t.ex. `pnpm test:ui:admin tests/e2e/admin/scheduled-jobs.spec.ts`.
- Kör aldrig tunga sviter, formulärtester eller belastningstester mot `https://www.sjundegunget.se/`. Endast strikt läsbara (read-only) verifieringar är tillåtna mot produktion.

## 2. Obligatorisk Viewport-matris

Definierad i `tests/e2e/helpers/viewport-matrix.ts`:

- **Effektiv smal bredd (emulerad konventionell rullist):** `305px` (emulerar `320px` viewport minus ~15px rullist i headless Chromium som använder overlay-rullister)
- **Mobil porträtt:** `320×568`, `360×800`, `375×812`, `390×844`, `430×932`
- **Mobil landskap:** `568×320`, `844×390`
- **Surfplatta / mellanbredd:** `768×1024`, `1024×768`
- **Desktop:** `1280×720`, `1366×768`, `1440×900`, `1920×1080`
- **Tailwind-brytpunkter & kortkolumn-brytpunkter:** `639/640/641`, `767/768/769`, `1023/1024/1025`, `1279/1280/1281`, `1535/1536/1537`

Responsiva hjälpfunktioner i `tests/e2e/helpers/layout-assertions.ts` verifierar fyra nivåer: (1) dokumentnivå-passning inkl. effektiv rullistsbredd, (2) komponentnivå-klippning över samtliga renderade kort i upprepade samlingar (`assertCollectionControlsFit`), (3) klickbarhet/hit-testing utan skymning (`assertControlHitTestable`), och (4) faktiskt användarutfall.

## 3. Kommandon

| Kommando | Omfattning |
| :--- | :--- |
| `pnpm test:unit` | Enhetstester (DB, API-cache, auth, jukebox-ljudmotor, musiklänkar m.m.) |
| `pnpm test:responsive` | Dokument-overflow (`MOB-02`), smal mobilheader (`NEW-02`), EPK-pressfotokort (`NEW-01`), mobiljukebox (`MOB-01`) och desktop-nav (`NAV-01`) |
| `FULL_VIEWPORT_MATRIX=1 pnpm test:responsive` | Kör samtliga obligatoriska viewports + `305px` effektiv bredd + alla brytpunktsgränser & EPK-bredder |
| `pnpm test:a11y` | Bokningsformulär (`BOOK-02`), bokningssnabbknappsfokus (`NEW-03`), nyhetskarusell (`A11Y-01`), musiklänkar (`MUSIC-01`) + `@axe-core/playwright` |
| `pnpm test:journeys` | Besökarresor (förstagångsbesökare, musikfan med deterministiska lokala MP3-fixturer, eventarrangör) + komplett deterministisk jukebox-ljudregression på desktop, mobil & surfplatta |
| `pnpm test:media:external` | Separat godkänd extern läskontroll (kan skapa lokala testfiler) mot konfigurerade ljud-URL:er i `/api/songs` (hålls separat så externa lagringsfel aldrig döljs av deterministiska tester) |
| `pnpm test:ui:admin` | Isolerad autentiserad CMS-verifiering via `scripts/run-isolated-admin-e2e.mjs` (full adminsvit som standard, eller riktad spec via `pnpm test:ui:admin <spec>`; egen engångsdatabas, mediekatalog och per-körning auth-fil) |
| `pnpm test:visual` | Visuell skärmdumpsregression (3 nyckelkomponenter) mot godkända PNG-baslinjer (körs ej i CI; kräver manuellt granskade & godkända baslinjer) |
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

## Fas 4G.1 – stabila besökarresor

- Vänta på att Nuxt har hydratiserat sidan med `waitForHydration(page)`. Synliga knappar i serverns HTML kan ännu sakna händelsehanterare. Kontrollera hjälpfunktionen vid uppgradering av Vue eller Nuxt. Bokningsknappen ska vara inaktiv före montering.
- Använd `openFixtureJukebox` efter att ljudfixturerna har installerats. Klientnavigering från Bandet gör att Playwright kan svara på `/api/songs` med fyra låtar. B1 och B2 används för riktade ljudfel. Bara testet med en saknad inspelning lägger till C1. Direktbesök på musiksidan använder serverns katalog.
- Kör hela NEW-02 vid 305 px. I fas 4G avbröts kontrollen vid låttexterna innan den nådde integritetssidan. Kontrollera även att låtindexet fungerar med tom katalog.
