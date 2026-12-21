# Det 7:e Gunget — Project Instructions (`AGENTS.md`)

Project-specific business rules, visual identity requirements, safety boundaries, and verification guidance for **Det 7:e Gunget** (Nuxt 4 / Vue 3 / Drizzle / Turso / Vercel). Reusable software engineering procedures live in global Antigravity configuration (`GEMINI.md` and global skills); this file defines what is unique and essential to Det 7:e Gunget so any developer or agent can work safely in this repository.

---

## 1. Communication & Language Policy

- **Default agent communication:** Communicate with Janis in **English** by default for technical conversations, implementation reports, technical reviews, progress updates, recommendations, testing results, architecture discussions, approval requests, and questions.
- **Explicit requests:** Respect explicit requests for Swedish or another language. Ordinary requests for a summary or status update must **not** automatically trigger Swedish output.
- **Preserve Swedish where established:** Keep Swedish for existing website content, Swedish localization (`sv`), Swedish admin UI copy, the Swedish CMS band manual (`app/pages/admin/help.vue`), band-facing communications, Discord-ready band summaries (`band-discord-recap`), and explicitly requested Swedish deliverables.
- **Multilingual integrity:** Preserve existing Swedish/English functionality; never translate existing application content or source code unsolicited.

---

## 2. Project-Specific Business Rules

### 2.1 Visual Identity (Mandatory Preservation)
Preserve Det 7:e Gunget's established visual identity — never impose a generic corporate aesthetic:
- Vintage blues and rock identity, microphone and harmonica imagery, logo and emblem.
- Established typography and brown, black, cream, and gold colour palette.
- Tube-amplifier-inspired controls, analog equipment styling, textured backgrounds, and glow/illumination effects.
- Vinyl record presentation, jukebox concept, coin and credit interactions, vinyl introduction, and existing audio effects.
- Ticket presentation, polaroid photography, Fan Central corkboard, reading-glasses mode, light and dark themes, and SV/EN language support.

### 2.2 Humour & Editorial Independence
The band's humour and personality are intentional. Never automatically:
- Rewrite jokes, standardize song titles, or alter intentional language variations.
- Rewrite CMS-managed content or replace editorial decisions with generated copy.
- Criticize incomplete editorial material during technical reviews or treat missing editorial translations as code defects.
- *Note:* Technical localization failures (broken i18n keys, missing UI strings, broken locale routing) remain valid engineering defects.

### 2.3 Equal Administrator Permissions (Project-Specific)
- All authenticated band administrators (Janis, Bosse, Marcus, Jonas) are **strictly equal**.
- Administrative role labels are descriptive metadata only.
- **Never** introduce super administrators, administrator hierarchies, role-based access restrictions, permission matrices, or different permissions based on authentication provider.
- Preserve existing administrator authentication and account safeguards.

### 2.4 Visual Approval Boundary
- Apply the global `design-approval` skill for any significant visual or structural change: reorganizing the mobile jukebox or playback controls, redesigning navigation or its breakpoint, redesigning the cookie banner, substantially changing EPK tabs, reorganizing booking/homepage sections, removing visible elements, or changing branding, typography, or colours.
- Require realistic desktop and mobile previews and **explicit approval from Janis** before modifying the real application.
- Minor technical corrections that preserve the intended design (label associations, link provider labels, accidental clipping/overflow fixes, ARIA/keyboard fixes) may proceed within an authorized task.

### 2.5 Band Manual Synchronization
- Whenever administrative functionality, settings, routes, or workflows are added, changed, moved, or removed, update the integrated Swedish CMS band manual in `app/pages/admin/help.vue` in the same step.
- Do **not** update `app/pages/admin/help.vue` merely because internal agent instructions or skills changed.

### 2.6 New Ideas Policy
- Present unsolicited feature ideas in a dedicated separate section.
- Never add new ideas automatically to `band-website-spec_1.md` or application code without explicit approval from Janis.

---

## 3. Production, Git & Temporary Script Safety

