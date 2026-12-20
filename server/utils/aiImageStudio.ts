import fs from 'node:fs/promises'
import path from 'node:path'
import type { H3Event } from 'h3'
import { getRequestURL } from 'h3'
import { nanoid } from 'nanoid'
import { eq } from 'drizzle-orm'
import sharp from 'sharp'
import { db } from '../db/client'
import { siteSettings } from '../db/schema'
import {
  ImageIntegrityError,
  MAX_PROCESSING_IMAGE_BYTES,
  inspectImageBuffer,
} from './imageIntegrity'
import { isTrustedMediaUrl, resolveMediaStorageProvider } from './storage'

export const DEFAULT_BAND_REFERENCE_REL_PATH = 'media/band/21..7de Gunget photoshoot1 21-6 26-3.jpg'

const ALLOWED_DATA_IMAGE_RE = /^data:image\/(jpeg|jpg|png|webp|gif|avif);base64,([A-Za-z0-9+/=\s]+)$/i

/**
 * Resolves the Gemini API key from environment variables, local .env file, or database siteSettings.
 */
export async function resolveGeminiApiKey(): Promise<string | undefined> {
  if (process.env.E2E_MOCK_AI === '1' && process.env.NODE_ENV !== 'production') {
    return undefined
  }

  let apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_GENAI_API_KEY || process.env.GOOGLE_API_KEY

  if (!apiKey) {
    try {
      const envContent = await fs.readFile(path.resolve(process.cwd(), '.env'), 'utf-8')
      const match = envContent.match(/^GEMINI_API_KEY=(.+)$/m)
      if (match?.[1]) {
        apiKey = match[1].trim()
      }
    } catch {
      // .env file might not exist in serverless production
    }
  }

  if (!apiKey) {
    try {
      const setting = await db
        .select()
        .from(siteSettings)
        .where(eq(siteSettings.key, 'gemini_api_key'))
        .get()
      if (setting?.value && setting.value.trim()) {
        apiKey = setting.value.trim()
      }
    } catch {
      // Ignore DB lookup errors
    }
  }

  return apiKey
}

/**
 * Loads a public media image (or bounded data URL / trusted media URL) as a Buffer,
 * enforcing path containment, trusted media host restrictions, and size limits.
 */
