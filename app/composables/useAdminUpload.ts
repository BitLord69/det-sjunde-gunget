import { executeAdminUpload } from '../utils/upload-client'
import { UploadCancelledError, isUploadCancelledError } from '../utils/file-hash'
import { UploadOperationTracker } from '../utils/upload-operation-id'
import { useDuplicateUploadPrompt } from './useDuplicateUploadPrompt'

export interface UploadOptions {
  onProgress?: (percentage: number) => void
  /** Optional explicit stable operation ID to preserve idempotency across retries */
  uploadOperationId?: string
  /** Optional callback when tracker rotates or clears an explicit operation ID (F32B1-04) */
  onOperationIdChange?: (nextOperationId: string) => void
  /** Optional context scope key to isolate retry operation IDs between fields/forms */
  contextKey?: string
  /** Check SHA-256 against verified library images before uploading (default true for images; set false for admin avatars) */
  checkDuplicates?: boolean
}

let composableScopeCounter = 0

/**
 * Universell uppladdningsfunktion för administrationspanelen.
 *
 * Frågar först `/api/admin/upload-capabilities` för att avgöra om direktuppladdning
 * via `@vercel/blob/client` eller lokal/isolerad serveruppladdning (`/api/admin/upload`)
 * ska användas. Faller aldrig tyst tillbaka till lokal disk i produktion eller efter
 * autentiserings-, konfigurations- eller oklara lagringsfel (F32B-01).
 *
 * Bevarar stabilt `uploadOperationId` över osäkra/omförsöksbara fel för samma fil och
 * kontext, och rensar/förnyar ID vid lyckad uppladdning, avbrott eller giltigt avslag (F32B-02).
 */
export const useAdminUpload = (defaultContextKey?: string) => {
  composableScopeCounter += 1
  const instanceContextKey = defaultContextKey || `admin-upload-ctx-${composableScopeCounter}`
  const tracker = new UploadOperationTracker({ prefix: 'up' })

  let latest = 0
  const isUploading = ref(false)
  const uploadProgress = ref(0)
  const uploadError = ref<string | null>(null)
  const lastUploadOperationId = ref<string | null>(null)

  const resetUploadOperation = (contextKey?: string) => {
    latest += 1
    isUploading.value = false
    tracker.reset(contextKey)
    lastUploadOperationId.value = null
  }

  const uploadAdminFile = async (file: File, options?: UploadOptions): Promise<string> => {
    const attempt = ++latest
    isUploading.value = true
    uploadProgress.value = 0
    uploadError.value = null

    let userScope: string | null = null
    try {
      const { adminUser } = useAdminAuth()
      userScope = adminUser.value?.id ?? null
    } catch {
      // Keep null userScope if auth composable is unavailable
    }

    try {
      if (options?.checkDuplicates !== false) {
        const { checkAndPromptDuplicateImage } = useDuplicateUploadPrompt()
        const duplicateOutcome = await checkAndPromptDuplicateImage(file, file.name)
        if (attempt !== latest) {
          throw new UploadCancelledError()
        }
        if (duplicateOutcome.decision === 'use_existing') {
          return duplicateOutcome.url
        }
        if (duplicateOutcome.decision === 'cancel') {
          throw new UploadCancelledError()
        }
      }

      const result = await executeAdminUpload(file, {
        onProgress: options?.onProgress,
        uploadOperationId: options?.uploadOperationId,
        onOperationIdChange: options?.onOperationIdChange,
        contextKey: options?.contextKey || instanceContextKey,
        userScope,
        tracker,
        onProgressState: (pct) => {
          if (attempt === latest) uploadProgress.value = pct
        },
      })
      if (attempt === latest) lastUploadOperationId.value = result.uploadOperationId
      return result.url
    } catch (err: unknown) {
      if (!isUploadCancelledError(err)) {
        const msg = err instanceof Error ? err.message : 'Ett oväntat fel uppstod vid uppladdningen.'
        if (attempt === latest) uploadError.value = msg
      }
      throw err
    } finally {
      if (attempt === latest) isUploading.value = false
    }
  }

  return {
    isUploading,
    uploadProgress,
    uploadError,
    lastUploadOperationId,
    resetUploadOperation,
    uploadAdminFile,
  }
}
