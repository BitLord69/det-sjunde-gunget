export interface TranslationResult {
  text: string
  engine: 'gemini' | 'mymemory'
}

export interface TranslateOptions {
  apiKey?: string
  fetchFn?: typeof fetch
  logger?: Pick<Console, 'warn' | 'error'>
  geminiTimeoutMs?: number
  fallbackTimeoutMs?: number
}

const MAX_SOURCE_TEXT_LENGTH = 10_000
const MYMEMORY_MAX_QUERY_LENGTH = 500
const GEMINI_CANDIDATE_MODELS = ['gemini-3.8-flash', 'gemini-flash-latest', 'gemini-3.5-flash']

function sanitizeErrorLabel(err: unknown): string {
  if (err instanceof Error) {
    return err.name || 'Error'
  }
  return 'UnknownError'
}

function stripSurroundingQuotes(text: string): string {
  return text.replace(/^["'“”](.*)["'“”]$/s, '$1').trim()
}

export class TranslationInputError extends Error {
  statusCode = 400
  constructor(message: string) {
    super(message)
    this.name = 'TranslationInputError'
  }
}

export class TranslationProviderError extends Error {
  statusCode = 502
  constructor(message: string) {
    super(message)
    this.name = 'TranslationProviderError'
  }
}

/**
 * Translates Swedish CMS text to English using Google Gemini (API key passed via
 * `x-goog-api-key` header, never in the URL) with MyMemory GET fallback for short texts
 * when Gemini is unavailable. Logs never include source text, URLs, or credentials.
 */
export async function translateSwedishToEnglish(
  rawText: unknown,
  options: TranslateOptions = {},
): Promise<TranslationResult> {
  const sourceText = typeof rawText === 'string' ? rawText.trim() : ''
  if (!sourceText) {
    throw new TranslationInputError('Ingen text angavs för översättning.')
  }
  if (sourceText.length > MAX_SOURCE_TEXT_LENGTH) {
    throw new TranslationInputError(
      `Texten är för lång för automatisk översättning (max ${MAX_SOURCE_TEXT_LENGTH} tecken).`,
    )
  }

  const fetchFn = options.fetchFn ?? fetch
  const logger = options.logger ?? console
  const geminiTimeoutMs = options.geminiTimeoutMs ?? 10_000
  const fallbackTimeoutMs = options.fallbackTimeoutMs ?? 8_000
  const apiKey = (options.apiKey || '').trim()

  // 1. Primary provider: Google Gemini via POST + x-goog-api-key header (never query string)
  if (apiKey) {
    for (const model of GEMINI_CANDIDATE_MODELS) {
      try {
        const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`
        const res = await fetchFn(geminiUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  {
                    text: `Du är en musikalisk översättare för det svenska bluesrockbandet "Det 7:e Gunget".
Översätt följande svenska text till naturlig, idiomatiskt träffsäker engelska (amerikansk engelska).
Behåll bandnamnet "Det 7:e Gunget" och musikalisk terminologi.
Svara ENDAST med den översatta texten, inga citattecken, introduktioner eller förklaringar.

Text:
"""
${sourceText}
"""`,
                  },
                ],
              },
            ],
            generationConfig: {
              temperature: 0.2,
            },
          }),
          signal: AbortSignal.timeout(geminiTimeoutMs),
        })

        if (res.ok) {
          const data = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
          }
          const candidate = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim()
          if (candidate) {
            return { text: stripSurroundingQuotes(candidate), engine: 'gemini' }
          }
        } else {
          logger.warn(`[Translate] Gemini (${model}) returned HTTP ${res.status}`)
        }
      } catch (gErr) {
        logger.warn(`[Translate] Gemini (${model}) failed: ${sanitizeErrorLabel(gErr)}`)
      }
    }
  }

  // 2. Fallback provider: MyMemory Translate API (supports GET only; limit to <= 500 chars)
  if (sourceText.length <= MYMEMORY_MAX_QUERY_LENGTH) {
    try {
      const memoryUrl = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(sourceText)}&langpair=sv|en`
      const res = await fetchFn(memoryUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(fallbackTimeoutMs),
      })
      if (res.ok) {
        const data = (await res.json()) as {
          responseData?: { translatedText?: string }
        }
        const translated = data?.responseData?.translatedText
        if (translated && typeof translated === 'string' && translated.trim()) {
          return { text: stripSurroundingQuotes(translated), engine: 'mymemory' }
        }
      } else {
        logger.warn(`[Translate] MyMemory returned HTTP ${res.status}`)
      }
    } catch (mErr) {
      logger.error(`[Translate] MyMemory fallback failed: ${sanitizeErrorLabel(mErr)}`)
    }
  } else {
    logger.warn('[Translate] Skipped MyMemory fallback because source text exceeds 500 characters')
  }

  throw new TranslationProviderError(
    'Kunde inte översätta texten just nu. Befintlig text har lämnats oförändrad — försök igen eller skriv in manuellt.',
  )
}
