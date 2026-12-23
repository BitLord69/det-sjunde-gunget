import fs from 'node:fs'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { db } from '../db/client'
import { siteSettings } from '../db/schema'
import { sanitizeJobErrorMessage } from './jobs/auth'
import { resolveSafePublicImage } from './url-validation'

function toInstagramJpegUrl(rawUrl: string): string {
  const pathPart = (rawUrl.split('?')[0] || '').toLowerCase()
  const isJpeg = pathPart.endsWith('.jpg') || pathPart.endsWith('.jpeg')

  if (rawUrl.startsWith('https://')) {
    return isJpeg ? rawUrl : `https://sjundegunget.se/api/social/ig-image?src=${encodeURIComponent(rawUrl)}`
  }

  if (rawUrl.startsWith('/')) {
    return isJpeg
      ? `https://sjundegunget.se${rawUrl}`
      : `https://sjundegunget.se/api/social/ig-image?src=${encodeURIComponent(rawUrl)}`
  }

  return `https://sjundegunget.se/api/social/ig-image?src=${encodeURIComponent(`/${rawUrl}`)}`
}

export interface SocialPostParams {
  type: 'gig' | 'song' | 'news' | 'gallery' | 'video'
  title: string
  subtitle?: string
  venue?: string
  city?: string
  date?: string | Date
  ticketUrl?: string
  embedUrl?: string
  videoUrl?: string
  imageUrl?: string
  notes?: string
  hashtags?: string[]
  isStory?: boolean
}

export interface PublishSocialOptions {
  signal?: AbortSignal
  timeoutMs?: number
  fetchImpl?: typeof fetch
  env?: NodeJS.ProcessEnv
  skipEnvFile?: boolean
  db?: typeof db
}

const SOCIAL_FETCH_TIMEOUT_MS = 10_000

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal, message: string): Promise<T> {
  // Always absorb late rejections if signal aborts before `promise` settles
  promise.catch(() => {})
  if (signal.aborted) {
    return Promise.reject(Object.assign(new Error(message), { name: 'AbortError' }))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(Object.assign(new Error(message), { name: 'AbortError' }))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
  })
}

async function boundedSocialRequest<T>(
  url: string,
  init: RequestInit | undefined,
  options: { signal?: AbortSignal; timeoutMs?: number; fetchImpl?: typeof fetch } | undefined,
  consume: (res: Response, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (options?.signal?.aborted) {
    throw Object.assign(new Error('Social publicering avbröts före nätverksanrop.'), { name: 'AbortError' })
  }

  const fetchImpl = options?.fetchImpl ?? fetch
  const timeoutMs = options?.timeoutMs ?? SOCIAL_FETCH_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onExternalAbort = () => controller.abort()
  options?.signal?.addEventListener('abort', onExternalAbort, { once: true })

  try {
    const res = await raceWithSignal(
      fetchImpl(url, {
        ...init,
        signal: controller.signal,
      }),
      controller.signal,
      'Social publicering avbröts eller överskred tidsgränsen.',
    )
    return await raceWithSignal(
      consume(res, controller.signal),
      controller.signal,
      'Läsing av svar vid social publicering avbröts eller överskred tidsgränsen.',
    )
  } finally {
    clearTimeout(timer)
    options?.signal?.removeEventListener('abort', onExternalAbort)
  }
}

async function boundedSocialJsonFetch(
  url: string,
  init: RequestInit | undefined,
  options?: { signal?: AbortSignal; timeoutMs?: number; fetchImpl?: typeof fetch },
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  return boundedSocialRequest(url, init, options, async (res) => {
    const data = (await res.json()) as Record<string, unknown>
    return { ok: res.ok, status: res.status, data }
  })
}

async function boundedSocialFetch(
  url: string,
  init: RequestInit | undefined,
  options?: { signal?: AbortSignal; timeoutMs?: number; fetchImpl?: typeof fetch },
): Promise<{ ok: boolean; status: number }> {
  return boundedSocialRequest(url, init, options, async (res) => {
    if (typeof res.text === 'function') {
      await res.text().catch(() => {})
    }
    return { ok: res.ok, status: res.status }
  })
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw Object.assign(new Error('Social publicering avbröts efter tidsgränsen.'), { name: 'AbortError' })
  }
}

export interface SocialPostResult {
  success: boolean
  facebook?: { success: boolean; id?: string; error?: string }
  instagram?: { success: boolean; id?: string; error?: string }
  webhook?: { success: boolean; error?: string }
  simulated?: boolean
  previewText: string
  message: string
}

