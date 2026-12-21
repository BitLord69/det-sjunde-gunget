---
name: gunget-frontend-review
description: >-
  Det 7:e Gunget-specific frontend quality supplement covering the band's three
  visitor perspectives (first-time visitor, music fan, event organiser), visual
  identity preservation, intentional humour, Europe/Stockholm event calendar
  consistency, shared component consumers, and project test commands. Use
  proactively when implementing, modifying, refactoring, polishing, or reviewing
  Det 7:e Gunget UI, shared Vue components, jukebox controls, filters,
  navigation, or date displays.
---

# Det 7:e Gunget Frontend Review (`gunget-frontend-review`)

Project-specific supplement to the global `frontend-quality`, `responsive-testing`, `accessibility-review`, `design-approval`, and `regression-verification` skills. Do not duplicate their generic technical checklists; apply this skill for Det 7:e Gunget's domain, personas, and visual identity.

## When to Use

- Proactively whenever **implementing, modifying, refactoring, polishing, reviewing, or auditing** Det 7:e Gunget's public website, shared Vue components (`TimelineNavigator.vue`, `Hover3DCard.vue`, `SiteHeader.vue`, `GigTicketStub.vue`), jukebox controls, filters, navigation, layouts, or `Europe/Stockholm` date grouping/displays.
- Scale verification proportionally to risk — do not run the full Playwright matrix for minor copy or spacing edits.
- Default communication language for technical reports and reviews is **English** (respect explicit requests for Swedish).
- A requested review is **read-only** unless implementation is explicitly authorized.

## Three Mandatory Visitor Perspectives

Evaluate affected public routes and flows through all three Det 7:e Gunget personas:

### 1. First-Time Visitor
- Immediate understanding of the band's identity and musical genre above the fold.
- Visual first impression across desktop and mobile (including light/dark themes and reading-glasses mode).
- Music discoverability, upcoming gigs visibility, and clear navigation.
- Language accessibility (Swedish/English switching).
- Booking discoverability.
- First-visit cookie consent experience (manageable without blocking essential navigation or core content).

### 2. Music Fan
- Homepage music previews and the Jukebox experience (`/music`).
- Track discovery, direct audio playback, embedded media, and synced/readable lyrics.
- **Primary-vs-fallback playback verification:** Verify that the selected recording actually plays via `Direct Track` (`audioSourceType = 'file'`) with real `currentTime` advancement — never accept synthesised `Blues Preview Groove` fallback as proof that the original MP3 played.
- Playback controls (play/pause, resume after pause, seek, volume/mute, repeat, track completion), vinyl effects, rapid track switching, and broken-resource recovery.
- Separate local journey evidence from external media checks. `pnpm test:media:external` contacts external resources and can write local test artefacts. It requires appropriate authorisation and isolation.
- Accurate external music destinations (actual `href` vs displayed provider label — never label a direct audio file as Spotify/YouTube).
- Photo gallery (`/gallery`), videos (`/videos`), Fan Central corkboard (`/fancentral`), and merchandise discovery.

### 3. Event Organiser
- Booking accessibility and practical contact information (`/contact`).
- Musical repertoire information and live performance material.
- Equipment information, Technical Rider, Stage Plot, and Hospitality info in the EPK (`/epk`).
- Press photographs and Press Kit downloads.
- Booking form usability and direct email access.

## Visual Identity, Humour & Editorial Boundaries

- **Preserve visual identity:** Vintage blues/rock identity, microphone/harmonica imagery, logo/emblem, established typography, brown/black/cream/gold palette, tube-amp/analog controls, textured backgrounds, glow/illumination effects, vinyl/jukebox/coin-credit interactions, audio effects, ticket/polaroid/corkboard styling, reading-glasses mode, light/dark themes, and SV/EN support. Never impose a generic corporate style.
- **Visual approval boundary (via global `design-approval`):** Reorganizing the mobile jukebox or playback controls, redesigning navigation or its breakpoint, redesigning the cookie banner, substantially changing EPK tabs, reorganizing booking/homepage sections, removing visible elements, or changing branding/typography/colours require realistic desktop + mobile previews and explicit approval from Janis before modifying the app.
- **Distinguish implementation defects from editorial decisions:** Do not rewrite jokes, standardize song titles, alter intentional language variations, rewrite CMS-managed content, or treat incomplete editorial copy/missing editorial translations as code bugs. Technical localization failures remain valid engineering defects.

## Project-Owned Verification Commands

See [docs/frontend-quality.md](../../../docs/frontend-quality.md) and [AGENTS.md](../../../AGENTS.md) for accurate test scope and isolation requirements:
- `pnpm test:unit` (includes pure logic regressions such as `tests/unit/timeline-groups.test.mjs` and `tests/unit/jukebox-codes.test.mjs`)
- `pnpm test:responsive` (fast subset by default; set `FULL_VIEWPORT_MATRIX=1` for all 12 viewports + 15 breakpoint widths)
- `pnpm test:a11y` (WCAG 2.2 AA & `@axe-core/playwright` on key flows)
- `pnpm test:journeys` (first-time visitor, music fan, event organiser journeys, plus `timeline-navigation-regression.spec.ts` and `hover3d-interaction.spec.ts`)
- `pnpm test:frontend` (`responsive` + `a11y` + `journeys` on Chromium only)
- `pnpm test:visual` (requires approved PNG baselines in `tests/e2e/visual/`; never auto-regenerate broken baselines)
- **Shared timeline, date & interactive component checklist (Gunget-specific):** Whenever modifying `TimelineNavigator.vue`, `timelineGroups.ts`, `useSmoothScroll.ts`, `Hover3DCard.vue`, `GigTicketStub.vue`, or `SiteHeader.vue`, verify all consumers (`/news`, `/gigs`, `/videos`, `/gallery`, `/epk`, `/music`) across SV/EN, light/dark/reading-glasses modes, `Europe/Stockholm` calendar consistency (year filters, timeline groups, and displayed dates), mixed dated/undated (`Arkiv`/`Archive`) collections, and constrained desktop heights (`1280×600`, `1280×720`) via deterministic local fixtures.
- In read-only mode inspect existing evidence only. Before authorised execution follow AGENTS.md §§3 and 5, including disposable targets and server identity checks. Test rapid changes and delayed responses where relevant.
