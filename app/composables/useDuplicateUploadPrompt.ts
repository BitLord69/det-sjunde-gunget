import type { getLibraryUsage } from '../../server/utils/media/library'
import type { LibraryItem } from '~/composables/useMediaLibrary'
import { computeBlobSha256Hex, isCheckableImageBlob } from '~/utils/file-hash'

export type DuplicateUsage = Awaited<ReturnType<typeof getLibraryUsage>>

export interface DuplicateImageMatch {
  asset: LibraryItem
  usage: DuplicateUsage
}

export type DuplicatePromptDecision =
  | { decision: 'use_existing'; url: string; name: string; assetId: string }
  | { decision: 'upload_anyway' }
  | { decision: 'cancel' }

export type DuplicateCheckOutcome =
  | { decision: 'no_duplicate' }
  | DuplicatePromptDecision

interface ActiveDuplicatePrompt {
  incomingFilename: string
  matches: DuplicateImageMatch[]
  resolve: (decision: DuplicatePromptDecision) => void
}

const activePrompt = shallowRef<ActiveDuplicatePrompt | null>(null)
let modalMountedCount = 0

export function registerDuplicatePromptHost() {
  modalMountedCount += 1
  return () => {
    modalMountedCount = Math.max(0, modalMountedCount - 1)
    if (modalMountedCount === 0 && activePrompt.value) {
      const pending = activePrompt.value
      activePrompt.value = null
      pending.resolve({ decision: 'cancel' })
    }
  }
}

export function useDuplicateUploadPrompt() {
  function resolvePrompt(decision: DuplicatePromptDecision) {
    const current = activePrompt.value
    if (!current) return
    activePrompt.value = null
    current.resolve(decision)
  }

  function requestDuplicateDecision(
    incomingFilename: string,
    matches: DuplicateImageMatch[],
  ): Promise<DuplicatePromptDecision> {
    if (modalMountedCount <= 0 || !matches.length) {
      return Promise.resolve({ decision: 'upload_anyway' })
    }
    // Cancel any stale prompt if a new one arrives
    if (activePrompt.value) {
      const prev = activePrompt.value
      activePrompt.value = null
      prev.resolve({ decision: 'cancel' })
    }
    return new Promise<DuplicatePromptDecision>((resolve) => {
      activePrompt.value = { incomingFilename, matches, resolve }
    })
  }

  async function checkAndPromptDuplicateImage(
    blob: Blob & { name?: string },
    incomingFilename?: string,
  ): Promise<DuplicateCheckOutcome> {
    if (!import.meta.client || !isCheckableImageBlob(blob)) {
      return { decision: 'no_duplicate' }
    }
    const sha256 = await computeBlobSha256Hex(blob)
    if (!sha256) {
      return { decision: 'no_duplicate' }
    }

    let matches: DuplicateImageMatch[]
    try {
      const res = await $fetch<{ available: boolean; matches: DuplicateImageMatch[] }>(
        '/api/admin/media/duplicates',
        {
          query: { sha256 },
          retry: 0,
          timeout: 10000,
        },
      )
      if (!res?.available || !Array.isArray(res.matches) || !res.matches.length) {
        return { decision: 'no_duplicate' }
      }
      matches = res.matches.filter(m => Boolean(m?.asset?.previewUrl))
    } catch {
      // Never block uploads if duplicate check fails transiently
      return { decision: 'no_duplicate' }
    }

    if (!matches.length) {
      return { decision: 'no_duplicate' }
    }

    const label = incomingFilename || (typeof blob.name === 'string' && blob.name) || 'vald bild'
    return await requestDuplicateDecision(label, matches)
  }

  return {
    activePrompt,
    resolvePrompt,
    checkAndPromptDuplicateImage,
  }
}
