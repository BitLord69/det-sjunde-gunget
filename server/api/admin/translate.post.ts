import { eq } from 'drizzle-orm'
import { db } from '../../db/client'
import { siteSettings } from '../../db/schema'
import { requireAdminAuth } from '../../utils/auth'
import {
  translateSwedishToEnglish,
  TranslationInputError,
  TranslationProviderError,
} from '../../utils/translationService'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)

  const body = (await readBody(event)) as Record<string, unknown>

  // Resolve Gemini API key strictly server-side (site_settings first, then env)
  let apiKey = ''
  try {
    const setting = await db
      .select()
      .from(siteSettings)
      .where(eq(siteSettings.key, 'gemini_api_key'))
      .get()
    if (setting?.value && setting.value.trim().length > 0) {
      apiKey = setting.value.trim()
    }
  } catch {
    // Fall back to environment variable if DB lookup fails
  }

  if (!apiKey) {
    apiKey =
      process.env.GEMINI_API_KEY ||
      process.env.GOOGLE_GENAI_API_KEY ||
      process.env.GOOGLE_API_KEY ||
      ''
  }

  try {
    const result = await translateSwedishToEnglish(body?.text, { apiKey })
    return { success: true, text: result.text, engine: result.engine }
  } catch (err: unknown) {
    if (err instanceof TranslationInputError) {
      throw createError({
        statusCode: err.statusCode,
        statusMessage: 'Bad Request',
        message: err.message,
      })
    }
    if (err instanceof TranslationProviderError) {
      throw createError({
        statusCode: err.statusCode,
        statusMessage: 'Translation Failed',
        message: err.message,
      })
    }
    throw err
  }
})
