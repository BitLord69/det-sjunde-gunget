import { upload as defaultBlobUpload } from '@vercel/blob/client'
import type {
  UploadOperationTracker,
  UploadOperationScopeInput,
} from './upload-operation-id'

export interface AdminUploadCapabilitiesResponse {
  mode: 'direct_blob' | 'server_local'
  directUploadEnabled: boolean
  localFallbackAllowed: boolean
  reason?: string
}

export interface AdminUploadOperationStatusClientResponse {
  found: boolean
  uploadOperationId: string
  phase: 'storage_not_attempted' | 'storage_uncertain' | 'stored_awaiting_verification' | 'verified_awaiting_attachment' | 'failed'
  url?: string
  pathname?: string
  contentType?: string
  sizeBytes?: number | null
  verificationStatus?: string
  lifecycleStatus?: string
  callbackConfirmed?: boolean
  retryable: boolean
}

export interface AdminUploadFetchFn {
  <T = unknown>(url: string, options?: { method?: string; body?: BodyInit | Record<string, unknown> }): Promise<T>
}

export interface ExecuteAdminUploadOptions {
  onProgress?: (percentage: number) => void
  /** Optional explicit stable operation ID (e.g. from a PendingMediaDraft or BatchItem) */
  uploadOperationId?: string
  /** Optional callback invoked if an explicit uploadOperationId was rotated (e.g., after definite rejection or content change) */
  onOperationIdChange?: (nextOperationId: string) => void
  /** Optional context key scoping automatic retry tracking */
  contextKey?: string
  /** Optional non-sensitive user scope discriminator (e.g. authenticated admin ID) */
  userScope?: string | null
  /** Optional tracker instance for automatic retry preservation */
  tracker?: UploadOperationTracker
  /** Optional fetch implementation (defaults to Nuxt $fetch) */
  fetchFn?: AdminUploadFetchFn
  /** Optional @vercel/blob/client upload implementation (defaults to installed SDK upload) */
  blobUploadFn?: typeof defaultBlobUpload
  /** Optional progress callback for composable reactive state */
  onProgressState?: (percentage: number) => void
}

function getHttpStatus(err: unknown): number | undefined {
  const e = err as { status?: number; statusCode?: number; response?: { status?: number } }
  return e?.statusCode ?? e?.status ?? e?.response?.status
}

function getErrorMessageAndCode(err: unknown): { message: string; code: string } {
  const msg = err instanceof Error ? err.message : String(err || '')
  const e = err as {
    data?: { message?: string; code?: string; data?: { code?: string; message?: string } }
  }
  const code = e?.data?.data?.code || e?.data?.code || ''
  const message = e?.data?.message || e?.data?.data?.message || msg
  return { message, code }
}

/**
 * Authoritative client-side admin upload orchestrator (F32B-01 & F32B-02).
 *
 * 1. Queries `GET /api/admin/upload-capabilities` BEFORE invoking `@vercel/blob/client`
 *    (which discards HTTP status and response bodies when token retrieval fails).
 * 2. Uses `/api/admin/upload` ONLY when the server explicitly authorizes `mode: 'server_local'`
 *    with `localFallbackAllowed: true` (local dev unconfigured Blob or isolated E2E).
 * 3. NEVER falls back to `/api/admin/upload` after capability failure, auth/config error,
 *    or any remote/SDK/verification error.
 * 4. Preserves stable `uploadOperationId` across uncertain/retryable failures and clears it
 *    on completion or definite non-retryable rejection.
 */
