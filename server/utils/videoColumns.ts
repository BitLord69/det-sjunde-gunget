import { tursoClient } from '../db/client'

let ensuredVideoColumns = false

export async function ensureVideoTranslationColumns() {
  if (ensuredVideoColumns) return
  try {
    await tursoClient.execute('ALTER TABLE videos ADD COLUMN description_en TEXT')
  } catch { /* Column already exists */ }
  ensuredVideoColumns = true
}
