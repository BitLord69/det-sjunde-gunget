import { createHash } from 'node:crypto'
import { del } from '@vercel/blob'
import { db } from '../../../db/client'
import { requireAdminAuth } from '../../../utils/auth'
import { requireProjectBlobConfig } from '../../../utils/blob'
import { archiveRequest } from '../../../utils/media/archive'
import { MediaLibraryError } from '../../../utils/media/library'
import { VercelBlobStorageProvider } from '../../../utils/storage/vercelBlobProvider'

export default defineEventHandler(async event => {
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const admin = await requireAdminAuth(event)
  if (getHeader(event, 'sec-fetch-site') !== 'same-origin'
    || getHeader(event, 'content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    throw createError({ statusCode: 403, message: 'Otillåten begäran.' })
  }
  const body = await readBody(event)
  try {
    const { token } = requireProjectBlobConfig(process.env)
    const provider = new VercelBlobStorageProvider(process.env)
    // A development copy or preview database cannot authorize a production removal.
    if (body?.action !== 'details') {
      const url = new URL(process.env.TURSO_DATABASE_URL ?? '')
      if (process.env.VERCEL_ENV !== 'production' || !['libsql:', 'https:'].includes(url.protocol)
        || url.pathname.replace('/', '') || url.port || url.search || url.hash
        || createHash('sha256').update(url.hostname).digest('hex') !== '4d308afce4721f93fcfb499e4d811df8a303a85efbc8f34d9b0ad58e14259f62') {
        throw new MediaLibraryError(403)
      }
    }
    return await archiveRequest(db, body, admin.id, {
      signingKey: token,
      head: url => provider.headObject(url),
      async checksum(url, size) {
        const response = await fetch(url, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(20000) })
        if (response.status !== 200 || Number(response.headers.get('content-length')) !== size) {
          throw new MediaLibraryError(409)
        }
        const buffer = await response.arrayBuffer()
        if (buffer.byteLength !== size) throw new MediaLibraryError(409)
        return createHash('sha256').update(new Uint8Array(buffer)).digest('hex')
      },
      remove: (url, etag) => del(url, { token, ifMatch: etag, abortSignal: AbortSignal.timeout(8000) }),
    })
  } catch (error) {
    throw createError({
      statusCode: error instanceof MediaLibraryError ? error.statusCode : 503,
      message: 'Kontrollen eller åtgärden kunde inte slutföras. Läs in filen igen.',
    })
  }
})