export function formatSocialPost(params: SocialPostParams): { facebookText: string; instagramText: string } {
  const defaultTags = '#DetSjundeGunget #BluesRock #LiveMusik #SvenskBlues #BluesSverige'
  const activeTags = params.hashtags && params.hashtags.length > 0 ? params.hashtags.join(' ') : defaultTags

  if (params.type === 'gig') {
    const formattedDate = params.date
      ? new Date(params.date).toLocaleDateString('sv-SE', {
          weekday: 'long',
          year: 'numeric',
          month: 'long',
          day: 'numeric',
        })
      : ''

    const cityTag = params.city ? `#${params.city.replace(/\s+/g, '')}Blues` : ''

    const fbLines = [
      `🎸 NYTT GIG MED DET 7:e GUNGET! 🎸`,
      '',
      `📍 Spelplats: ${params.venue || 'TBA'}, ${params.city || ''}`,
      formattedDate ? `📅 Datum: ${formattedDate}` : '',
      params.notes ? `\n"${params.notes}"` : '',
      '',
      params.ticketUrl ? `🎟️ Biljetter & info: ${params.ticketUrl}` : `👉 Mer info: https://sjundegunget.se/gigs?ref=fb`,
      '',
      `Kom och sväng med oss! 🎶`,
      `${activeTags} ${cityTag}`,
    ].filter(Boolean)

    const igLines = [
      `🎸 NY SPELNING UTANNONSERAD! 🎸`,
      '',
      `📍 ${params.venue}, ${params.city}`,
      formattedDate ? `📅 ${formattedDate}` : '',
      '',
      params.notes ? `"${params.notes}"\n` : '',
      `Länk i bion för biljetter och alla turnédatum! 🎟️👇`,
      `https://sjundegunget.se/gigs?ref=ig`,
      '',
      `${activeTags} ${cityTag}`,
    ].filter(Boolean)

    return {
      facebookText: fbLines.join('\n'),
      instagramText: igLines.join('\n'),
    }
  }

  if (params.type === 'video') {
    const vUrl = params.videoUrl || params.embedUrl || 'https://sjundegunget.se/videos?ref=fb'
    const fbText = [
      `🎬 NY VIDEO FRÅN DET 7:e GUNGET! 🎬`,
      '',
      `"${params.title}"`,
      params.notes ? `\n"${params.notes}"` : '',
      '',
      `Kolla in videon här: ${vUrl}`,
      'Eller spana in vårt videogalleri på hemsidan: https://sjundegunget.se/videos?ref=fb',
      '',
      `Dela gärna och höj volymen! 🎸💥`,
      `${activeTags}`,
    ]
      .filter(Boolean)
      .join('\n')

    const igText = [
      `🎬 NY VIDEO! "${params.title}" 🎬`,
      '',
      params.notes ? `"${params.notes}"\n` : '',
      `Se hela videon på YouTube eller i vårt videogalleri via länken i bio! 🎶👇`,
      `https://sjundegunget.se/videos?ref=ig`,
      '',
      `${activeTags}`,
    ]
      .filter(Boolean)
      .join('\n')

    return {
      facebookText: fbText,
      instagramText: igText,
    }
  }

  if (params.type === 'song') {
    const fbText = [
      `🎵 NY LÅT I JUKEBOXEN! 🎵`,
      '',
      `"${params.title}" ${params.subtitle ? `(${params.subtitle})` : ''} finns nu att lyssna på i vår retro jukebox på hemsidan!`,
      '',
      params.embedUrl ? `Lyssna direkt: ${params.embedUrl}` : `👉 Lyssna här: https://sjundegunget.se/music?ref=fb`,
      '',
      `Släpp i en slant och höj volymen till 11! ⚡`,
      `${activeTags}`,
    ]
      .filter(Boolean)
      .join('\n')

    const igText = [
      `🎵 NY LÅT! "${params.title}" 🎵`,
      '',
      `Klicka in på länken i vår bio och dra igång vår interaktiva jukebox! 🎶`,
      `https://sjundegunget.se/music?ref=ig`,
      '',
      `${activeTags}`,
    ].join('\n')

    return {
      facebookText: fbText,
      instagramText: igText,
    }
  }

  // Default news/general update
  const fbDefaultText = [
    `📢 NYHET FRÅN DET 7:e GUNGET!`,
    '',
    params.title,
    params.notes || '',
    '',
    `Läs mer på https://sjundegunget.se?ref=fb`,
    '',
    activeTags,
  ]
    .filter(Boolean)
    .join('\n')

  const igDefaultText = [
    `📢 NYHET FRÅN DET 7:e GUNGET!`,
    '',
    params.title,
    params.notes || '',
    '',
    `Läs mer via länken i bio: https://sjundegunget.se?ref=ig`,
    '',
    activeTags,
  ]
    .filter(Boolean)
    .join('\n')

  return {
    facebookText: fbDefaultText,
    instagramText: igDefaultText,
  }
}

