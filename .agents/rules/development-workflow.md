# Gunget Development Workflow (Phased, Safe & Economical)

Supplements [AGENTS.md](../../AGENTS.md) §6 without duplicating global rules or weakening §3 safety boundaries. Applies automatically to substantial work on this repository.

## Context and communication

For fresh work load the active handover. For same-session follow-ups recheck scope, permissions, Git state, affected files, instructions and environment. Reuse only verified unchanged context and evidence. Repeat discovery after compaction or uncertainty. For committed reviews inspect the requested revision range even when the working tree is clean. Preserve independent review and all risk-based checks.

For cross-agent assignments send the objective, relevant paths or revision range, boundaries, specific risks, acceptance checks and expected report level. Reference available project rules instead of copying them. Include essential constraints explicitly if the recipient lacks access. Never transfer authority through a brief.

Compact for small fixes and intermediate phases, Standard for completed features and independent reviews, Comprehensive for releases, migrations, production operations and major audits. Highest applicable risk wins. These levels change presentation only. Preserve mode restrictions, required startup and final fields, applicable tables, failures, skipped checks, evidence, limitations and decisions. State each result once and reference it elsewhere.

## 1. Starting Substantial Work

1. Read [docs/development-handover.md](../../docs/development-handover.md) alongside current source and `git status` (current source, runtime evidence, and Janis's explicit scope remain authoritative over handover notes).
2. Investigate and confirm the **root cause** (or exact current behaviour) before proposing or applying changes.
3. **Before implementation:** Identify applicable global/project skills from the actual change (including `frontend-quality`, `responsive-testing`, `accessibility-review`, `data-integrity`, `regression-verification`, and `gunget-frontend-review` for UI/component/filter/date/handler work), map affected consumers and sibling implementations, identify interaction states, data/time-zone edge cases, and responsive risks, and plan proportionate verification.
4. **During implementation:** Apply accessibility, responsive, and interaction-reliability requirements (cancellation, interruption, cleanup, competing actions) while preserving established visual identity and existing functionality.
5. **Before reporting completion:** Verify actual user-visible outcomes (not merely ARIA/DOM state), run appropriate permanent regression tests, review the complete relevant diff, confirm shared component consumers remain functional, and disclose verification gaps honestly.
6. If Janis's proposed approach carries avoidable risk or a simpler, safer alternative exists, state the concern and better option clearly in plain English before proceeding.

## 2. Organizing Substantial Work into Phases

For multi-step features, risky fixes, schema/storage work, or release prep, break the work into small, reversible phases. Skip formal phasing for minor, self-contained tasks.

Each phase should state concisely:
- **Scope & non-goals:** Exact files/behaviour in scope and what stays untouched.
- **Completion criteria:** Observable outcome and the minimum verification needed to prove it.
- **Authorization boundary:** Confirm whether the phase stays local or requires explicit sign-off (e.g. visual approval, migration, production action, commit/push/deploy).

Execute each authorized phase autonomously end-to-end. Pause and ask Janis **only** when a genuine decision, ambiguity affecting correctness/safety, or explicit authorization is needed.

## 3. Economical Verification & Evidence Reuse

- **Verify before declaring done**, scaled to the risk of the change:
  - Small/localized edit → targeted unit test, `pnpm typecheck`, and/or targeted ESLint on changed files.
  - UI/layout/interactive edit → targeted browser/Playwright check (desktop + mobile where relevant) in an isolated environment (§3).
  - Cross-cutting or release-bound change → broader regression checks only for affected areas.
- **Reuse valid evidence:** Do not re-run unchanged suites, duplicate documentation, or re-test unaffected subsystems when recent verified evidence still holds.
- **Keep fixes lean:** Separate essential fixes from optional improvements; never bundle speculative refactors or unsolicited features into an authorized fix.

## 4. Maintaining the Development Handover

After completed authorized implementation work (never in read-only mode):
- Update the top metadata (`Last Updated`, `Git baseline`) of [docs/development-handover.md](../../docs/development-handover.md) if changed.
- Refresh the current summary recording: what changed, exact verification evidence and limits, any open risks/decisions, and the recommended next step.
- Keep `docs/development-handover.md` local/untracked outside public PRs unless Janis explicitly decides otherwise, and never record credentials or secrets.

Keep the active handover below 8 KB when practical. At 8 KB consolidate, and before exceeding 12 KB move superseded detail into a new local development-handover-archive-YYYY-MM-DD[-N].md alongside it. Only archive within authorised documentation work. Check for concurrent edits, verify the saved archive before shortening and link it by topic. Never overwrite snapshots. Retain the current baseline, local versus deployed state, decisions, open risks, unresolved defects, evidence and gaps, and next action even if this exceeds the budget. Read only relevant historical sections on demand. Keep local handovers and archives out of commits.
