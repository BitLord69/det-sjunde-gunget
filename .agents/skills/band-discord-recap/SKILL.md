---
name: band-discord-recap
description: >-
  Generates casual, Discord-ready Swedish announcements and status updates
  strictly under 1,900 characters for Det 7:e Gunget bandmates. Trigger ONLY
  when Janis explicitly requests a recap for the band, a Discord-ready summary,
  a Swedish band announcement, or a status update intended for band members.
  Do NOT trigger on ordinary technical summaries, implementation reports,
  testing results, architecture reviews, or general English development chats.
---

# Det 7:e Gunget — Band Discord Recap (`band-discord-recap`)

Creates friendly, concise, Discord-ready Swedish updates written specifically for Det 7:e Gunget bandmates.

## Triggering Conditions

- **Trigger ONLY when Janis explicitly asks for:**
  - A recap for the band ("recap för bandet", "sammanfattning till bandet")
  - A Discord-ready summary ("Discord-sammanfattning", "Discord recap")
  - A Swedish band announcement or status update intended for band members
- **Do NOT trigger for:**
  - Ordinary technical summaries or coding-agent implementation reports
  - General project status questions, testing results, or architecture reviews
  - Ordinary English development conversations

## Output Requirements

1. **Language & Tone:** Write in **Swedish** with a casual, upbeat, concise tone tailored to bandmates, preserving the band's established humour.
2. **Strict Discord Length:** Keep the entire message **strictly under 1,900 characters** so Discord does not convert it into a `message.txt` attachment.
3. **Discord-Compatible Markdown Only:**
   - Use only `#` and `##` headings, `**bold**`, `*italics*`, `-` bullet lists, and numbered lists.
   - **Never** use Markdown tables (`| --- |`), horizontal rules (`---`), local `file:///` links, or unnecessary Git/terminal boilerplate.
   - Wrap any URLs in `<...>` (e.g., `<https://www.sjundegunget.se/music>`) so Discord does not generate oversized embeds.
   - Do **not** wrap the entire message in a code block unless Janis explicitly asks for raw copyable Markdown.
4. **Required Three-Section Structure:**
   - `# 🎸 Det 7:e Gunget — Nytt på sajten` followed by a 1–2 sentence TL;DR.
   - `## Vad som är nytt / fixat` (3–5 short bullet points focusing on visible improvements).
   - `## Värt att testa` (1–2 quick things for the band to click around and try).
5. **New Ideas Rule:** Never add unsolicited new feature ideas to `band-website-spec_1.md` without explicit approval from Janis.
