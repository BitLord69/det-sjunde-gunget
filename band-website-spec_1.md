# Det 7:e Gunget — Website Specification

## 1. Overview

A full website for **Det 7:e Gunget** ("The Seventh Groove"), a four-piece blues/rock band (all members over 50), performing a mix of covers and original material. Tone: **bluesy, fun, humoristic, modern** — not a stiff "serious blues bar" cliché, but warm, characterful, and easy to navigate.

## 2. Tech Stack

- **Framework:** Nuxt 4 (Vue 3, Composition API)
- **Package manager:** pnpm
- **Styling:** Tailwind CSS + DaisyUI
- **Icons:** `@nuxt/icon` + `@iconify-json/tabler` (Tabler Icons via unified `<Icon name="tabler:..." />` & shared `<SectionArrow>` / `<IconMapPin>`)
- **Image optimization:** `@nuxt/image` — handles resizing/optimization for the photo galleries (relevant since one of the band members is a keen photographer, so real high-res photos are likely)
- **Linting & Testing:** ESLint + Prettier, plus Playwright E2E UI test suites (`public` and `admin`) with `E2E_SKIP_EMAIL=1` dry-run protection for transactional emails
- **Database:** Turso (libSQL/SQLite, edge-hosted)
- **ORM:** Drizzle ORM (schema definitions + migrations for Turso)
- **CMS:** Custom-built lightweight admin (Nuxt server routes + Drizzle + Turso + BetterAuth — see §5)
- **Social Media Publishing:** Yes/No switch in admin CRUD to automatically cross-post announcements to Facebook and Instagram, with automatic Sharp JPEG proxy (`/api/social/ig-image`) converting `.webp`/`.png` uploads to JPEG for Instagram API compatibility
- **File/image storage:** Vercel Blob
- **Email:** Brevo (transactional email for contact form + fan mailing list)
- **Analytics:** Vercel Web Analytics (free within Hobby-tier limits, no cookie banner required — privacy-friendly by default)
- **Hosting/Deploy:** Vercel — reusing the existing auto-deploy setup from your other project

## 3. Sections / Pages

| Page | Purpose | Content Source |
|---|---|---|
| **Home** | First impression — compact band photo/logo hero, swipeable News Hero carousel (latest 5 posts), upcoming gig spotlight (single unified card when empty), jukebox, band, gallery, fan central, merch, booking; all sections share unified `<SectionHeader>` spacing & Tabler CTAs | CMS |
| **News (`/news`)** | Band news & updates — staggered single-post-per-row alternating left/right chronological timeline, pagination/infinite scroll (12 posts/page), hash deep-linking from home hero, Google Photos-style desktop timeline scrubber & two-tier mobile Year/Month pills, clickable lightbox | CMS |
| **About/Bio** | Band story, scrollable/swipeable DaisyUI carousel band gallery with lightbox browsing, member bios/photos, humor allowed here | CMS |
| **Music/Songs** | Embedded Spotify/Bandcamp/YouTube players for tracks (covers + originals) — no self-hosted audio, sidesteps mechanical licensing concerns for covers | CMS + external embeds |
| **Gigs/Tour Dates** | List of upcoming (and optionally past) shows: date, venue, city, ticket link | CMS |
| **Photos/Gallery** | Live shots, band photos, maybe fan-submitted | CMS |
| **Videos** | YouTube/Vimeo embeds — live clips, music videos | CMS + external embeds |
| **Merch** | Showcase items, links out to existing online shop (no checkout on this site) | CMS or hardcoded list |
| **Fan Central** | Playful gallery — photos of fans (the human kind, and the literal spinny-air kind), leans into the band's humor | CMS |
| **Contact** | Booking inquiries, socials, contact form, newsletter signup | CMS (basic info) + form |

## 4. Design Direction

