import { upload } from '@vercel/blob/client'

export interface UploadOptions {
  onProgress?: (percentage: number) => void
}

/**
 * Universell uppladdningsfunktion för administrationspanelen.
 * 
 * I produktionsmiljö (Vercel) används direktuppladdning via @vercel/blob/client
 * till Vercel Blob Storage. Detta kringgår Vercels hårda gräns på 4.5 MB för
 * serverless-funktioner och tillåter filer upp till 50 MB.
 * 
 * I lokal utvecklingsmiljö där BLOB_READ_WRITE_TOKEN saknas sker en automatisk
 * sömlös fallback till /api/admin/upload på lokal disk.
 */
export const useAdminUpload = () => {
  const isUploading = ref(false)
  const uploadProgress = ref(0)
  const uploadError = ref<string | null>(null)

  const uploadAdminFile = async (file: File, options?: UploadOptions): Promise<string> => {
    isUploading.value = true
    uploadProgress.value = 0
    uploadError.value = null

    // 1. Klientvalidering av maxstorlek: 50 MB
    const MAX_SIZE = 50 * 1024 * 1024
    if (file.size > MAX_SIZE) {
      const sizeMb = (file.size / (1024 * 1024)).toFixed(1)
      const errorMsg = `Filen är för stor (${sizeMb} MB). Maximal tillåten storlek är 50 MB.`
      uploadError.value = errorMsg
      isUploading.value = false
      throw new Error(errorMsg)
    }

    // Skapa säkert filnamn
    const cleanName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_')
    const pathname = `media/${cleanName}`

    // 2. Försök med direkt Vercel Blob Client Upload (bypassar Vercels 4.5 MB gräns)
    try {
      const blob = await upload(pathname, file, {
        access: 'public',
        handleUploadUrl: '/api/admin/blob-upload',
        multipart: true,
        onUploadProgress: (progress) => {
          uploadProgress.value = Math.round(progress.percentage)
          if (options?.onProgress) {
            options.onProgress(Math.round(progress.percentage))
          }
        },
      })

      if (blob && blob.url) {
        return blob.url
      }
    } catch (blobErr: unknown) {
      console.warn('[AdminUpload] Vercel Blob direct client upload misslyckades, testar server-uppladdning som fallback:', blobErr)

      const msg = blobErr instanceof Error ? blobErr.message : String(blobErr || '')
      if (msg.includes('413') || msg.includes('Payload Too Large')) {
        const errorMsg = 'Filen överskrider maximal tillåten uppladdningsstorlek (50 MB).'
        uploadError.value = errorMsg
        throw new Error(errorMsg, { cause: blobErr })
      }

      // 3. Fallback: Uppladdning via /api/admin/upload (hanterar server-side Vercel Blob eller lokal disk)
      try {
        const formData = new FormData()
        formData.append('file', file)

        const res = await $fetch<{ success: boolean; url: string }>('/api/admin/upload', {
          method: 'POST',
          body: formData,
        })

        if (res && res.success && res.url) {
          return res.url
        }
      } catch (fallbackErr: unknown) {
        console.error('[AdminUpload] Fallback-uppladdning misslyckades också:', fallbackErr)

        const fErr = fallbackErr as { status?: number; statusCode?: number; data?: { message?: string }; message?: string }
        let friendlyError = 'Serverfel vid uppladdning.'
        if (fErr?.status === 413 || fErr?.statusCode === 413) {
          friendlyError = 'Filen är för stor för att överföras via servern.'
        } else if (fErr?.data?.message) {
          friendlyError = fErr.data.message
        } else if (fErr?.message) {
          if (fErr.message.includes('Failed to fetch') || fErr.message.includes('NetworkError')) {
            friendlyError = 'Nätverksanslutningen avbröts under uppladdningen. Kontrollera din uppkoppling.'
          } else {
            friendlyError = fErr.message
          }
        }

        uploadError.value = friendlyError
        throw new Error(friendlyError, { cause: fallbackErr })
      }
    } finally {
      isUploading.value = false
    }

    throw new Error('Ett oväntat fel uppstod vid uppladdningen.')
  }

  return {
    isUploading,
    uploadProgress,
    uploadError,
    uploadAdminFile,
  }
}