export async function executeAdminUpload(
  file: File,
  options: ExecuteAdminUploadOptions = {},
): Promise<{ url: string; uploadOperationId: string; mode: 'direct_blob' | 'server_local' }> {
  const MAX_SIZE = 50 * 1024 * 1024
  if (file.size <= 0) {
    throw new Error('Filen är tom och kan inte laddas upp.')
  }
  if (file.size > MAX_SIZE) {
    const sizeMb = (file.size / (1024 * 1024)).toFixed(1)
    throw new Error(`Filen är för stor (${sizeMb} MB). Maximal tillåten storlek är 50 MB.`)
  }

  const fetchFn = options.fetchFn ?? ($fetch as unknown as AdminUploadFetchFn)
  const blobUploadFn = options.blobUploadFn ?? defaultBlobUpload
  const tracker = options.tracker
  const scopeInput: UploadOperationScopeInput = {
    contextKey: options.contextKey || 'admin-upload-default',
    userScope: options.userScope ?? null,
    file: {
      name: file.name,
      size: file.size,
      lastModified: file.lastModified,
      type: file.type,
    },
  }

  const resolvedOp = tracker
    ? tracker.resolveOperation(scopeInput, options.uploadOperationId)
    : {
        operationId: options.uploadOperationId || `up-${crypto.randomUUID()}`,
        phase: 'storage_not_attempted' as const,
        storedBlob: null,
        verifiedUrl: null,
        rotated: false,
      }

  const uploadOperationId = resolvedOp.operationId
  if (resolvedOp.rotated) {
    options.onOperationIdChange?.(uploadOperationId)
  }

  const markSuccess = () => {
    if (tracker) {
      tracker.markCompleted(scopeInput)
    }
  }
  const markFailure = (err: unknown, stage?: 'capabilities' | 'storage' | 'verification') => {
    if (tracker) {
      const { preserved } = tracker.handleFailure(scopeInput, err, { stage })
      if (!preserved && options.uploadOperationId) {
        options.onOperationIdChange?.('')
      }
    }
  }

  // If this exact operation was already verified and awaiting attachment, return without re-uploading
  if (resolvedOp.phase === 'verified_awaiting_attachment' && resolvedOp.verifiedUrl) {
    markSuccess()
    return { url: resolvedOp.verifiedUrl, uploadOperationId, mode: 'direct_blob' }
  }

  // 1. Authoritative capability decision before touching @vercel/blob/client
  let capabilities: AdminUploadCapabilitiesResponse
  try {
    capabilities = await fetchFn<AdminUploadCapabilitiesResponse>('/api/admin/upload-capabilities', {
      method: 'GET',
    })
  } catch (capErr: unknown) {
    markFailure(capErr, 'capabilities')
    const status = getHttpStatus(capErr)
    const { message } = getErrorMessageAndCode(capErr)
    if (status === 401 || status === 403) {
      throw new Error(message || 'Du är inte inloggad som administratör.', { cause: capErr })
    }
    throw new Error(message || 'Kunde inte fastställa lagringskonfiguration för uppladdning.', { cause: capErr })
  }

  // 2. Explicitly authorized local/isolated server upload path
  if (capabilities?.mode === 'server_local' && capabilities.localFallbackAllowed === true) {
    try {
      const formData = new FormData()
      formData.append('file', file)
      formData.append('uploadOperationId', uploadOperationId)

      const res = await fetchFn<{ success: boolean; url: string }>('/api/admin/upload', {
        method: 'POST',
        body: formData,
      })

      if (res && res.success && res.url) {
        markSuccess()
        return { url: res.url, uploadOperationId, mode: 'server_local' }
      }
      throw new Error('Ett oväntat fel uppstod vid uppladdningen.')
    } catch (serverErr: unknown) {
      markFailure(serverErr, 'storage')
      const status = getHttpStatus(serverErr)
      const { message } = getErrorMessageAndCode(serverErr)
      let friendlyError = 'Serverfel vid uppladdning.'
      if (status === 413) {
        friendlyError = 'Filen är för stor för att överföras via servern.'
      } else if (message) {
        if (message.includes('Failed to fetch') || message.includes('NetworkError')) {
          friendlyError = 'Nätverksanslutningen avbröts under uppladdningen. Kontrollera din uppkoppling.'
        } else {
          friendlyError = message
        }
      }
      throw new Error(friendlyError, { cause: serverErr })
    }
  }

  // 3. Direct Vercel Blob upload path (NEVER falls back to /api/admin/upload on any failure)
  if (capabilities?.mode !== 'direct_blob' || capabilities.directUploadEnabled !== true) {
    const err = new Error('Lagringstjänsten är inte tillgänglig för uppladdning.')
    markFailure(err, 'capabilities')
    throw err
  }

  const cleanName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_')
  const pathname = `media/${cleanName}`

  const queryServerOperationStatus = async (): Promise<AdminUploadOperationStatusClientResponse | null> => {
    try {
      return await fetchFn<AdminUploadOperationStatusClientResponse>(
        `/api/admin/media/upload-operation-status?uploadOperationId=${encodeURIComponent(uploadOperationId)}`,
        { method: 'GET' },
      )
    } catch {
      return null
    }
  }

  const verifyStoredBlob = async (blobToVerify: {
    url: string
    pathname: string
    contentType?: string
    sizeBytes?: number
  }): Promise<{ url: string; uploadOperationId: string; mode: 'direct_blob' }> => {
    try {
      await fetchFn('/api/admin/media/verify-upload', {
        method: 'POST',
        body: {
          url: blobToVerify.url,
          pathname: blobToVerify.pathname || pathname,
          contentType: blobToVerify.contentType || file.type,
          sizeBytes: blobToVerify.sizeBytes ?? file.size,
          uploadOperationId,
        },
      })
      if (tracker) {
        tracker.recordVerifiedAwaitingAttachment(scopeInput, blobToVerify.url)
      }
      markSuccess()
      return { url: blobToVerify.url, uploadOperationId, mode: 'direct_blob' }
    } catch (verifyErr: unknown) {
      markFailure(verifyErr, 'verification')
      const status = getHttpStatus(verifyErr)
      const { message } = getErrorMessageAndCode(verifyErr)
      if (status === 413 || message.includes('413') || message.includes('Payload Too Large')) {
        throw new Error('Filen överskrider maximal tillåten uppladdningsstorlek (50 MB).', { cause: verifyErr })
      }
      const friendly = message || 'Filen godkändes inte vid uppladdningskontrollen.'
      throw new Error(friendly, { cause: verifyErr })
    }
  }

  // F32B1-01: Resume directly at verification when previous attempt already stored the Blob
  if (resolvedOp.phase === 'stored_awaiting_verification' && resolvedOp.storedBlob?.url) {
    return await verifyStoredBlob(resolvedOp.storedBlob)
  }

  // F32B1-01: On uncertain retry (lost client response or delayed callback), check server-side
  // operation status BEFORE calling @vercel/blob/client again to avoid duplicate Blob writes or 409 loops.
  if (resolvedOp.phase === 'storage_uncertain') {
    const serverStatus = await queryServerOperationStatus()
    if (serverStatus?.found) {
      if (serverStatus.phase === 'verified_awaiting_attachment' && serverStatus.url) {
        markSuccess()
        return { url: serverStatus.url, uploadOperationId, mode: 'direct_blob' }
      }
      if (serverStatus.phase === 'stored_awaiting_verification' && serverStatus.url) {
        const recoveredBlob = {
          url: serverStatus.url,
          pathname: serverStatus.pathname || pathname,
          contentType: serverStatus.contentType || file.type,
          sizeBytes: serverStatus.sizeBytes ?? file.size,
        }
        tracker?.recordStoredAwaitingVerification(scopeInput, recoveredBlob)
        return await verifyStoredBlob(recoveredBlob)
      }
      if (serverStatus.phase === 'failed') {
        tracker?.invalidateOperationId(uploadOperationId)
        if (options.uploadOperationId) {
          options.onOperationIdChange?.('')
        }
        throw new Error('Den tidigare uppladdningen misslyckades i kontrollen. Försök igen med en ny fil.')
      }
    }
    if (serverStatus?.phase !== 'storage_not_attempted' || serverStatus.found) {
      // A token may already have produced an object. Wait for the signed callback.
      throw new Error('Uppladdningen är ännu inte bekräftad. Vänta en stund och försök igen.')
    }
  }

  let storedBlob: { url: string; pathname: string; contentType?: string; sizeBytes?: number }
  try {
    const blob = await blobUploadFn(pathname, file, {
      access: 'public',
      handleUploadUrl: '/api/admin/blob-upload',
      multipart: true,
      clientPayload: JSON.stringify({ uploadOperationId }),
      onUploadProgress: (progress) => {
        const pct = Math.round(progress.percentage)
        options.onProgressState?.(pct)
        options.onProgress?.(pct)
      },
    })

    if (!blob?.url) {
      throw new Error('Ett oväntat fel uppstod vid direktuppladdningen.')
    }

    storedBlob = {
      url: blob.url,
      pathname: blob.pathname || pathname,
      contentType: blob.contentType || file.type,
      sizeBytes: file.size,
    }
    tracker?.recordStoredAwaitingVerification(scopeInput, storedBlob)
  } catch (blobErr: unknown) {
    // F32B1-01: Because @vercel/blob/client strips HTTP status/body on token errors (e.g. 409
    // when a callback already arrived for uploadOperationId) or when a response drops after write,
    // probe server-side operation status once to recover without duplicating the Blob object.
    const serverStatus = await queryServerOperationStatus()
    if (serverStatus?.found) {
      if (serverStatus.phase === 'verified_awaiting_attachment' && serverStatus.url) {
        markSuccess()
        return { url: serverStatus.url, uploadOperationId, mode: 'direct_blob' }
      }
      if (serverStatus.phase === 'stored_awaiting_verification' && serverStatus.url) {
        const recoveredBlob = {
          url: serverStatus.url,
          pathname: serverStatus.pathname || pathname,
          contentType: serverStatus.contentType || file.type,
          sizeBytes: serverStatus.sizeBytes ?? file.size,
        }
        tracker?.recordStoredAwaitingVerification(scopeInput, recoveredBlob)
        return await verifyStoredBlob(recoveredBlob)
      }
      if (serverStatus.phase === 'failed') {
        tracker?.invalidateOperationId(uploadOperationId)
        if (options.uploadOperationId) {
          options.onOperationIdChange?.('')
        }
        throw new Error('Filen godkändes inte vid uppladdningskontrollen.', { cause: blobErr })
      }
    }

    markFailure(blobErr, 'storage')
    const status = getHttpStatus(blobErr)
    const { message } = getErrorMessageAndCode(blobErr)
    if (status === 413 || message.includes('413') || message.includes('Payload Too Large')) {
      throw new Error('Filen överskrider maximal tillåten uppladdningsstorlek (50 MB).', { cause: blobErr })
    }
    const friendly = message || 'Filen godkändes inte vid uppladdningskontrollen.'
    throw new Error(friendly, { cause: blobErr })
  }

  return await verifyStoredBlob(storedBlob)
}