export async function loadPublicMediaBuffer(event: H3Event, relativeOrUrlPath: string): Promise<Buffer> {
  const trimmed = (relativeOrUrlPath || '').trim()
  if (!trimmed) {
    throw new ImageIntegrityError('Ingen källbild angavs.', 400, 'MISSING_SOURCE_IMAGE')
  }

  if (trimmed.toLowerCase().startsWith('blob:')) {
    throw new ImageIntegrityError(
      'Tillfälliga webbläsar-URL:er (blob:) kan inte läsas direkt av servern.',
      400,
      'UNSUPPORTED_BLOB_URL',
    )
  }

  if (trimmed.toLowerCase().startsWith('data:')) {
    const match = trimmed.match(ALLOWED_DATA_IMAGE_RE)
    if (!match?.[2]) {
      throw new ImageIntegrityError('Ogiltigt bildformat i dataströmmen.', 415, 'INVALID_DATA_URL')
    }
    const base64Clean = match[2].replace(/\s+/g, '')
    const estimatedBytes = Math.floor((base64Clean.length * 3) / 4)
    if (estimatedBytes > MAX_PROCESSING_IMAGE_BYTES) {
      throw new ImageIntegrityError('Källbilden är för stor för bearbetning.', 413, 'IMAGE_TOO_LARGE')
    }
    return Buffer.from(base64Clean, 'base64')
  }

  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    const reqUrl = getRequestURL(event)
    let isSameLocalOrigin = false
    if (process.env.NODE_ENV !== 'production') {
      try {
        const parsed = new URL(trimmed)
        isSameLocalOrigin =
          parsed.origin === reqUrl.origin
          && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
      } catch {
        isSameLocalOrigin = false
      }
    }

    if (!isTrustedMediaUrl(trimmed) && !isSameLocalOrigin) {
      throw new ImageIntegrityError(
        'Bildkällan ligger inte på en godkänd mediadomän.',
        400,
        'UNTRUSTED_MEDIA_URL',
      )
    }

    const fetchRes = await fetch(trimmed)
    if (!fetchRes.ok) {
      throw new ImageIntegrityError(`Kunde inte läsa extern bild (${fetchRes.status}).`, 400, 'REMOTE_IMAGE_FETCH_FAILED')
    }
    const contentLength = Number(fetchRes.headers.get('content-length') || 0)
    if (contentLength > MAX_PROCESSING_IMAGE_BYTES) {
      throw new ImageIntegrityError('Den externa bilden är för stor för bearbetning.', 413, 'IMAGE_TOO_LARGE')
    }
    const arrBuf = await fetchRes.arrayBuffer()
    if (arrBuf.byteLength > MAX_PROCESSING_IMAGE_BYTES) {
      throw new ImageIntegrityError('Den externa bilden är för stor för bearbetning.', 413, 'IMAGE_TOO_LARGE')
    }
    return Buffer.from(arrBuf)
  }

  const cleanRel = trimmed.replace(/^\/+/, '').replace(/\\/g, '/')
  const publicRoot = path.resolve(process.cwd(), 'public')
  const absPath = path.resolve(publicRoot, cleanRel)
  if (!absPath.startsWith(publicRoot + path.sep)) {
    throw new ImageIntegrityError('Ogiltig sökväg till källbild.', 400, 'INVALID_IMAGE_PATH')
  }

  try {
    return await fs.readFile(absPath)
  } catch (fsErr) {
    const reqUrl = getRequestURL(event)
    const fallbackUrl = `${reqUrl.origin}/${cleanRel}`
    const fetchRes = await fetch(fallbackUrl)
    if (fetchRes.ok) {
      const arrBuf = await fetchRes.arrayBuffer()
      if (arrBuf.byteLength > MAX_PROCESSING_IMAGE_BYTES) {
        throw new ImageIntegrityError('Källbilden är för stor för bearbetning.', 413, 'IMAGE_TOO_LARGE')
      }
      return Buffer.from(arrBuf)
    }
    throw fsErr
  }
}

/**
 * Loads the official band reference photo as a base64 string for multimodal AI generation.
 */
export async function loadBandReferencePhotoBase64(event: H3Event): Promise<string | null> {
  try {
    const buf = await loadPublicMediaBuffer(event, DEFAULT_BAND_REFERENCE_REL_PATH)
    return buf.toString('base64')
  } catch (err) {
    console.warn('[AIImageStudio] Could not load band reference photo:', err)
    return null
  }
}

export interface GenerateAiStudioImageOptions {
  event: H3Event
  prompt: string
  includeBand?: boolean
  width: number
  height: number
  logPrefix?: string
}

export interface GenerateAiStudioImageResult {
  imageBuffer: Buffer | null
  usedEngine: 'gemini' | 'fallback' | 'mock'
}

/**
 * Generates an in-memory synthetic JPEG image when E2E_MOCK_AI=1 is set in non-production tests,
 * guaranteeing zero external AI provider network calls during automated testing.
 */
async function createSyntheticMockAiImage(width: number, height: number, prompt: string): Promise<Buffer> {
  const safeW = Math.max(64, Math.min(width, 1600))
  const safeH = Math.max(64, Math.min(height, 1600))
  const seed = prompt.split('').reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) % 360, 17)
  const r = 40 + (seed % 90)
  const g = 28 + ((seed * 3) % 60)
  const b = 18 + ((seed * 7) % 45)

  return await sharp({
    create: {
      width: safeW,
      height: safeH,
      channels: 3,
      background: { r, g, b },
    },
  })
    .jpeg({ quality: 88 })
    .toBuffer()
}