- **Vibe:** Bluesy + fun + humoristic + modern
- **Logo:** Circular vintage badge — distressed cream/tan lettering on black, ornate flourishes, harmonica (Blues Harp) and Shure 55 mic illustrated within the badge. This sets the visual anchor for the whole site.
- **Color palette:** Black + cream/tan/gold as the core pairing (pulled from the logo), with room for a warm accent (amber/rust) for CTAs and highlights
- **Texture:** Subtle distressed/grain texture (echoing the logo) balanced against clean modern layout and typography — vintage accents, not a full vintage pastiche
- **Typography:** Heading font: **Arvo** (via Google Fonts / `@nuxt/fonts`), paired with **Inter** for body text. Implement the heading font as a CSS variable (e.g. `--font-heading`) or a single Tailwind theme token, rather than hardcoding the font name across components — makes it a one-line swap later if the pairing doesn't stick once applied to the real layout.
- **Logo usage:** Full circular badge reserved for spots with room to breathe — hero section, footer, favicon/app icon (simplified/cropped for very small sizes if needed). Nav bar uses a **text wordmark** in Alfa Slab One instead of a shrunk badge — the badge's flourishes and fine details (harmonica, "Blues Harp" text) don't hold up at nav-bar scale.
- **Motion:** mixed approach — subtle by default (gentle fades, hover states) with punchier, noticeable transitions reserved for moments that reinforce the fun/humoristic tone (e.g. Fan Central page, playful microcopy reveals, maybe a hero entrance animation). Not applied uniformly everywhere.
- **Dark/light mode:** DaisyUI's built-in theme switching. Defaults to the visitor's system preference (`prefers-color-scheme`) on first visit; if they manually toggle it, that choice overrides the system preference and is stored in a cookie. Both themes derived from the same black/cream/gold palette, tuned for WCAG AA contrast in each mode.
- **Mobile navigation:** bottom tab bar (thumb-friendly, always visible) rather than a hamburger menu — fits a site people browse one-handed at a gig. Likely tabs: Home, Gigs, Music, More (overflow menu for the remaining pages) to keep the bar from overcrowding.
- Room for personality: playful microcopy, self-aware humor about "four guys over 50" fits naturally with this vintage-badge aesthetic
- Fully responsive — assume a chunk of traffic comes from mobile (fans checking gig dates on the go)
- DaisyUI theme: build a **custom DaisyUI theme** using the black/cream/gold palette from the logo, rather than a stock theme

## 5. Content Management

All four band members need to add/edit content (gigs, photos, bio, news) **without touching code**.

**Approach:** Custom-built lightweight CMS, since Turso is the database of choice:
- **Data layer:** Turso (libSQL) holds tables for gigs, bio/members, gallery images, videos, news/posts, merch links
- **ORM:** Drizzle ORM defines the schema (`drizzle-orm/libsql`), handles migrations (`drizzle-kit`), and gives type-safe queries throughout the server routes
- **API layer:** Nuxt server routes (`server/api/*`) handle CRUD operations against Turso via Drizzle
- **Admin UI:** Custom `/admin` control room (Nuxt pages, DaisyUI forms/tables) behind authentication with a responsive Priority+ (`Mer ▾`) overflow navbar (no horizontal scrollbar), contextual help tooltips, and dirty-form navigation guards where any of the 4 members can log in and add/edit/delete content
- **News Admin (`/admin/news`):** Full CRUD for news posts with Draft / Published / Scheduled (`⏰ Schemalagd` future `publishedAt`) states, 1-click SV → EN AI translation, direct Vercel Blob/local image upload + gallery picker, and social sharing (with premature auto-posting blocked for future scheduled posts)
- **Social Media Cross-Posting Switch:** When creating or editing gigs, news posts, songs, or gallery items in the admin dashboard, provide a **Yes/No switch** ("Post automatically to Facebook & Instagram"). When enabled, the publish action prepares and dispatches the post to the band's connected Facebook Page and Instagram accounts.
- **Auth:** BetterAuth (using its Drizzle adapter against the same Turso DB) — handles login/session for the 4 band members via **email/password**. Social login providers (Google, GitHub, Facebook) configured as well for admin convenience, and to lay groundwork for potential future fan-facing accounts. Fan login/accounts are **not** in scope for v1, but the schema and auth setup should not preclude adding it later.
- **Image storage:** Vercel Blob holds actual photo/video files, referenced by URL in the DB

Public-facing pages fetch from the same Turso DB (via Drizzle) using server routes — no separate CMS service, one deploy target (Vercel), one data source, type-safe end to end.

## 6. Functional Requirements

