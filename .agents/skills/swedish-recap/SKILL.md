---
name: swedish-recap
description: Generates clean, well-formatted Swedish session recaps, outstanding task lists, and idea reviews inside raw copyable markdown codeblocks. Trigger whenever the user asks for a recap, summary, sammanfattning, genomgång, or status update.
---

# Swedish Recap & Summary Skill

## Instructions
When the user asks for a recap, summary, sammanfattning, status update, or review of ideas:

1. **Language:** Always write the response in **Swedish**.
2. **Discord-friendly Length (Default):** Keep recaps concise, non-technical (aimed at band members), and **strictly under 1,900 characters** so they paste cleanly into Discord as formatted Markdown without turning into a `message.txt` file (unless the user explicitly asks for a full detailed/technical recap).
3. **Format:** Output the entire recap within a single fenced codeblock with the language identifier `markdown`:
   ````markdown
   # 🎸 Sessionssammanfattning — Det 7:e Gunget

   ## 1. Genomfört arbete
   ...

   ## 2. Kvarstående uppgifter (To-Do)
   ...

   ## 3. Nya idéer (Kräver godkännande innan dokumentation)
   ...
   ````
4. **Idea Handling:** Never automatically write new ideas into `band-website-spec_1.md` until the user has explicitly OK'd them in the conversation.
