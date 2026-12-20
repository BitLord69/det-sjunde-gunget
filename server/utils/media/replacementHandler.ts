import { db } from '../../db/client'
import type { requireAdminAuth } from '../auth'
import { MediaLibraryError } from './library'
import { applyReplacement, previewReplacement, ReplacementError } from './replacement'

export function mediaReplacementHandler(action: 'preview' | 'apply', authenticate: typeof requireAdminAuth) {
  return defineEventHandler(async (event) => {
    setResponseHeader(event, 'Cache-Control', 'private, no-store')
    const admin = await authenticate(event)
    if (getHeader(event, 'sec-fetch-site') === 'cross-site'
      || getHeader(event, 'content-type')?.split(';')[0]?.trim() !== 'application/json') {
      throw createError({ statusCode: 403, message: 'Otillåten begäran.' })
    }
    const body = await readBody(event)
    try {
      return action === 'preview'
        ? await previewReplacement(db, body, admin.id)
        : await applyReplacement(db, body, admin.id)
    } catch (error) {
      const status = error instanceof ReplacementError || error instanceof MediaLibraryError ? error.statusCode : 503
      const statusCode = action === 'apply' && [404, 422].includes(status) ? 409 : status
      throw createError({
        statusCode,
        message: statusCode === 409 ? 'Underlaget har ändrats. Kontrollera filerna igen.'
          : statusCode === 503 ? 'Medieregistret är inte tillgängligt just nu.' : 'Bildbytet kan inte genomföras.',
        data: { code: statusCode === 409 ? 'REPLACEMENT_CONFLICT' : 'REPLACEMENT_UNAVAILABLE' },
      })
    }
  })
}