- **Gigs list**: sortable by date, auto-hide/archive past shows (or move to a "past shows" tab)
- **Music player**: embedded Spotify/Bandcamp/YouTube players per track (no self-hosted audio) — sidesteps mechanical licensing questions that come with hosting cover recordings directly
- **Video embeds**: standard YouTube embeds (not the privacy-enhanced `nocookie` domain), which means a **cookie consent banner** is required site-wide before the embed's cookies are set (see §7)
- **Photo gallery**: grid layout, lightbox on click
- **Fan Central**: separate gallery in the same style as Photos, but scoped to the "fans" joke (human fans at shows + literal electric/air fans) — same underlying gallery component and data model as Photos/Gallery, just a distinct category/tag so it can render as its own page
- **Merch**: simple card grid linking out to existing shop — no cart/checkout needed
- **Contact form**: simple form (name, email, message) — submits to a Nuxt server route, stores in Turso, and sends a notification via Brevo (transactional email)
- **Newsletter signup**: standalone form (separate from the contact form), fans subscribe with just an email; subscriptions sync to a Brevo list for future gig/release announcements. Every campaign email includes a Brevo-managed unsubscribe link (Brevo handles this natively — no custom build needed), and the unsubscribe should also update the subscriber's status in the local Turso table so admin views stay in sync.
  - **Placement**: lives in the site footer (persistent, on every page) as the primary spot, plus contextual blurb placements on relevant pages — e.g. Music page ("Don't want to miss new music? Subscribe"), possibly Gigs page too. Same underlying form component, different surrounding copy per placement.
