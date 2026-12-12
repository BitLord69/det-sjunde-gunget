# Project Rules & Communication Guidelines

## Mandatory Response & Summary Protocol
1. **Always Swedish:** All communications, status updates, and session recaps must be in Swedish.
2. **Discord-Ready Recap Format:** Whenever a recap, summary, or status update is requested for Discord/bandet, write it in Swedish, keep the entire response strictly under **1,900 characters** (so Discord doesn't turn it into `message.txt`), use ONLY Discord-supported Markdown (`#`, `##`, `**bold**`, `*italics*`, `-` bullets, numbered lists), NEVER use tables (`| --- |`), horizontal rules (`---`), `file:///...` links, git/terminal boilerplate, or a code block around the whole post, wrap any URLs in `<...>`, keep the tone casual, upbeat, and concise for bandmates, and structure it into 3 short sections (`# 🎸 Det 7:e Gunget — Nytt på sajten` + TL;DR, `## Vad som är nytt / fixat`, `## Värt att testa`). (Only use a ```` ```markdown ... ``` ```` wrapper if the user explicitly asks for a raw Markdown file/codeblock.)
3. **New Ideas Policy:** New ideas must always be presented in a dedicated section and explicitly require user approval ("OK") before being added to `band-website-spec_1.md`.
4. **Continuous Help Page Synchronization:** Whenever functionality, admin routes, settings, or workflows are added, modified, moved, or removed, the band manual on the help page ([app/pages/admin/help.vue](file:///c:/Vue%20projects/DetSjundeGunget/app/pages/admin/help.vue)) MUST always be updated in the same step.
5. **Explicit Git Push Only:** NEVER commit or push to git automatically. Only execute `git commit` or `git push` when the user explicitly requests it (e.g. "pusha till git", "push it").
6. **/prestanda Command Integration:** Whenever the user invokes `/prestanda` or asks for a performance, architecture, security, or quality check, follow the `prestanda` skill protocol to conduct a thorough four-pillar audit (Modularity, Code Quality, Security, Performance) and present the results in a copyable markdown codeblock without making any code modifications prior to explicit user approval.
7. **Always Assume Production Environment:** Always assume that tests, uploads, behaviors, and user reports refer to the live production environment (Vercel) unless the user explicitly states otherwise.

## Temporary and One-Off Script Lifecycle
Temporary scripts created for a specific one-time operation MUST be removed from the active project after successful execution and verification of their intended result.

This includes:
- One-off database seed scripts
- Temporary content population scripts
- One-off data correction scripts
- Completed data backfills
- Temporary administrative maintenance scripts
- One-off bulk updates
- Temporary conversion scripts
- Temporary diagnostic scripts created for a specific investigation

When creating a temporary script:
1. Clearly identify it as temporary.
2. Keep it separate from permanent operational utilities.
3. Document its specific purpose.
4. Avoid adding permanent package commands unless required.
5. Respect existing authorization requirements before execution.
6. Verify that execution completed successfully.
7. Verify that the intended result was achieved.
8. Remove the temporary script after successful verification.
9. Remove associated temporary package commands.
10. Remove obsolete imports and references.
11. Confirm cleanup in the final implementation report.

Safety & retention rules:
- Do NOT automatically delete a script following failed execution, partial execution, or an unverified result.
- If execution requires a future production operation, retain the script until that operation has been explicitly authorized, completed, and verified, or until it is superseded by a supported permanent mechanism.
- A requirement to clean up temporary scripts does not itself authorize production execution.
- Do NOT treat the following as disposable temporary scripts: required version-controlled database migrations, migration journals, migration snapshots, supported database management utilities, backup and recovery utilities, repeatable automated test fixtures, recurring synchronization jobs, or permanent administrative tooling.
- Do NOT retain obsolete temporary scripts merely for historical reference (Git history preserves committed history).
- NEVER delete application data, database files, backups, or media assets as part of temporary script cleanup.
- The final report for every relevant future assignment MUST state whether temporary scripts were created, executed, verified, removed, or intentionally retained.