- **Production context:** Assume reported website problems concern the live production site (`https://www.sjundegunget.se/`, deployed on Vercel) unless Janis explicitly states otherwise.
- **No implicit production authorization:** A production issue report never authorizes production writes, test form submissions, database changes, migrations, file uploads, or deployments.
- **Test isolation:** For authorised local E2E use a verified disposable SQLite file, dedicated media root and isolated server. Confirm effective `TURSO_DATABASE_URL`, `E2E_MEDIA_ROOT`, `E2E_LOCAL_STORAGE=1`, `E2E_SKIP_EMAIL=1`, `E2E_SKIP_DISCORD=1`, `E2E_SKIP_SOCIAL=1` and `E2E_MOCK_AI=1`. Verify outbound isolation independently. Never infer safety from localhost or a file name. Skip unsafe execution and report the gap.
- **Explicit authorization required:** Never execute `git commit`, `git push`, production deployments, production database migrations, or destructive operations without explicit authorization from Janis.
- **Temporary scripts:** Follow the global temporary script lifecycle (`project-cleanup`). Remove completed one-off seed, repair, diagnostic, and data-processing scripts after verified execution, while preserving versioned Drizzle migrations, migration metadata, and permanent utilities under `scripts/`.
- **Backups & Recovery:** Authoritative project backup profile lives at `C:\ProjectBackups\DetSjundeGunget\backup-profile.json` with standalone recovery documentation at `C:\ProjectBackups\DetSjundeGunget\RESTORE-INSTRUCTIONS.md`. Use `/backup` (full/incremental/status/verify) and `/restore` (`READ_ONLY` default; `--test` for isolated recovery verification). Never store encryption keys or raw `.env` secrets inside the repository or Google Drive, and never auto-delete verified snapshots.
- **Development Continuity:** Active project handover lives at [docs/development-handover.md](docs/development-handover.md). Discover and read it alongside `AGENTS.md` at the start of substantial fresh conversations (continuity evidence only; current source, verified runtime evidence, and explicit user scope remain authoritative; update only during authorized `IMPLEMENTATION` work where doc edits are permitted).

- **Database work:** Read [the migration rule](.agents/rules/database-migrations.md) first. Never automatically target Turso Cloud. Local migrations are writes.
- **Evidence:** In read-only mode inspect existing evidence only. Commands below describe coverage, not permission to run tests. After authorised corrections verify final changes, reconcile requirements and then finalise permitted documentation and handover.

---

## 4. Project-Local Skills & Global Skill Integration

Read applicable [development workflow](.agents/rules/development-workflow.md), [language](.agents/rules/language-and-summaries.md), [changelog](.agents/rules/changelog-format.md) and [migration](.agents/rules/database-migrations.md) rules alongside this file. Flag conflicts and preserve the stricter safety boundary. Historical instructions and saved tool permissions confer no current authority.

Use global workflows and relevant specialists on demand (Core §§5.2, 10.6). Apply `frontend-quality`, `responsive-testing`, `accessibility-review`, `data-integrity`, `regression-verification`, and `gunget-frontend-review` **proactively while implementing, modifying, or refactoring** interactive UI, shared Vue components, composables, event handlers, filters, navigation, scrolling, layouts, or `Europe/Stockholm` calendar/date logic — not only during dedicated review requests (scale proportionally to risk). Trace endpoint errors to the client with `api-error-handling`, interrupted saves and competing edits with `operation-reliability`, and actual SDK/provider behaviour with `integration-contracts`. Inherit the active scope and mode. Local extensions follow.

- **[.agents/skills/gunget-frontend-review/SKILL.md](.agents/skills/gunget-frontend-review/SKILL.md):** Band-specific visitor perspectives (first-time visitor, music fan, event organiser), visual identity/humour boundaries, `Europe/Stockholm` event calendar consistency, shared component consumer checks, and local test references.
- **[.agents/skills/band-discord-recap/SKILL.md](.agents/skills/band-discord-recap/SKILL.md):** Casual, Discord-ready Swedish band updates strictly under 1,900 characters wrapped in one single copyable triple-backtick code block — trigger whenever Janis types `"recap"` or requests a band/Discord recap.

### `/prestanda` Project Extension
When `/prestanda` is invoked on Det 7:e Gunget, use the global `prestanda` skill (read-only, **English by default** unless Swedish is explicitly requested) and ensure the audit covers these project-specific areas:
- Nuxt 4 & Vue 3 architecture, SSR/hydration, and custom CMS integrity.
- Drizzle ORM & Turso/libSQL schema, migration, and query safety.
- Vercel deployment, caching, and Blob storage considerations.
- Equal administrator permissions (verify equal access and appropriate authentication for each route, including signed provider callbacks separately from admin sessions).
- Jukebox/vinyl audio lifecycle and playback resource cleanup.
- External integrations (Brevo email, Discord webhooks, Spotify/YouTube links).
- Existing SV/EN multilingual architecture (`@nuxtjs/i18n`).
- Public visitor journeys (via `gunget-frontend-review`) and responsive testing infrastructure.

