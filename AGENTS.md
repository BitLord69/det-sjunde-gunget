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
- **Test environment isolation:** Run development and regression tests against an isolated local environment (`TURSO_DATABASE_URL=file:local.db` with `E2E_SKIP_EMAIL=1` and `E2E_SKIP_DISCORD=1`). Never assume `localhost` or `file:local.db` alone guarantees isolation — verify active `.env`/shell targets and do not reuse an unknown dev server whose DB target is unverified.
- **Explicit authorization required:** Never execute `git commit`, `git push`, production deployments, production database migrations, or destructive operations without explicit authorization from Janis.
- **Temporary scripts:** Follow the global temporary script lifecycle (`project-cleanup`). Remove completed one-off seed, repair, diagnostic, and data-processing scripts after verified execution, while preserving versioned Drizzle migrations, migration metadata, and permanent utilities under `scripts/`.
- **Backups & Recovery:** Authoritative project backup profile lives at `C:\ProjectBackups\DetSjundeGunget\backup-profile.json` with standalone recovery documentation at `C:\ProjectBackups\DetSjundeGunget\RESTORE-INSTRUCTIONS.md`. Use `/backup` (full/incremental/status/verify) and `/restore` (`READ_ONLY` default; `--test` for isolated recovery verification). Never store encryption keys or raw `.env` secrets inside the repository or Google Drive, and never auto-delete verified snapshots.

---

## 4. Project-Local Skills & Global Skill Integration

Global skills (`prestanda`, `frontend-quality`, `responsive-testing`, `accessibility-review`, `design-approval`, `regression-verification`, `database-quality`, `data-integrity`, `production-safety`, `project-cleanup`, `code-review`, `release-readiness`, `swedish-recap`) provide the reusable engineering workflows. Project-local skills provide only Det 7:e Gunget-specific extensions:

- **[.agents/skills/gunget-frontend-review/SKILL.md](.agents/skills/gunget-frontend-review/SKILL.md):** Band-specific visitor perspectives (first-time visitor, music fan, event organiser), visual identity/humour boundaries, and local test references.
- **[.agents/skills/band-discord-recap/SKILL.md](.agents/skills/band-discord-recap/SKILL.md):** Casual, Discord-ready Swedish band updates strictly under 1,900 characters — trigger **only** when Janis explicitly requests a band/Discord recap.

### `/prestanda` Project Extension
When `/prestanda` is invoked on Det 7:e Gunget, use the global `prestanda` skill (read-only, **English by default** unless Swedish is explicitly requested) and ensure the audit covers these project-specific areas:
- Nuxt 4 & Vue 3 architecture, SSR/hydration, and custom CMS integrity.
- Drizzle ORM & Turso/libSQL schema, migration, and query safety.
- Vercel deployment, caching, and Blob storage considerations.
- Equal administrator permissions (verify no unauthorized role hierarchy is introduced while all admin endpoints enforce auth).
- Jukebox/vinyl audio lifecycle and playback resource cleanup.
- External integrations (Resend/email, Discord webhooks, Spotify/YouTube links).
- Existing SV/EN multilingual architecture (`@nuxtjs/i18n`).
- Public visitor journeys (via `gunget-frontend-review`) and responsive testing infrastructure.

---

## 5. Verified Testing & Quality Commands

See [docs/frontend-quality.md](docs/frontend-quality.md) for detailed frontend test usage. Exact current command scope (verified against `package.json`, `playwright.config.ts`, and `.github/workflows/ci.yml`):

| Command | Actual Verified Scope |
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
- Local Playwright (`playwright.config.ts`) sets `E2E_SKIP_EMAIL=1` and `E2E_SKIP_DISCORD=1` and `reuseExistingServer: !process.env.CI`, but does **not** force `TURSO_DATABASE_URL=file:local.db` — verify your shell/env before running locally.
- CI runs `validate` (`db:migrate`, `db:check`, `test:unit`, `build`, `test:endpoints`, `typecheck`) and `frontend-regression` (`pnpm test:frontend` on Chromium with `TURSO_DATABASE_URL=file:local.db`); CI does not run `lint`, `FULL_VIEWPORT_MATRIX=1`, or `test:visual`.
