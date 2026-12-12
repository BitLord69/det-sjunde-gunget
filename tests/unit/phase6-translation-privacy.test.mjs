import test from 'node:test'
import assert from 'node:assert/strict'
import {
  translateSwedishToEnglish,
  TranslationInputError,
  TranslationProviderError,
} from '../../server/utils/translationService.ts'

test('PRIVACY-01: Gemini passes API key in x-goog-api-key header, NEVER in URL', async () => {
  const captured = []
  const result = await translateSwedishToEnglish('Åska över Ängelholm\nRad 2!', {
    apiKey: 'SECRET-KEY-12345',
    fetchFn: async (url, init) => {
      captured.push({ url: String(url), init })
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '"Thunder over Ängelholm\nLine 2!"' }] } }],
        }),
        { status: 200 },
      )
    },
  })

  assert.equal(result.engine, 'gemini')
  assert.equal(result.text, 'Thunder over Ängelholm\nLine 2!')
  assert.equal(captured.length, 1)
  assert.ok(!captured[0].url.includes('SECRET-KEY-12345'), 'API key must never appear in request URL')
  assert.ok(!captured[0].url.includes('key='), 'Query parameter key= must not be used')
  assert.equal(captured[0].init.headers['x-goog-api-key'], 'SECRET-KEY-12345')
})

test('PRIVACY-01: falls back to MyMemory when Gemini fails, and logs NEVER leak source text or API key', async () => {
  const logs = []
  const logger = {
    warn: (msg) => logs.push(String(msg)),
    error: (msg) => logs.push(String(msg)),
  }
  const secretSource = 'Hemlig opublicerad nyhet om sommarturnén'
  const secretKey = 'SUPER-SECRET-GEMINI-KEY'

  const result = await translateSwedishToEnglish(secretSource, {
    apiKey: secretKey,
    logger,
    fetchFn: async (url) => {
      const u = String(url)
      if (u.includes('generativelanguage.googleapis.com')) {
        throw new Error(`fetch failed for ${u} with ${secretKey}`)
      }
      return new Response(
        JSON.stringify({ responseData: { translatedText: 'Secret unpublished news about the summer tour' } }),
        { status: 200 },
      )
    },
  })

  assert.equal(result.engine, 'mymemory')
  assert.equal(result.text, 'Secret unpublished news about the summer tour')
  for (const line of logs) {
    assert.ok(!line.includes(secretKey), 'Logs must never contain API key')
    assert.ok(!line.includes(secretSource), 'Logs must never contain source text')
  }
})

test('PRIVACY-01: throws 400 on empty input and 502 when both providers fail', async () => {
  const silentLogger = { warn() {}, error() {} }

  await assert.rejects(
    () => translateSwedishToEnglish('   ', { logger: silentLogger }),
    (err) => err instanceof TranslationInputError && err.statusCode === 400,
  )

  await assert.rejects(
    () =>
      translateSwedishToEnglish('Hej världen', {
        apiKey: 'k',
        logger: silentLogger,
        fetchFn: async () => new Response('Unavailable', { status: 503 }),
      }),
    (err) => err instanceof TranslationProviderError && err.statusCode === 502,
  )
})