---

## 5. Testing and quality command reference

See [docs/frontend-quality.md](docs/frontend-quality.md) for detailed frontend test usage. Check scope before execution against `package.json`, `playwright.config.ts`, and `.github/workflows/ci.yml`:

| Command | Configured scope |
| :--- | :--- |
| `pnpm test:unit` | Node test runner unit & DB regression tests (`tests/unit/*.test.mjs`) |
| `pnpm test:responsive` | Playwright Chromium (`tests/e2e/responsive`) using `FAST_VIEWPORTS` (6 viewports on 6 routes + 12 SV routes at `390×844` & `1366×768` + 10 breakpoint widths). Set `FULL_VIEWPORT_MATRIX=1` for all 12 mandatory viewports and all 15 breakpoint widths (`639`–`1537 px`). |
| `pnpm test:a11y` | Playwright Chromium (`tests/e2e/accessibility`) with `@axe-core/playwright` + keyboard/form/carousel checks |
| `pnpm test:journeys` | Playwright Chromium (`tests/e2e/journeys`) for first-time visitor, music fan, and event organiser |
| `pnpm test:visual` | Playwright Chromium (`tests/e2e/visual`) for 3 key component snapshots; requires approved PNG baselines (not run in CI) |
| `pnpm test:frontend` | Runs `responsive` + `a11y` + `journeys` (Chromium only, fast viewport subset unless `FULL_VIEWPORT_MATRIX=1`) |
| `pnpm test:release` | Runs `test:unit`, `typecheck`, and Playwright `public` + `responsive` + `a11y` + `journeys` (does **not** enable `FULL_VIEWPORT_MATRIX=1`, and does **not** run `lint`, `build`, `visual`, or `admin`) |
| `pnpm typecheck` | `nuxt typecheck` (runs in CI `validate` job) |
| `pnpm lint` | `eslint .` (local check; not currently run in CI) |
| `pnpm build` | `nuxt build` (runs in CI `validate` job) |

**Current test-suite limitations to disclose honestly:**
- Playwright is configured for **Desktop Chrome (Chromium) only** (no Firefox or WebKit projects configured).
- For a Playwright-managed local server, `playwright.config.ts` checks the file URL and supplies the flags in §3. It can reuse a running server outside CI. Verify that process independently. `TEST_BASE_URL` (even a loopback address) or `--live` skips managed startup and its local database guard. Never direct write-capable tests at production.
- CI runs `validate` (`db:migrate`, `db:check`, `test:unit`, `build`, `test:endpoints`, `typecheck`) and `frontend-regression` (`pnpm test:frontend` on Chromium with `TURSO_DATABASE_URL=file:local.db`); CI does not run `lint`, `FULL_VIEWPORT_MATRIX=1`, or `test:visual`.

---

## 6. Permanent Development Workflow (Safe & Economical)

Apply these defaults in every conversation on this repository (see [.agents/rules/development-workflow.md](.agents/rules/development-workflow.md) for phase structure and handover maintenance):

- **Continuity:** Read [docs/development-handover.md](docs/development-handover.md) before substantial work and update it concisely after completed authorized work. Keep current state at the top without bloating historical sections.
- **Root cause first:** Investigate and establish the actual root cause before editing code or config.
- **Small, focused, reversible changes:** Prefer minimal, reversible edits that preserve existing functionality, content, visual identity (§2), and SV/EN multilingual support (§1).
- **Safety boundaries:** Enforce §3 and global safety rules without exception — never perform destructive operations, production writes, migrations, commits, pushes, or deployments without Janis's explicit authorization; use isolated disposable fixtures for destructive testing; never expose credentials; follow the existing backup and recovery procedures.
- **Economical execution & verification:** Verify completed work before declaring success, reusing existing verified evidence and running targeted checks proportional to the change. Avoid unnecessary refactoring, speculative improvements, excessive documentation, and repeated testing.
- **Phased substantial work:** Organize substantial work into manageable phases with explicit scope and clear completion criteria before implementing.
- **Autonomy & judgement:** Work autonomously within the authorized scope and ask Janis only when a genuine decision or explicit authorization is required. Distinguish essential fixes from optional improvements, explain significant decisions and risks in plain English, keep routine communication concise, and challenge Janis's suggestions respectfully whenever there is a safer or better solution.