- **Admin access**: CMS handles this — all 4 members get login access to add/edit content
- **Past gigs**: same gigs table as upcoming shows, filtered by date — no separate archive system needed
- **Spam protection**: contact form and newsletter signup are public and bot-exposed, so both get a honeypot field (invisible field bots fill in, humans don't — cheap, no extra dependency) plus optional escalation to Cloudflare Turnstile if spam becomes an actual problem post-launch. Start simple, add Turnstile only if needed.

## 7. SEO & Cookie Consent

- **Domain & Canonical URLs**: `site.url` and `i18n.baseUrl` configured to `https://det7egunget.se` for fully qualified canonical URLs and search engine discovery.
- **Multilingual SEO & Meta Tags**: Dynamic `useSeoMeta()` across all public pages (`/`, `/gigs`, `/music`, `/lyrics`, `/contact`, `/privacy`), with localized titles, descriptions, and Open Graph share previews for both Swedish and English (`hreflang` linking).
- **Structured Data (Schema.org / JSON-LD)**:
  - `MusicGroup` schema on home page featuring band members (Janis, Marcus, Bosse, Jonas), founding location (Ängelholm, Skåne), genres (Blues, Blues Rock, Rock 'n' Roll), and social media profiles.
  - `MusicEvent` schema for upcoming concerts on `/gigs` and the landing page, enabling Google Rich Results / Event Snippets with dates, venue addresses, and ticket offers.
- **Sitemap & Robots**:
  - `sitemap.xml` automatically generated by `@nuxtjs/sitemap`, excluding `/admin/**` and `/api/**`.
  - `robots.txt` powered by `@nuxtjs/robots`, explicitly disallowing crawler access to `/admin` and `/api`.
- Semantic HTML structure and reasonable heading hierarchy throughout, which also helps accessibility
- **Favicon:** placeholder set generated by resizing the full logo (favicon.ico, 16/32/48px, apple-touch-icon 180px, PWA icons 192/512px) — lives in `public/` per Nuxt convention.
- **Cookie consent banner:** required because standard YouTube embeds set cookies on page load. Gated until consent is given. Accompanying **privacy policy page** covers cookies, contact form, and newsletter handling.

## 8. Internationalization (i18n)

Primary language is **Swedish** (the band is Swedish, name is Swedish), with **English** as a secondary language to be added — not necessarily at v1 launch, but the architecture must support it from day one to avoid a rework.

- **Library:** `@nuxtjs/i18n` (the standard Nuxt i18n module) — handles UI string translation, locale routing (`/en/...` prefix or domain-based), and locale switching out of the box
- **UI strings:** all static UI text (nav labels, buttons, form labels, microcopy) goes through the i18n system from the start, even though only `sv` ships initially — never hardcode Swedish strings directly in components
- **CMS content:** dynamic content (bio text, gig descriptions, news posts) is trickier — the database schema should account for this early. Recommended approach: locale-suffixed columns or a separate `translations` table keyed by content ID + locale, rather than retrofitting it later. Content can be Swedish-only at first (empty/fallback English), but the schema shape should already support multiple locales per record.
- **Default behavior:** site defaults to Swedish; English becomes available once the admin team decides to translate content (English UI strings can exist without English content, falling back to Swedish where content isn't yet translated)

## 9. Open Decisions

- [ ] Actual domain name / DNS setup on Vercel (confirmed you already own one)

## 10. Resolved Decisions (for reference)

- **Newsletter form**: standalone, not bundled into Contact. Footer placement site-wide, plus contextual blurbs on relevant pages (Music, possibly Gigs). Unsubscribe handled via Brevo's built-in link, synced back to the local subscriber record.
- **Social Media Workflow**: Built via Social Hashtags Manager with category tagging, active toggles, post-level chip selectors and 1-click clipboard post copy.
- **Jukebox & Title Strips Ordering**: Authentically sequenced A-side (A1..An originals) and B-side (B1..Bn covers) with 1's strictly on left and 2's on right in 2-column grid and sequential keypad.
- **Setlist Export & Stage Sheet Print**: 1-click plain text file (.txt) download for band setlists (both site-wide and per-gig) and high-contrast vintage `@media print` stage print layout (A4 format with Det 7:e Gunget logo and large clear song titles ready to print and tape to stage monitors).
- **Rehearsal Room Archive & Voice Memo Recorder ("Riff & Idea Bank")**: Mobile-first audio memo recorder in `/admin/ideas` equipped with Web Audio API live VU-meter / frequency canvas visualizer, 30s target timer, tap-tempo calculator, musical key selector, playback speed modulation (0.75x slow-down for learning riffs), song linkage, and Turso DB backing.
- **Calendar Integration**: 1-click Google Calendar event generation and standard iCalendar (.ics) download on gig cards and ticket stubs.
- **Blues Harp Easter Egg**: Interactive Chicago blues harmonica bend lick & visual animation on landing page logo click using Web Audio API synthesis.
- **OAuth credentials & Social Login**: Multi-provider authentication with Google, GitHub, and Facebook OAuth 2.0. Band members can connect/disconnect external accounts and edit their personal email/profile safely inside "Min profil".
- **Password Reset Flow**: Self-service "Glömt lösenord?" on login page with secure 1-hour token dispatched via transactional email (Brevo) and `/admin/reset-password` setup.
- **Social Media Mock Mode**: Admin toggle switch under `/admin/settings` backed by dynamic `siteSettings.social_mock_mode` DB state, allowing simulated cross-posting without spamming live Facebook/Instagram pages.
- **Default theme**: matches visitor's system preference (`prefers-color-scheme`) on first visit; manual toggle overrides and persists via cookie.
- **Stage Rider, Press Kit (EPK) & Promoter Resources**: Dedicated promoter & venue page at `/epk` with dynamic CMS-managed 300 DPI press photos (`gallery_items.is_epk`), downloadable organizer documents & print-ready poster templates (PDF) managed via `/admin/gallery`, 1-click **Complete Press Kit (.zip)** bundle download (`/api/epk/zip`), high-res vector/badge logos, 1-click copyable short/long press bios, visual 4-musician stage plot (Janis, Marcus, Bosse, Jonas with monitors and 230V power points), 13-channel input patch list, hospitality rider, 1-click `.txt` plain text export, and ink-friendly black-and-white `@media print` A4 layout. Accessible discreetly via site footer and booking page (`/contact`).
- **Custom Branded 404 & Error Page (`app/error.vue`)**: Retro tube amplifier aesthetics with amber glowing numerals in the band's signature header font (**Arvo**), bilingual badge (`★ DET 7:e GUNGET • FALSK TON DETEKTERAD ★` / `★ DET 7:e GUNGET • FALSE NOTE DETECTED ★` with dynamic preserved lowercase `7:e`), humorous blues narrative, and quick-recovery navigation actions.
- **Universal Location Pin Iconography (`IconMapPin.vue`)**: Replaced location needle emojis with a dedicated vector GPS/map pin across booking forms, ticket stubs, venue addresses, and admin inbox modals while keeping physical bulletin board pushpins (`📌`) intact on noticeboards.
- **Modular Social Sharing Composable (`useSocialSharePost.ts`)**: Unified generator for formatted social announcements (Facebook/Instagram) across Gigs Admin and the Social Broadcast modal.
- **Security & Performance Hardening**: Centralized backend rate limiting utility (`server/utils/rateLimit.ts`) enforcing IP-based frequency caps across public and auth endpoints (`/api/contact`, `/api/fan-central/upload`, `/api/newsletter`, `/api/auth/login`, `/api/auth/forgot-password`), strict MIME-type whitelisting and 10 MB payload limits on public fan uploads, HTTP Cache-Control headers on public endpoints (`/api/gigs`, `/api/songs`, `/api/merch`), and `<NuxtImg>` WebP optimization for vinyl record sleeves.
- **Automated CI & Endpoint Regression Guard (`test:endpoints`, Pre-commit Hook & GitHub Actions)**: Full automated test validation (`scripts/test-all-endpoints.mjs` & `scripts/test-all-ui.mjs`) covering 100% of save and update endpoints across all band models, content forms, and settings. Integrated into GitHub Actions CI pipeline (`.github/workflows/ci.yml`) and local Git pre-commit hooks (`.githooks/pre-commit`), preventing regressions and broken admin save operations prior to code commits or deployments.
- **Official Video Gallery & YouTube Sync (`/videos` & `/admin/videos`)**: Dedicated public video gallery at `/videos` featuring band live performances and music videos behind privacy-safe cookie consent. Admin management module at `/admin/videos` with automated daily synchronization via YouTube channel RSS feed & Vercel Cron, manual sync button, oEmbed metadata resolution, and 1-click social media cross-posting with hashtags.
- **7"-Single Cover Studio & Dynamic Typography Compositing (`/admin/songs`)**: Vintage vinyl single cover generation studio for songs. Whether uploading a custom photo, selecting from the band's official photoshoot library, or generating AI artwork via Google Gemini, the engine automatically stamps the band name ('DET 7:e GUNGET') and song title with authentic 70s typography. Features 5 distinct layout templates (Classic Top/Bottom, Diagonal Retro Sash, Blue Note Sidebar Column, Vintage Poster Frame, Center Vinyl Badge), 7 record label color themes (Sonet Gold, Chess Crimson, Stax Amber, Blue Note Navy, Vintage Sepia, Harvest Green, Mono Deluxe), authentic circular vinyl sleeve ringwear and cardboard distressing, photo color grading filters, and a 1-click '🎲 Slumpa stil' instant randomizer button for fast variety.
- **Synchronized Teleprompter Lyrics (LRC Format) & Tap-To-Sync Studio (`/music` & `/admin/songs`)**: Real-time synchronized lyrics for the public Jukebox using standard LRC timestamp format (`[mm:ss.xx]`). Replaces linear mathematically calculated scrolling with accurate line-by-line karaoke tracking: dynamically detects song intro phases (`🎸 INTRO SPELAS •••`), highlights active lyrics with glowing amber focus, detects instrumental solo breaks, smoothly auto-scrolls to center active lines, and allows visitors to click on any lyric line to jump/seek audio playback directly to that timestamp. Songs without timestamps fall back to comfortable manual scrolling without premature advancement. Includes two admin creation tools: **Tap-To-Sync Studio** (an interactive spacebar/click studio player in `/admin/songs` allowing band members to tap in real-time with the music, insert solo breaks, and undo stamps) and **AI-Sync with Google Gemini** (`/api/admin/songs/sync-lyrics-ai`) for automated timestamp generation. Clean lyrics stripping in `/lyrics` preserves pristine reading in the stage binder songbook.
- **Live Gig Countdown Banner (`GigCountdownBanner.vue`)**: Real-time ticking tube-amp / neon countdown display calculating days, hours, minutes, and seconds until the next confirmed live performance. Prominently placed on the home page and `/gigs`, equipped with venue location details, ticket status links, and a humorous fallback blues state when no upcoming concerts are scheduled.
- **Batch Image Upload & Multi-file Ingestion (`/admin/gallery` & `AdminBatchUploadModal.vue`)**: High-throughput multi-photo upload pipeline allowing band members and photographers to select or drag-and-drop multiple images simultaneously (`<input multiple>`). Features modular component architecture, live image dimension & 300 DPI print-readiness detection, per-item and global progress tracking, bulk category tagging, and automatic creation of gallery database records in Turso.
- **Vintage Gig Poster Studio, Officiell Affischlagring & 24h Story Broadcasting (`GigPosterModal.vue`, `gigs.poster_url`)**: Retro 60s/70s konsertaffischstudio i 5 stilar — inklusive bandets rengjorda originalmall **Retro Sunburst (Originalmall)** (`/media/brand/poster_template_retro_mics.webp`) med solstrålar, stadssiluett, rund vinyl/munspelslogga och hörnmikrofoner (samt 1-klicks nedladdning av den rena mallen helt utan text), utöver Sonet, Chess, Sun och Neon — i 3 format (Affisch 3:4, Story 9:16, Kvadrat 1:1). Inkluderar bildväljare (bandets 7 officiella photoshoot-foton, sajtgalleri, Gemini AI-genererad konsertscen med 5 klassiska bluesmiljöer eller bandlikhet, egen filuppladdning eller ren typografi), bildfilter (Sepia, Svartvitt, Tematonad Duotone, Naturlig) och millimeterprecis vertikal typografi. Ger administratörer möjlighet att klicka **💾 Spara som officiell affisch** som laddar upp renderingen i full A4-upplösning till Vercel Blob och sparar i kolumnen `gigs.poster_url`. Sparade affischer visas automatiskt med en framträdande guldbiljettsknapp och fullskärmslightbox på startsidans gig-kort (`GigCard.vue`) och i Biljettluckan (`GigTicketStub.vue`). Inkluderar även **Direct 24h Story Broadcasting** (`/api/admin/social/broadcast`) till Facebook & Instagram Stories samt lokal PNG-nedladdning.
- **Förstaparts Besöksstatistik, Bandtelemetri & Arrangörsradar (`/admin/analytics`, `analytics_events`)**: Egen, 100 % GDPR-säker och adblock-resistent förstapartsanalysmotor som enbart spårar besök och interaktioner på sajtens publika sidor (exkluderar automatiskt `/admin/**`, inloggade administratörer via `admin_session` samt sökmotorbotar/crawlers). Använder daglig roterande anonymiserad hash (`SHA-256`) utan kakkrav samt Vercels geo-headers (`x-vercel-ip-country`, `x-vercel-ip-city`). Spårar både klassisk webbtrafik (sidvisningar, unika besökare, live-publik senaste 5 min, toppsidor, städer/länder, trafikkällor/referrers, kampanjlänkar `?ref=poster|fb|ig|qr`, enheter, OS, webbläsare och språk `sv`/`en`) och bandspecifika händelser: Jukebox-spelningar, synkad låttext/teleprompter-visningar, biljettklick, kalenderexporter (`.ics`/Google), affischvisningar, merch-klick, videospelningar, Blues Harp-påskägg samt **Arrangörsradar** för nedladdningar av Presskit (`.zip`), Tech Rider (`.txt`/PDF) och kopiering av presstext på `/epk` med tidsstämpel och stad. Presenteras i kontrollrummet under `/admin/analytics` med tidsfilter (Idag, 7d, 30d, 90d, All tid), VU-inspirerade KPI-kort, interaktiv trafikgraf med utmärkta gig-datum (🎸), topplistor, Jukebox-topp och kampanjlänksgenerator.

## 11. Future Considerations & Ideas Backlog

> **Status Note:** All entries in this section are **deferred, awaiting investigation/assets, or under editorial consideration only**. They are explicitly separated from currently approved implementation work and must not be scaffolded, partially implemented, or given public placeholders without separate approval.

- **Public Band Statistics ("Det 7:e Gunget i siffror") — FUTURE (Deferred):**
  - A public *"Det 7:e Gunget i siffror"* section styled as vintage studio equipment with mechanical counters.
  - **Potential statistics (automatically calculated wherever possible):** Number of completed gigs, unique venues and cities, repertoire size, published recordings, published photographs and videos, and other appropriate database-derived milestones.
  - **Status:** Deferred until the band's accumulated history makes this sufficiently interesting.
- **Interactive Gig History Map ("På vägarna med Det 7:e Gunget") — FUTURE (Deferred):**
  - Expands the earlier Sweden Tour Map proposal into a vintage interactive map of the band's touring history.
  - **Potential functionality:** Brass markers for previous gigs, illuminated markers for upcoming gigs, year filtering, venue history, mileage counter, associated photographs/videos/posters/setlists, optional fullscreen mode, automatic population from approved gig records, and carefully verified location data.
  - **Status:** Deferred until sufficient geographical gig history exists.
- **Det 7:e Gunget Radio — FUTURE (Deferred):**
  - A dedicated vintage valve-radio listening experience.
  - **Potential functionality:** Illuminated frequency scale, mechanical tuning controls, randomized playback of eligible recordings, continuous listening, now-playing information, optional recorded band introductions and anecdotes, and appropriate playback rights and provider compatibility.
  - **Status:** Deferred until the music catalogue is sufficiently extensive.
- **Audience Song Requests ("Fan Song Request Box / Request a Song for the Next Gig") — FUTURE (Deferred):**
  - Expands the earlier Fan Song Request Box proposal on `/music` or `/gigs`.
  - **Potential functionality:** Request songs from the existing repertoire, voting before selected gigs, QR codes for live events, administrative moderation, most-requested songs ("Fan Favorite Request!" indicator in admin setlist building), optional live request mode, anti-spam and abuse prevention, and no mandatory visitor account.
  - **Status:** Deferred until the band wishes to introduce live audience interaction.
- **Individual Song Stories and Credits — UNDER CONSIDERATION (Not Approved):**
  - Undecided concept requiring further editorial consideration — **not** approved functionality.
  - **Potential functionality:** The story behind each original recording, musicians and instruments, recording location, production credits, lyrics, associated photographs, streaming destinations, and shareable individual song pages.
- **Band Member Hover Gallery — AWAITING PHOTOGRAPHS (Deferred):**
  - Multiple photographs per band member using an appropriately customized Hover Gallery.
  - **Status:** Deferred until suitable high-quality live photographs are available.
- **Spotify Statistics — AWAITING INVESTIGATION (Deferred):**
  - Potential official or authorized Spotify stream-count integration.
  - **Open questions & fallback:** Awaiting information about DistroKid, Spotify for Artists access, recording identifiers, and available statistics exports, with a possible CSV import fallback. Do not assume the standard Spotify Web API supplies stream counts.
- **CMS Content Translation Pass:** Fill in the English fields in `/admin/band` (now with full `_en` fields for role, favorite chord, weakness, coffee consumption, gear & bio), `/admin/videos`, and `/admin/gallery`.
- **Fan Community / Guestbook ("Guestbook / Blues Log")**: Lightweight guestbook where fans can leave messages or gig reviews with moderation support.
- **Interactive Retro Blues Soundboard ("Stompbox / Groove-o-Meter")**: Interactive vintage blues stompbox pedal (styled after a road-worn *Blues Driver* / *Tube Screamer* metal box with patina, chrome footswitch, and glowing jewel LED).
  - **Audio & Features:** Triggers short harmonica bends/licks, slide guitar riffs, classic rehearsal oneliners (*"One, two... wait, what key are we in again?"*) and crowd cheers via the Web Audio API. Interactive knobs (*"Mojo"*, *"Old-timer Factor 0–100"*, *"Reverb/Basement"*) to modulate tone and drive in real time.
  - **Placement & Layout:** Can be implemented either as a fully visible interactive widget on *Fan Central* or in the site footer, or as an interactive discovery easter egg sliding into view when visitors click a subtle guitar jack cable or vintage amplifier graphic.
- **Spotify / Apple Music Setlist Playlist Sync**: 1-click link to listen to the band's live setlist directly on streaming platforms.
- **Native Mobile Admin App (iOS & Android via Capacitor)**: Packaging the Nuxt 4 `/admin` suite (which already ships an installable online PWA) into a native mobile app for band members.
  - **Key Features:** Lock-screen push notifications for incoming booking inquiries (APNs & FCM), Face ID / Touch ID biometric authentication, native background audio capture for Riff & Idea Bank, and haptic feedback.
  - **Licensing & Costs:** Capacitor is 100% free and open-source (MIT license).
  - **Deployment Paths:**
    - *Android:* Free ($0) via direct `.apk` sideloading, or $25 one-time fee on Google Play.
    - *iOS:* Requires an Apple Developer account ($99/year) for internal distribution via TestFlight or App Store (built via Xcode on macOS).
- **Fan accounts/login**: not needed now, but auth is being set up (BetterAuth + social providers) in a way that supports adding fan-facing accounts later without a rework
- **Forum**: a fan/community forum is a planned future feature — not built in v1, but worth a small "coming soon" teaser somewhere on the site (e.g. Fan Central or Contact) to gauge interest.

## 12. Content Status

- **Ready:** Bio text, photoshoot band images, news hero & `/news` timeline, Fan Central (`/fancentral`), setlist repertoire, lyrics & chords, Spreadshirt shop link, social links, Playwright E2E UI test suites.
- **Pending Config:** Facebook/GitHub OAuth Production env vars & Instagram Business Page linking in Meta/Vercel.


