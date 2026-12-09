---
name: swedish-recap
description: Generates clean, Discord-ready Swedish session recaps for bandmates. Trigger whenever the user asks for a recap, summary, sammanfattning, genomgång, or status update.
---

# Swedish Recap & Summary Skill

## Instructions
When the user asks for a recap, summary, sammanfattning, or status update:

1. **Language & Tone:** Always write in **Swedish**, keeping the tone casual, upbeat, and concise — written for bandmates rather than developers (no git/terminal command boilerplate or `file:///` links).
2. **Discord-ready Length:** Keep the entire response **strictly under 1,900 characters** so Discord does not convert it into a `message.txt` attachment.
3. **Strict Discord Markdown Rules:**
   - Use ONLY Discord-supported Markdown: `#` and `##` headings, `**bold**`, `*italics*`, `-` bullet lists, and numbered lists.
   - NEVER use Markdown tables (`| --- |`), horizontal rules (`---`), or code blocks around the whole post (unless the user explicitly asks for a raw codeblock).
   - Wrap any URLs in `<...>` (e.g. `<https://sjundegunget.se/gallery>`) so Discord doesn't generate huge link embeds.
4. **Structure (3 short sections):**
   - `# 🎸 Det 7:e Gunget — Nytt på sajten` + a 1–2 sentence TL;DR of what changed.
   - `## Vad som är nytt / fixat` (3–5 short bullet points highlighting visible improvements).
   - `## Värt att testa` (1–2 quick things for the band to click around and test).
5. **Idea Handling:** Never automatically write new ideas into `band-website-spec_1.md` until the user has explicitly OK'd them in the conversation.
