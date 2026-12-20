import { requireAdminAuth } from '../../../utils/auth'
import { generateAiStudioImage } from '../../../utils/aiImageStudio'
import {
  ImageIntegrityError,
  buildTemporaryPreviewDataUrl,
  encodeVerifiedImageBuffer,
} from '../../../utils/imageIntegrity'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  const rawTitle = typeof body?.title === 'string' ? body.title.trim() : ''
  const rawBody = typeof body?.body === 'string' ? body.body.trim() : ''
  const customHint = typeof body?.customHint === 'string' ? body.customHint.trim() : ''
  const includeBand = Boolean(body?.includeBand)

  // Strip URLs so the image model does not attempt to render text/links
  const cleanBody = rawBody
    .replace(/https?:\/\/[^\s]+/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 450)

  const storyContext = [rawTitle, cleanBody, customHint].filter(Boolean).join('. ')
  const fallbackTheme = '1970s Swedish blues-rock band rehearsal room, glowing vintage tube amplifiers, harmonica, electric guitar, vinyl records and warm amber stage mood'
  const subject = storyContext || fallbackTheme

  const prompt = includeBand
    ? `Atmospheric landscape 35mm analog photograph inspired by this blues-rock band news story: "${subject}". STRICT REQUIREMENT: Feature the 4 musicians from the reference photo (lead singer with fedora and harmonica, lead guitarist, bassist, and drummer behind vintage Ludwig kit) in an authentic warm 1970s blues-rock setting. Warm tungsten and amber stage lighting, Kodak 35mm film grain, rich contrast, authentic vintage soul. CRITICAL: DO NOT render any text, words, dates, URLs, or lettering anywhere in the image.`
    : `Moody cinematic landscape 35mm analog photograph inspired by this blues-rock band news story: "${subject}". Setting & aesthetic: authentic 1970s Swedish blues-rock atmosphere, warm amber tungsten lighting, vintage tube amplifiers, vinyl records, electric guitars, moody shadows, subtle dust and Kodak 35mm film grain. CRITICAL: DO NOT render any text, words, dates, URLs, logos, or lettering anywhere in the image.`

  const { imageBuffer, usedEngine } = await generateAiStudioImage({
    event,
    prompt,
    includeBand,
    width: 1024,
    height: 640,
    logPrefix: 'GenerateNewsAI',
  })

  if (!imageBuffer) {
    throw createError({
      statusCode: 500,
      message: 'Kunde inte generera AI-bild för nyheten. Kontrollera nätverket och försök igen.',
    })
  }

  // Validate and encode as a temporary preview ONLY (ZERO permanent storage writes)
  let encodedPreview
  try {
    encodedPreview = await encodeVerifiedImageBuffer(imageBuffer, {
      targetFormat: 'jpeg',
      width: 1024,
      height: 640,
      fit: 'cover',
      quality: 90,
    })
  } catch (err) {
    if (err instanceof ImageIntegrityError) {
      throw createError({ statusCode: err.statusCode, message: err.message })
    }
    throw createError({
      statusCode: 500,
      message: 'Förhandsvisningen kunde inte skapas. Försök igen.',
    })
  }

  const previewDataUrl = buildTemporaryPreviewDataUrl(encodedPreview)

  return {
    success: true,
    temporary: true,
    previewDataUrl,
    imageUrl: previewDataUrl,
    contentType: encodedPreview.contentType,
    extension: encodedPreview.extension,
    width: encodedPreview.width,
    height: encodedPreview.height,
    sizeBytes: encodedPreview.sizeBytes,
    engine: usedEngine,
  }
})
