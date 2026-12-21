---
name: band-discord-recap
description: >-
  Generates casual, Discord-ready Swedish announcements and status updates
  strictly under 1,900 characters enclosed in a single copyable triple-backtick
  code block for Det 7:e Gunget bandmates. Trigger whenever Janis types "recap"
  (including standalone "recap"), or asks for a recap for the band, a
  Discord-ready summary, or a Swedish band announcement. Do NOT trigger on
  ordinary technical implementation reports, testing results, or architecture
  reviews where Janis did not ask for a recap.
---

# Det 7:e Gunget — Band Discord Recap (`band-discord-recap`)

Creates friendly, concise, Discord-ready Swedish updates written specifically for Det 7:e Gunget bandmates, always wrapped in a single triple-backtick code block for one-click copy/paste into Discord.

## Triggering Conditions

- **Trigger whenever Janis asks for:**
  - Standalone `"recap"` (or `"band recap"`, `"discord recap"`, `"recap för bandet"`, `"sammanfattning till bandet"`, `"Discord-sammanfattning"`)
  - A Swedish band announcement or status update intended for band members
- **Do NOT trigger for:**
  - Ordinary technical implementation reports, testing results, or architecture reviews where Janis did not ask for a recap

## Output Requirements

1. **Always Wrap in One Triple-Backtick Code Block:** Enclose the ENTIRE recap in one single triple-backtick fenced code block (` ```markdown ` or ` ```text `) with no nested code fences so Janis can copy and paste it straight into Discord in one click.
2. **Language & Tone:** Write in **Swedish** with a casual, upbeat, concise tone tailored to bandmates, preserving the band's established humour.
3. **Strict Discord Length:** Keep the entire message inside the code block **strictly under 1,900 characters** so Discord does not convert it into a `message.txt` attachment.
4. **Discord-Compatible Markdown Only:**
   - Use only `#` and `##` headings, `**bold**`, `*italics*`, `-` bullet lists, and numbered lists.
   - **Never** use Markdown tables (`| --- |`), horizontal rules (`---`), local `file:///` links, or unnecessary Git/terminal boilerplate.
   - Wrap any URLs in `<...>` (e.g., `<https://www.sjundegunget.se/music>`) so Discord does not generate oversized embeds.
5. **Required Three-Section Structure:**
   - `# 🎸 Det 7:e Gunget — Nytt på sajten` followed by a 1–2 sentence TL;DR.
   - `## Vad som är nytt / fixat` (3–5 short bullet points focusing on visible improvements).
   - `## Värt att testa` (1–2 quick things for the band to click around and try).
6. **New Ideas Rule:** Never add unsolicited new feature ideas to `band-website-spec_1.md` without explicit approval from Janis.