/**
 * Generates an image using Gemini 2.5 Flash Image (with optional multimodal band reference photo)
 * and automatically falls back to Pollinations AI if Gemini is unavailable or fails.
 * Never persists anything to storage — returns only an in-memory Buffer.
 */
export async function generateAiStudioImage(
  options: GenerateAiStudioImageOptions,
): Promise<GenerateAiStudioImageResult> {
  const { event, prompt, includeBand = false, width, height, logPrefix = 'AIImageStudio' } = options

  if (process.env.E2E_MOCK_AI === '1' && process.env.NODE_ENV !== 'production') {
    const mockBuffer = await createSyntheticMockAiImage(width, height, prompt)
    return { imageBuffer: mockBuffer, usedEngine: 'mock' }
  }

  const apiKey = await resolveGeminiApiKey()
  const bandRefBase64 = includeBand ? await loadBandReferencePhotoBase64(event) : null

  let imageBuffer: Buffer | null = null
  let usedEngine: 'gemini' | 'fallback' = 'gemini'

  // 1. Try Gemini 2.5 Flash Image Generation (API key in header, never URL)
  if (apiKey) {
    try {
      const geminiUrl = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent'
      const parts: Array<{ inlineData?: { mimeType: string; data: string }; text?: string }> = []

      if (bandRefBase64) {
        parts.push({
          inlineData: {
            mimeType: 'image/jpeg',
            data: bandRefBase64,
          },
        })
      }
      parts.push({ text: prompt })

      const res = await fetch(geminiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: { responseModalities: ['IMAGE'] },
        }),
      })

      if (res.ok) {
        const data = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string } }> } }>
        }
        const part = data.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)
        if (part?.inlineData?.data) {
          imageBuffer = Buffer.from(part.inlineData.data, 'base64')
          usedEngine = 'gemini'
        }
      }
    } catch (gErr) {
      console.warn(`[${logPrefix}] Gemini API attempt failed, trying fallback:`, gErr)
    }
  }

  // 2. Fallback generator (Pollinations AI)
  if (!imageBuffer) {
    try {
      const seed = Math.floor(Math.random() * 900000) + 100000
      const encodedPrompt = encodeURIComponent(prompt)
      const pollinationsUrl = `https://image.pollinations.ai/prompt/${encodedPrompt}?width=${width}&height=${height}&nologo=true&seed=${seed}`

      const pollRes = await fetch(pollinationsUrl)
      if (pollRes.ok) {
        const arrayBuf = await pollRes.arrayBuffer()
        imageBuffer = Buffer.from(arrayBuf)
        usedEngine = 'fallback'
      }
    } catch (pollErr) {
      console.error(`[${logPrefix}] Fallback generator failed:`, pollErr)
    }
  }

  return { imageBuffer, usedEngine }
}

export interface PersistStudioImageOptions {
  imageBuffer: Buffer
  folder: 'posters' | 'records' | 'news'
  filePrefix: string
  slugSource: string
  maxSlugLength?: number
}

/**
 * Explicit save-time persistence helper routed through MediaStorageProvider.
 * Validates actual image bytes so extension and Content-Type always match the true binary format.
 * Must NEVER be called from preview endpoints.
 */
export async function persistGeneratedStudioImage(options: PersistStudioImageOptions): Promise<string> {
  const { imageBuffer, folder, filePrefix, slugSource, maxSlugLength = 25 } = options
  const inspected = await inspectImageBuffer(imageBuffer)
  const safeSlug = (slugSource || 'item').toLowerCase().replace(/[^a-z0-9]/g, '-').slice(0, maxSlugLength)
  const fileName = `${filePrefix}-${safeSlug}-${nanoid(6)}${inspected.extension}`

  const provider = resolveMediaStorageProvider()
  const uploaded = await provider.upload({
    objectKey: `${folder}/${fileName}`,
    data: imageBuffer,
    contentType: inspected.contentType,
    originalFilename: fileName,
  })
  return uploaded.publicUrl
}