export async function publishToSocialMedia(
  params: SocialPostParams,
  options?: PublishSocialOptions,
): Promise<SocialPostResult> {
  const env = options?.env ?? process.env
  const dbInstance = options?.db ?? db
  const fetchOpts = {
    signal: options?.signal,
    timeoutMs: options?.timeoutMs,
    fetchImpl: options?.fetchImpl,
  }

  throwIfAborted(options?.signal)

  const { facebookText, instagramText } = formatSocialPost(params)
  const result: SocialPostResult = {
    success: true,
    previewText: facebookText,
    message: 'Inlägg förberett.',
  }

  let isMockMode =
    env.SOCIAL_MOCK_MODE === 'true' ||
    env.SOCIAL_DRY_RUN === 'true' ||
    (env.E2E_SKIP_SOCIAL === '1' && env.NODE_ENV !== 'production')
  if (!(env.E2E_SKIP_SOCIAL === '1' && env.NODE_ENV !== 'production')) {
    try {
      const settingRow = await dbInstance
        .select()
        .from(siteSettings)
        .where(eq(siteSettings.key, 'social_mock_mode'))
        .limit(1)
      if (settingRow[0]) {
        isMockMode = settingRow[0].value === 'true'
      }
    } catch {
      // Fallback to env variable
    }
  }

  if (isMockMode) {
    if (params.isStory) {
      console.log('\n[Social MOCK / TEST MODE - STORY PUBLICERING]:')
      console.log('--- FACEBOOK STORY PREVIEW --- Bild: ' + (params.imageUrl || 'Ingen bild vald'))
      console.log('--- INSTAGRAM STORY PREVIEW --- Bild: ' + (params.imageUrl || 'Ingen bild vald'))
      return {
        success: true,
        simulated: true,
        previewText: `[STORY 24h] ${params.title}\nBild: ${params.imageUrl || 'Genererad affisch'}\nPubliceras till Facebook Story & Instagram Story.`,
        message: 'Simulerad Story-publicering (Mock-läge aktivt — publiceras som 24h Story på Facebook och Instagram).',
      }
    }

    console.log('\n[Social MOCK / TEST MODE - Inget skarpt inlägg skickas]:')
    console.log('--- FACEBOOK POST PREVIEW ---\n' + facebookText)
    console.log('--- INSTAGRAM POST PREVIEW ---\n' + instagramText)
    return {
      success: true,
      simulated: true,
      previewText: facebookText,
      message: 'Simulerad delning (Testläge/Mock Mode är aktivt i inställningarna — inget publiceras skarpt på Facebook/Instagram).',
    }
  }

  // Read fresh tokens (dynamically check .env on disk to avoid stale Node process.env cache)
  let fbToken = env.FB_PAGE_ACCESS_TOKEN || ''
  let fbPageId = env.FB_PAGE_ID || ''
  let igUserId = env.INSTAGRAM_ACCOUNT_ID || ''
  const webhookUrl = env.SOCIAL_WEBHOOK_URL || ''

  if (!options?.skipEnvFile) {
    try {
      const envPath = path.resolve(process.cwd(), '.env')
      if (fs.existsSync(envPath)) {
        const envContent = fs.readFileSync(envPath, 'utf-8')
        const tokenMatch = envContent.match(/FB_PAGE_ACCESS_TOKEN=(.*)/)
        if (tokenMatch && tokenMatch[1]) {
          fbToken = tokenMatch[1].trim().replace(/^["']|["']$/g, '')
        }
        const pageIdMatch = envContent.match(/FB_PAGE_ID=(.*)/)
        if (pageIdMatch && pageIdMatch[1]) {
          fbPageId = pageIdMatch[1].trim().replace(/^["']|["']$/g, '')
        }
        const igMatch = envContent.match(/INSTAGRAM_ACCOUNT_ID=(.*)/)
        if (igMatch && igMatch[1]) {
          igUserId = igMatch[1].trim().replace(/^["']|["']$/g, '')
        }
      }
    } catch (err: unknown) {
      console.warn('[Social] Could not read fresh .env from disk:', sanitizeJobErrorMessage(err, [fbToken, webhookUrl]))
    }
  }

  // Om Instagram Account ID inte finns i env, försök hämta det automatiskt från Facebook Page
  if (fbToken && fbPageId && !igUserId) {
    throwIfAborted(options?.signal)
    try {
      const igLookup = await boundedSocialJsonFetch(
        `https://graph.facebook.com/v20.0/${fbPageId}?fields=instagram_business_account&access_token=${fbToken}`,
        undefined,
        fetchOpts,
      )
      const igBiz = igLookup.data.instagram_business_account as { id?: string } | undefined
      if (igLookup.ok && igBiz?.id) {
        igUserId = igBiz.id
        console.log('[Social] ✓ Automagiskt detekterade Instagram Business Account ID:', igUserId)
      }
    } catch (lookupErr: unknown) {
      if (options?.signal?.aborted) throw lookupErr
      console.warn(
        '[Social] Kunde inte slå upp instagram_business_account automatiskt:',
        sanitizeJobErrorMessage(lookupErr, [fbToken, webhookUrl]),
      )
    }
  }

  let hasExternalDispatch = false

  // ==========================================
  // CASE A: STORY PUBLISHING (FB & IG STORIES)
  // ==========================================
  if (params.isStory) {
    if (!params.imageUrl) {
      return {
        success: false,
        previewText: 'En bild krävs för att publicera som Story (rekommenderat 9:16 format).',
        message: 'Kunde inte publicera Story: Ingen bild-URL angiven.',
      }
    }

    const publicImageUrl = params.imageUrl.startsWith('http')
      ? params.imageUrl
      : `https://sjundegunget.se${params.imageUrl}`

    // 1. Facebook Page Story
    if (fbToken && fbPageId) {
      throwIfAborted(options?.signal)
      hasExternalDispatch = true
      try {
        let photoId: string | null = null

        // Kolla om bilden finns lokalt på disk inuti public/
        const localFilePath = resolveSafePublicImage(params.imageUrl)

        if (localFilePath) {
          const fileBuffer = fs.readFileSync(localFilePath)
          const ext = path.extname(localFilePath).toLowerCase()
          const mimeType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'
          const fileBlob = new Blob([fileBuffer], { type: mimeType })

          const formData = new FormData()
          formData.append('source', fileBlob, path.basename(localFilePath))
          formData.append('published', 'false')
          formData.append('access_token', fbToken)

          const photoRes = await boundedSocialJsonFetch(
            `https://graph.facebook.com/v20.0/${fbPageId}/photos`,
            { method: 'POST', body: formData },
            fetchOpts,
          )
          const photoData = photoRes.data as { id?: string; error?: { message?: string } }
          if (photoRes.ok && photoData.id) {
            photoId = photoData.id
          } else {
            result.facebook = { success: false, error: photoData.error?.message || 'FB Photo Upload Error' }
          }
        } else {
          // Ladda upp via publik URL som unpublished photo
          const formData = new FormData()
          formData.append('url', publicImageUrl)
          formData.append('published', 'false')
          formData.append('access_token', fbToken)

          const photoRes = await boundedSocialJsonFetch(
            `https://graph.facebook.com/v20.0/${fbPageId}/photos`,
            { method: 'POST', body: formData },
            fetchOpts,
          )
          const photoData = photoRes.data as { id?: string; error?: { message?: string } }
          if (photoRes.ok && photoData.id) {
            photoId = photoData.id
          } else {
            result.facebook = { success: false, error: photoData.error?.message || 'FB Photo Upload Error' }
          }
        }

        // När vi har photoId, skapa en Page Story
        if (photoId) {
          throwIfAborted(options?.signal)
          const storyRes = await boundedSocialJsonFetch(
            `https://graph.facebook.com/v20.0/${fbPageId}/photo_stories?photo_id=${photoId}&access_token=${fbToken}`,
            { method: 'POST' },
            fetchOpts,
          )
          const storyData = storyRes.data as { success?: boolean; id?: string; post_id?: string; error?: { message?: string } }
          if (storyRes.ok && (storyData.success || storyData.id || storyData.post_id)) {
            const storyId = storyData.post_id || storyData.id || photoId
            result.facebook = { success: true, id: storyId }
            console.log('[Social] ✓ Publicerad som Facebook Story:', storyId)
          } else {
            result.facebook = { success: false, error: storyData.error?.message || 'FB Photo Story Error' }
          }
        }
      } catch (e: unknown) {
        if (options?.signal?.aborted) throw e
        result.facebook = { success: false, error: sanitizeJobErrorMessage(e, [fbToken, webhookUrl]) }
      }
    }

    // 2. Instagram Story
    if (fbToken && igUserId) {
      throwIfAborted(options?.signal)
      hasExternalDispatch = true
      try {
        const containerRes = await boundedSocialJsonFetch(
          `https://graph.facebook.com/v20.0/${igUserId}/media`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              image_url: toInstagramJpegUrl(params.imageUrl),
              media_type: 'STORIES',
              access_token: fbToken,
            }),
          },
          fetchOpts,
        )

        const containerData = containerRes.data as { id?: string; error?: { message?: string } }
        if (containerRes.ok && containerData.id) {
          throwIfAborted(options?.signal)
          const publishRes = await boundedSocialJsonFetch(
            `https://graph.facebook.com/v20.0/${igUserId}/media_publish`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                creation_id: containerData.id,
                access_token: fbToken,
              }),
            },
            fetchOpts,
          )
          const publishData = publishRes.data as { id?: string; error?: { message?: string } }
          if (publishRes.ok && publishData.id) {
            result.instagram = { success: true, id: publishData.id }
            console.log('[Social] ✓ Publicerad som Instagram Story:', publishData.id)
          } else {
            result.instagram = { success: false, error: publishData.error?.message || 'IG Story Publish Error' }
          }
        } else {
          result.instagram = { success: false, error: containerData.error?.message || 'IG Story Container Error' }
        }
      } catch (e: unknown) {
        if (options?.signal?.aborted) throw e
        result.instagram = { success: false, error: sanitizeJobErrorMessage(e, [fbToken, webhookUrl]) }
      }
    }
  } else {
    // ==========================================
    // CASE B: STANDARD FEED / PHOTO PUBLISHING
    // ==========================================
    // 1. Post to Facebook Page (Photo post if imageUrl is available, otherwise Feed post)
    if (fbToken && fbPageId) {
      throwIfAborted(options?.signal)
      try {
        hasExternalDispatch = true
        let fbRes: { ok: boolean; status: number; data: Record<string, unknown> }

        const localFilePath = params.imageUrl ? resolveSafePublicImage(params.imageUrl) : null

        if (localFilePath) {
          // Upload local image binary directly to Facebook
          const fileBuffer = fs.readFileSync(localFilePath)
          const ext = path.extname(localFilePath).toLowerCase()
          const mimeType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'
          const fileBlob = new Blob([fileBuffer], { type: mimeType })

          const formData = new FormData()
          formData.append('source', fileBlob, path.basename(localFilePath))
          formData.append('caption', facebookText)
          formData.append('access_token', fbToken)

          fbRes = await boundedSocialJsonFetch(
            `https://graph.facebook.com/v20.0/${fbPageId}/photos`,
            { method: 'POST', body: formData },
            fetchOpts,
          )
        } else if (params.imageUrl && params.imageUrl.startsWith('http')) {
          // Upload via remote public URL
          const formData = new FormData()
          formData.append('url', params.imageUrl)
          formData.append('caption', facebookText)
          formData.append('access_token', fbToken)

          fbRes = await boundedSocialJsonFetch(
            `https://graph.facebook.com/v20.0/${fbPageId}/photos`,
            { method: 'POST', body: formData },
            fetchOpts,
          )
        } else {
          // Text / Link post to Feed
          fbRes = await boundedSocialJsonFetch(
            `https://graph.facebook.com/v20.0/${fbPageId}/feed`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                message: facebookText,
                link: params.ticketUrl || params.embedUrl || 'https://sjundegunget.se',
                access_token: fbToken,
              }),
            },
            fetchOpts,
          )
        }

        const fbData = fbRes.data as { id?: string; post_id?: string; error?: { message?: string } }
        if (fbRes.ok && (fbData.id || fbData.post_id)) {
          const publishedId = fbData.post_id || fbData.id
          result.facebook = { success: true, id: publishedId }
          console.log('[Social] ✓ Successfully posted to Facebook Page:', publishedId)
        } else {
          const errDetail = sanitizeJobErrorMessage(fbData.error?.message || `FB API HTTP ${fbRes.status}`, [fbToken, webhookUrl])
          result.facebook = { success: false, error: errDetail }
          console.error('[Social] ✕ Facebook post error:', errDetail)
        }
      } catch (e: unknown) {
        if (options?.signal?.aborted) throw e
        const errorMsg = sanitizeJobErrorMessage(e, [fbToken, webhookUrl])
        result.facebook = { success: false, error: errorMsg }
        console.error('[Social] ✕ Facebook network error:', errorMsg)
      }
    }

    // 2. Post to Instagram Business (requires media container)
    if (fbToken && igUserId && params.imageUrl) {
      throwIfAborted(options?.signal)
      try {
        hasExternalDispatch = true
        const containerRes = await boundedSocialJsonFetch(
          `https://graph.facebook.com/v20.0/${igUserId}/media`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              image_url: toInstagramJpegUrl(params.imageUrl),
              caption: instagramText,
              access_token: fbToken,
            }),
          },
          fetchOpts,
        )

        const containerData = containerRes.data as { id?: string; error?: { message?: string } }
        if (containerRes.ok && containerData.id) {
          throwIfAborted(options?.signal)
          const publishRes = await boundedSocialJsonFetch(
            `https://graph.facebook.com/v20.0/${igUserId}/media_publish`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                creation_id: containerData.id,
                access_token: fbToken,
              }),
            },
            fetchOpts,
          )
          const publishData = publishRes.data as { id?: string; error?: { message?: string } }
          if (publishRes.ok && publishData.id) {
            result.instagram = { success: true, id: publishData.id }
            console.log('[Social] Successfully posted to Instagram:', publishData.id)
          } else {
            result.instagram = { success: false, error: publishData.error?.message || 'IG Publish Error' }
          }
        } else {
          result.instagram = { success: false, error: containerData.error?.message || 'IG Container Error' }
        }
      } catch (e: unknown) {
        if (options?.signal?.aborted) throw e
        result.instagram = { success: false, error: sanitizeJobErrorMessage(e, [fbToken, webhookUrl]) }
      }
    }
  }

  // 3. Post to Webhook (Buffer / Zapier / Make / Discord)
  if (webhookUrl) {
    throwIfAborted(options?.signal)
    try {
      hasExternalDispatch = true
      const webhookRes = await boundedSocialFetch(
        webhookUrl,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            source: 'Det 7:e Gunget Website',
            type: params.type,
            title: params.title,
            isStory: !!params.isStory,
            facebookText,
            instagramText,
            imageUrl: params.imageUrl,
            timestamp: new Date().toISOString(),
          }),
        },
        fetchOpts,
      )
      if (!webhookRes.ok) {
        result.webhook = { success: false, error: `Webhook svarade med HTTP ${webhookRes.status}` }
      } else {
        result.webhook = { success: true }
        console.log('[Social] Dispatched to social webhook')
      }
    } catch (e: unknown) {
      if (options?.signal?.aborted) throw e
      result.webhook = { success: false, error: sanitizeJobErrorMessage(e, [fbToken, webhookUrl]) }
    }
  }

  if (!hasExternalDispatch) {
    result.simulated = true
    result.success = true
    result.message = params.isStory
      ? 'Simulerat läge: Inga API-tokens konfigurerade (Story förberedd för FB & IG).'
      : 'Simulerat läge: Inga API-tokens konfigurerade.'
    console.log('[Social Preview Generated]:\n', params.isStory ? `Story: ${params.imageUrl}` : facebookText)
  } else {
    const fbOk = !result.facebook || result.facebook.success
    const igOk = !result.instagram || result.instagram.success
    const whOk = !result.webhook || result.webhook.success

    if (fbOk && igOk && whOk) {
      result.success = true
      result.message = params.isStory
        ? 'Publicerat som Story på Facebook & Instagram (synlig i 24 timmar)!'
        : 'Publicerat på Facebook!'
    } else {
      result.success = false
      const errors: string[] = []
      if (result.facebook && !result.facebook.success) {
        errors.push(`Facebook: ${result.facebook.error || 'Okänt fel'}`)
      }
      if (result.instagram && !result.instagram.success) {
        errors.push(`Instagram: ${result.instagram.error || 'Okänt fel'}`)
      }
      if (result.webhook && !result.webhook.success) {
        errors.push(`Webhook: ${result.webhook.error || 'Okänt fel'}`)
      }
      result.message = errors.join(' | ')
    }
  }

  return result
}
