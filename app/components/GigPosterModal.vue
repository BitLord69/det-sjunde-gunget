<script setup lang="ts">
import type { Gig } from '~/types'
import {
  bandPhotos,
  downloadBlankSunburstTemplate,
  getPosterDimensions,
  posterFonts,
  posterThemes as themes,
  renderGigPosterToCanvas,
  type GigPosterItem,
  type PosterFontKey,
  type PosterFontOption,
  type PosterFormatKey,
  type PosterPhotoFilter,
  type PosterThemeKey,
} from '~/utils/gig-poster-canvas'

import {
  dataUrlToBlob,
  prepareLocalSourcePhotoForStudio,
  revokeObjectUrlSafe,
} from '~/utils/pending-media'

interface GalleryPhotoItem {
  id: string
  url: string
  title?: string | null
}

const props = defineProps<{
  modelValue: boolean
  gig: GigPosterItem | null
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'posterSaved', gigId: string, posterUrl: string, updatedAt?: string): void
  (e: 'reloadGig', fresh: Gig): void
}>()

const isOpen = computed({
  get: () => props.modelValue,
  set: (val) => emit('update:modelValue', val),
})

const dialogRef = ref<HTMLElement | null>(null)
const closeButtonRef = ref<HTMLButtonElement | null>(null)
const isPosterModalActive = computed(() => Boolean(isOpen.value && props.gig))

useModalFocusTrap(isPosterModalActive, dialogRef, {
  onClose: () => {
    isOpen.value = false
  },
  initialFocusRef: closeButtonRef,
})

// Load the 7 vintage poster display fonts on-demand only when Poster Studio is opened
const hasOpenedOnce = ref(false)
watch(isOpen, (val) => {
  if (val) hasOpenedOnce.value = true
}, { immediate: true })

useHead(() => ({
  link: hasOpenedOnce.value
    ? [
        {
          key: 'gig-poster-vintage-fonts',
          rel: 'stylesheet',
          href: 'https://fonts.googleapis.com/css2?family=Calistoga&family=Caprasimo&family=Lemon&family=Oleo+Script:wght@700&family=Poetsen+One&family=Righteous&family=Rye&display=swap',
        },
      ]
    : [],
}))

const canvasRef = ref<HTMLCanvasElement | null>(null)
const isGenerating = ref(false)
const copyToast = ref(false)
const fileInputRef = ref<HTMLInputElement | null>(null)

// Admin auth & upload for direct Story broadcasting & saving poster
const { adminUser } = useAdminAuth()
const { uploadAdminFile, resetUploadOperation } = useAdminUpload('gig-poster-studio')
const isPublishingStory = ref(false)
const storyPublishResult = ref<{ success: boolean; message: string } | null>(null)
const isSavingOfficialPoster = ref(false)
const isReloadingGig = ref(false)
const officialPosterSavedResult = ref<{ success: boolean; message: string } | null>(null)

// Fetch site gallery photos for user selection
const { data: galleryItems } = useFetch<GalleryPhotoItem[]>('/api/gallery', {
  query: { category: 'photo' },
  default: () => [],
})

// Poster Settings
const selectedTheme = ref<PosterThemeKey>('sunburst')
const selectedFormat = ref<PosterFormatKey>('a4')
const selectedFont = ref<PosterFontKey>('poetsen')
const topPresenter = ref('')
const headline = ref('LIVE PÅ SCEN')
const subheadline = ref("ÄKTA BLUES & SVÄNGIG ROCK 'N' ROLL")
const customNotes = ref('')
const includeBandMembers = ref(true)

const activeFontOption = computed<PosterFontOption>(() => {
  return posterFonts.find((f) => f.key === selectedFont.value) || posterFonts[0]!
})

// Band Logo & Photo Customization
const useBandLogo = ref(true)
const logoSize = ref<'normal' | 'large'>('large')
const imageSource = ref<'photoshoot' | 'gallery' | 'library' | 'upload' | 'ai' | 'none'>('none')
const selectedBandPhoto = ref('/media/band/21..7de Gunget photoshoot1 21-6 26-3.jpg')
const selectedGalleryPhoto = ref('')
const selectedLibraryPhoto = ref<{ url: string; name: string } | null>(null)
const showLibraryPicker = ref(false)
const customUploadedPhoto = ref<string | null>(null)

const onLibraryPhotoSelected = (image: { url: string; name: string }) => {
  selectedLibraryPhoto.value = { url: image.url, name: image.name }
  imageSource.value = 'library'
}
const photoFilter = ref<PosterPhotoFilter>('vintage')

const selectThemeOption = (key: PosterThemeKey) => {
  selectedTheme.value = key
  if (key === 'sunburst') {
    imageSource.value = 'none'
  } else if (imageSource.value === 'none') {
    imageSource.value = 'photoshoot'
  }
}

// Gemini AI Poster Generator State
const aiPosterPreset = ref<'club' | 'stage' | 'folkpark' | 'rockbar' | 'chicago' | 'custom'>('club')
const aiPosterCustomPrompt = ref('')
const aiPosterIncludeBand = ref(false)
const isGeneratingPosterAi = ref(false)
const aiPosterError = ref<string | null>(null)
const aiGeneratedPosterImageUrl = ref<string | null>(null)

// Active photo URL computed
const activePhotoUrl = computed(() => {
  if (imageSource.value === 'none') return null
  if (imageSource.value === 'photoshoot') return selectedBandPhoto.value
  if (imageSource.value === 'gallery') return selectedGalleryPhoto.value || galleryItems.value?.[0]?.url || null
  if (imageSource.value === 'library') return selectedLibraryPhoto.value?.url || null
  if (imageSource.value === 'upload') return customUploadedPhoto.value
  if (imageSource.value === 'ai') return aiGeneratedPosterImageUrl.value
  return null
})

// Format dimensions
const dimensions = computed(() => getPosterDimensions(selectedFormat.value))

// Handle Custom Photo Upload (Zero premature upload — local browser object URL only; latest-wins race guard)
let customPhotoSelectionSeq = 0
const onFileUpload = async (e: Event) => {
  const target = e.target as HTMLInputElement
  const file = target.files?.[0]
  target.value = ''
  if (!file) return

  const seq = ++customPhotoSelectionSeq
  const gigIdAtStart = props.gig?.id
  try {
    const prepared = await prepareLocalSourcePhotoForStudio(file)
    if (seq !== customPhotoSelectionSeq || !isOpen.value || props.gig?.id !== gigIdAtStart) {
      revokeObjectUrlSafe(prepared.objectUrl)
      return
    }
    revokeObjectUrlSafe(customUploadedPhoto.value)
    customUploadedPhoto.value = prepared.objectUrl
    imageSource.value = 'upload'
    aiPosterError.value = null
  } catch (err: unknown) {
    if (seq !== customPhotoSelectionSeq || !isOpen.value) return
    aiPosterError.value = err instanceof Error ? err.message : 'Kunde inte läsa vald bildfil.'
  }
}

let posterAiAbortController: AbortController | null = null
let posterAiSequence = 0
let lastUploadedPosterSignature = ''
let lastUploadedPosterUrl: string | null = null
let pendingPosterOpSignature = ''
let pendingPosterUploadOpId: string | null = null
let lastUploadedStorySignature = ''
let lastUploadedStoryUrl: string | null = null
let pendingStoryOpSignature = ''
let pendingStoryUploadOpId: string | null = null
const expectedGigUpdatedAt = ref<string | null>(null)
const posterConflictDetected = ref(false)
const posterConflictMessage = ref<string | null>(null)
const posterConflictLatestUpdatedAt = ref<string | null>(null)
const hasCachedUploadedPoster = ref(false)

let studioGeneration = 0
let currentRenderId = 0

const cleanupPosterTemporaryResources = () => {
  if (posterAiAbortController) {
    posterAiAbortController.abort()
    posterAiAbortController = null
  }
  posterAiSequence += 1
  customPhotoSelectionSeq += 1
  isGeneratingPosterAi.value = false
  revokeObjectUrlSafe(customUploadedPhoto.value)
  customUploadedPhoto.value = null
  revokeObjectUrlSafe(aiGeneratedPosterImageUrl.value)
  aiGeneratedPosterImageUrl.value = null
  lastUploadedPosterSignature = ''
  lastUploadedPosterUrl = null
  hasCachedUploadedPoster.value = false
  pendingPosterOpSignature = ''
  pendingPosterUploadOpId = null
  lastUploadedStorySignature = ''
  lastUploadedStoryUrl = null
  pendingStoryOpSignature = ''
  pendingStoryUploadOpId = null
  posterConflictDetected.value = false
  posterConflictMessage.value = null
  posterConflictLatestUpdatedAt.value = null
  resetUploadOperation()
}

watch(
  [isOpen, () => props.gig?.id],
  ([open], [, previousId]) => {
    studioGeneration++
    currentRenderId++
    isSavingOfficialPoster.value = false
    isPublishingStory.value = false
    isReloadingGig.value = false
    officialPosterSavedResult.value = null
    storyPublishResult.value = null
    expectedGigUpdatedAt.value = props.gig?.updatedAt ? new Date(props.gig.updatedAt).toISOString() : null
    if (import.meta.client) {
      document.body.style.overflow = open ? 'hidden' : ''
    }
    if (!open || (previousId && previousId !== props.gig?.id)) {
      cleanupPosterTemporaryResources()
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  studioGeneration++
  currentRenderId++
  cleanupPosterTemporaryResources()
  if (import.meta.client) {
    document.body.style.overflow = ''
  }
})

const triggerFileUpload = () => {
  fileInputRef.value?.click()
}

// Draw the authentic vintage poster on Canvas
const drawPoster = async () => {
  const renderId = ++currentRenderId
  const canvas = canvasRef.value
  if (!canvas || !props.gig) return

  await renderGigPosterToCanvas(
    canvas,
    props.gig,
    {
      selectedTheme: selectedTheme.value,
      selectedFormat: selectedFormat.value,
      fontOpt: activeFontOption.value,
      topPresenter: topPresenter.value,
      headline: headline.value,
      subheadline: subheadline.value,
      customNotes: customNotes.value,
      includeBandMembers: includeBandMembers.value,
      useBandLogo: useBandLogo.value,
      logoSize: logoSize.value,
      activePhotoUrl: activePhotoUrl.value,
      photoFilter: photoFilter.value,
    },
    () => renderId !== currentRenderId,
  )
  return renderId === currentRenderId
}

// Watchers to trigger redrawing
watch(
  [
    () => props.gig,
    selectedTheme,
    selectedFormat,
    selectedFont,
    topPresenter,
    headline,
    subheadline,
    customNotes,
    includeBandMembers,
    useBandLogo,
    logoSize,
    imageSource,
    selectedBandPhoto,
    selectedGalleryPhoto,
    selectedLibraryPhoto,
    customUploadedPhoto,
    aiGeneratedPosterImageUrl,
    photoFilter,
    isOpen,
  ],
  () => {
    if (isOpen.value && props.gig) {
      void drawPoster()
    }
  },
  { deep: true, flush: 'post' },
)

// Download PNG Image
const downloadPoster = () => {
  const canvas = canvasRef.value
  if (!canvas || !props.gig) return

  isGenerating.value = true
  try {
    const dataUrl = canvas.toDataURL('image/png')
    const link = document.createElement('a')
    const safeVenue = (props.gig.venue || 'gig').replace(/[^a-zA-Z0-9]/g, '_').toLowerCase()
    link.download = `affisch-det-7e-gunget-${safeVenue}-${selectedFormat.value}.png`
    link.href = dataUrl
    link.click()
  } finally {
    isGenerating.value = false
  }
}

// Copy to clipboard
const copyPosterToClipboard = async () => {
  const canvas = canvasRef.value
  if (!canvas) return

  try {
    canvas.toBlob(async (blob) => {
      if (!blob) return
      try {
        await navigator.clipboard.write([
          new ClipboardItem({ 'image/png': blob }),
        ])
        copyToast.value = true
        setTimeout(() => {
          copyToast.value = false
        }, 3000)
      } catch {
        downloadPoster()
      }
    }, 'image/png')
  } catch {
    downloadPoster()
  }
}

// Print Poster
const printPoster = () => {
  const canvas = canvasRef.value
  if (!canvas) return

  const dataUrl = canvas.toDataURL('image/png')
  const printWindow = window.open('', '_blank')
  if (!printWindow) return

  printWindow.document.write(`
    <!DOCTYPE html>
    <html>
      <head>
        <title>Affisch - Det 7:e Gunget</title>
        <style>
          @page { size: auto; margin: 0; }
          body { margin: 0; display: flex; align-items: center; justify-content: center; height: 100vh; background: #000; }
          img { max-width: 100%; max-height: 100vh; object-fit: contain; }
        </style>
      </head>
      <body>
        <img src="${dataUrl}" onload="window.print();window.close();" />
      </body>
    </html>
  `)
  printWindow.document.close()
}

const buildCurrentArtworkSignature = (formatKind: 'a4' | 'story') => {
  return JSON.stringify({
    gigId: props.gig?.id || '',
    venue: props.gig?.venue,
    city: props.gig?.city,
    date: props.gig?.date,
    status: props.gig?.status,
    formatKind,
    theme: selectedTheme.value,
    font: selectedFont.value,
    topPresenter: topPresenter.value,
    headline: headline.value,
    subheadline: subheadline.value,
    customNotes: customNotes.value,
    includeBandMembers: includeBandMembers.value,
    useBandLogo: useBandLogo.value,
    logoSize: logoSize.value,
    activePhotoUrl: activePhotoUrl.value,
    photoFilter: photoFilter.value,
  })
}

// Publish directly as 24h Story to Facebook & Instagram (for admin)
const publishStory = async () => {
  if (!props.gig?.id || isPublishingStory.value || isSavingOfficialPoster.value) return
  isPublishingStory.value = true
  storyPublishResult.value = null

  const generation = studioGeneration
  const gigId = props.gig.id
  const storySignature = buildCurrentArtworkSignature('story')
  const current = () => generation === studioGeneration && isOpen.value &&
    selectedFormat.value === 'story' && storySignature === buildCurrentArtworkSignature('story')

  try {
    selectedFormat.value = 'story'
    await nextTick()
    if (!current() || !(await drawPoster()) || !current()) return
    const canvas = canvasRef.value
    if (!canvas) throw new Error('Ingen canvas tillgänglig')

    let uploadedUrl = lastUploadedStorySignature === storySignature ? lastUploadedStoryUrl : null

    if (!uploadedUrl) {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
      if (!current()) return
      if (!blob) throw new Error('Kunde inte läsa bild från canvas')

      const safeVenue = (props.gig.venue || 'gig').replace(/[^a-zA-Z0-9]/g, '_').toLowerCase()
      const file = new File([blob], `story-${safeVenue}.png`, { type: 'image/png', lastModified: 1 })
      if (pendingStoryOpSignature !== storySignature || !pendingStoryUploadOpId) {
        pendingStoryOpSignature = storySignature
        pendingStoryUploadOpId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `story-up-${crypto.randomUUID()}`
          : `story-up-${Date.now()}`
      }

      uploadedUrl = await uploadAdminFile(file, {
        uploadOperationId: pendingStoryUploadOpId,
        contextKey: `gig-story-${gigId}`,
        onOperationIdChange: (nextId) => {
          if (!current()) return
          pendingStoryUploadOpId = nextId || null
          if (!nextId) pendingStoryOpSignature = ''
        },
      })
      if (!current()) return
      if (!uploadedUrl) throw new Error('Kunde inte ladda upp affischen')
      lastUploadedStorySignature = storySignature
      lastUploadedStoryUrl = uploadedUrl
      pendingStoryOpSignature = ''
      pendingStoryUploadOpId = null
    }

    const res = await $fetch<{ success: boolean; social?: { success?: boolean; message?: string } }>('/api/admin/social/broadcast', {
      method: 'POST',
      body: {
        type: 'gig',
        id: gigId,
        imageUrl: uploadedUrl,
        isStory: true,
        customNotes: `Det 7:e Gunget live på ${props.gig.venue}, ${props.gig.city}!`,
      },
    })

    if (!current()) return
    if (res.social?.success) {
      storyPublishResult.value = {
        success: true,
        message: '✓ Publicerad som 24h Story på Facebook & Instagram!',
      }
    } else {
      storyPublishResult.value = {
        success: false,
        message: `⚠️ Kunde inte publicera Story: ${res.social?.message || 'Okänt fel'} (bilden är redan uppladdad och återanvänds vid omförsök)`,
      }
    }
  } catch (err: unknown) {
    if (!current()) return
    if (isUploadCancelledError(err)) return
    const errWithData = err as { data?: { message?: string } }
    const errorMsg =
      errWithData?.data?.message
        ? errWithData.data.message
        : err instanceof Error
          ? err.message
          : 'Ett serverfel uppstod vid Story-publicering'
    storyPublishResult.value = {
      success: false,
      message: `⚠️ ${errorMsg}`,
    }
  } finally {
    if (generation === studioGeneration) isPublishingStory.value = false
  }
}

const fetchLatestGig = async (gigId: string) => {
  const res = await $fetch<{ all?: Gig[] }>('/api/gigs', {
    headers: { 'Cache-Control': 'no-cache' },
  })
  const fresh = res?.all?.find((g) => g.id === gigId)
  if (!fresh?.updatedAt) throw new Error('Kunde inte läsa spelningens senaste version.')
  return { fresh, version: new Date(fresh.updatedAt).toISOString() }
}

const reloadLatestGigAfterConflict = async () => {
  if (!props.gig?.id || isReloadingGig.value || isSavingOfficialPoster.value) return
  const generation = studioGeneration
  isReloadingGig.value = true
  try {
    const { fresh, version } = await fetchLatestGig(props.gig.id)
    if (generation !== studioGeneration) return
    expectedGigUpdatedAt.value = version
    posterConflictDetected.value = false
    posterConflictMessage.value = null
    posterConflictLatestUpdatedAt.value = null
    emit('reloadGig', fresh)
    officialPosterSavedResult.value = {
      success: true,
      message: '✓ Senaste versionen av spelningen är inläst. Dina affischändringar finns kvar — granska och spara när du är redo.',
    }
  } catch {
    if (generation !== studioGeneration) return
    posterConflictMessage.value = 'Kunde inte läsa in senaste versionen. Försök igen.'
  } finally {
    if (generation === studioGeneration) isReloadingGig.value = false
  }
}

// Save currently composed poster as the official poster for this gig
const saveAsOfficialPoster = async (options?: { overwriteAfterConflict?: boolean }) => {
  if (!props.gig?.id || isSavingOfficialPoster.value || isReloadingGig.value || isPublishingStory.value) return
  isSavingOfficialPoster.value = true
  officialPosterSavedResult.value = null

  const generation = studioGeneration
  const gigId = props.gig.id
  const posterSignature = buildCurrentArtworkSignature('a4')
  const current = () => generation === studioGeneration && isOpen.value &&
    selectedFormat.value === 'a4' && posterSignature === buildCurrentArtworkSignature('a4')
  let tokenToUse = expectedGigUpdatedAt.value
  let savingMetadata = false

  try {
    selectedFormat.value = 'a4'
    await nextTick()
    if (!current() || !(await drawPoster()) || !current()) return
    const canvas = canvasRef.value
    if (!canvas) throw new Error('Ingen canvas tillgänglig')

    let uploadedUrl = lastUploadedPosterSignature === posterSignature ? lastUploadedPosterUrl : null

    if (!uploadedUrl) {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
      if (!current()) return
      if (!blob) throw new Error('Kunde inte läsa bild från canvas')

      const safeVenue = (props.gig.venue || 'gig').replace(/[^a-zA-Z0-9]/g, '_').toLowerCase()
      const file = new File([blob], `affisch-${safeVenue}.png`, { type: 'image/png', lastModified: 1 })

      if (pendingPosterOpSignature !== posterSignature || !pendingPosterUploadOpId) {
        pendingPosterOpSignature = posterSignature
        pendingPosterUploadOpId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `poster-up-${crypto.randomUUID()}`
          : `poster-up-${Date.now()}`
      }
      uploadedUrl = await uploadAdminFile(file, {
        uploadOperationId: pendingPosterUploadOpId,
        contextKey: `gig-poster-${gigId}`,
        onOperationIdChange: (nextId) => {
          if (!current()) return
          pendingPosterUploadOpId = nextId || null
          if (!nextId) pendingPosterOpSignature = ''
        },
      })
      if (!current()) return
      if (!uploadedUrl) throw new Error('Kunde inte ladda upp affischen')
      lastUploadedPosterSignature = posterSignature
      lastUploadedPosterUrl = uploadedUrl
      hasCachedUploadedPoster.value = true
      pendingPosterOpSignature = ''
      pendingPosterUploadOpId = null
    }

    if (options?.overwriteAfterConflict) {
      tokenToUse = posterConflictLatestUpdatedAt.value || (await fetchLatestGig(gigId)).version
    }
    if (!current()) return
    if (!tokenToUse) throw new Error('Spelningens version saknas. Läs in spelningen igen.')
    savingMetadata = true
    const saveRes = await $fetch<{ success: boolean; updatedAt?: string }>('/api/admin/gigs/poster', {
      method: 'POST',
      body: {
        gigId: gigId,
        posterUrl: uploadedUrl,
        expectedUpdatedAt: tokenToUse,
      },
    })

    if (!current()) return
    if (saveRes?.updatedAt) {
      expectedGigUpdatedAt.value = saveRes.updatedAt
    }
    posterConflictDetected.value = false
    posterConflictMessage.value = null
    posterConflictLatestUpdatedAt.value = null
    emit('posterSaved', gigId, uploadedUrl, saveRes?.updatedAt)

    officialPosterSavedResult.value = {
      success: true,
      message: '✓ Sparad som officiell affisch för giget!',
    }
  } catch (err: unknown) {
    if (!current()) return
    if (isUploadCancelledError(err)) return
    const errWithData = err as {
      statusCode?: number
      status?: number
      data?: {
        statusCode?: number
        message?: string
        data?: { code?: string; currentUpdatedAt?: string }
      }
    }
    const status = errWithData?.statusCode ?? errWithData?.status ?? errWithData?.data?.statusCode
    const errorMsg =
      errWithData?.data?.message
        ? errWithData.data.message
        : err instanceof Error
          ? err.message
          : 'Kunde inte spara affischen'
    if (savingMetadata && status === 409 && errWithData.data?.data?.code === 'CONFLICT') {
      // NEVER silently overwrite expectedGigUpdatedAt on 409 — require explicit user choice!
      posterConflictDetected.value = true
      posterConflictMessage.value = errorMsg || 'En annan administratör har uppdaterat spelningen sedan du öppnade affischstudion.'
      posterConflictLatestUpdatedAt.value = errWithData?.data?.data?.currentUpdatedAt || null
    }
    officialPosterSavedResult.value = {
      success: false,
      message: `⚠️ ${errorMsg}`,
    }
  } finally {
    if (generation === studioGeneration) isSavingOfficialPoster.value = false
  }
}

// Generate AI Background Artwork via Gemini / Fallback (Temporary Preview ONLY — ZERO permanent upload)
const generatePosterWithAi = async () => {
  if (!props.gig) return
  if (posterAiAbortController) {
    posterAiAbortController.abort()
    posterAiAbortController = null
  }
  const controller = new AbortController()
  posterAiAbortController = controller
  const seq = ++posterAiSequence
  const gigIdAtStart = props.gig.id

  const isStale = () => {
    return (
      seq !== posterAiSequence
      || !isOpen.value
      || props.gig?.id !== gigIdAtStart
      || controller.signal.aborted
    )
  }

  isGeneratingPosterAi.value = true
  aiPosterError.value = null

  try {
    const res = await $fetch<{
      success: boolean
      temporary?: boolean
      previewDataUrl?: string
      imageUrl?: string
      prompt: string
      engine: string
    }>('/api/admin/gigs/generate-poster-ai', {
      method: 'POST',
      signal: controller.signal,
      body: {
        venue: props.gig.venue,
        city: props.gig.city,
        motifPreset: aiPosterPreset.value,
        customPrompt: aiPosterPreset.value === 'custom' ? aiPosterCustomPrompt.value : undefined,
        includeBand: aiPosterIncludeBand.value,
        format: selectedFormat.value,
      },
    })

    if (isStale()) return

    const previewData = res.previewDataUrl || res.imageUrl
    if (res.success && previewData && previewData.startsWith('data:image/')) {
      const blob = dataUrlToBlob(previewData)
      const objectUrl = URL.createObjectURL(blob)
      revokeObjectUrlSafe(aiGeneratedPosterImageUrl.value)
      aiGeneratedPosterImageUrl.value = objectUrl
      imageSource.value = 'ai'
      await nextTick()
      await drawPoster()
    } else {
      aiPosterError.value = 'Förhandsvisningen kunde inte skapas. Försök igen.'
    }
  } catch (err: unknown) {
    if (isStale()) return
    const errName = (err as { name?: string })?.name
    if (errName === 'AbortError') return
    const errorObj = err as { statusCode?: number; data?: { statusCode?: number; statusMessage?: string; message?: string }; message?: string }
    const isAuth = errorObj?.statusCode === 401 || errorObj?.data?.statusCode === 401 || errorObj?.data?.statusMessage === 'Unauthorized'
    aiPosterError.value = isAuth
      ? 'Inloggningen har löpt ut. Logga in igen i en ny flik för att skapa AI-bild.'
      : (errorObj?.data?.message || errorObj?.data?.statusMessage || errorObj?.message || 'Förhandsvisningen kunde inte skapas. Försök igen.')
  } finally {
    if (seq === posterAiSequence) {
      if (posterAiAbortController === controller) {
        posterAiAbortController = null
      }
      isGeneratingPosterAi.value = false
    }
  }
}
</script>

<template>
  <div
    v-if="isOpen && gig"
    ref="dialogRef"
    role="dialog"
    aria-modal="true"
    aria-label="Vintage Gig-affisch Studio"
    tabindex="-1"
    class="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex items-center justify-center p-3 sm:p-6 overflow-y-auto"
    @click.self="isOpen = false"
  >
    <div class="stage-card p-5 sm:p-7 rounded-3xl border border-primary/40 shadow-2xl max-w-6xl w-full bg-base-100 space-y-5 my-4 max-h-[94vh] flex flex-col">
      <!-- Header -->
      <div class="flex items-center justify-between border-b border-primary/20 pb-3 shrink-0">
        <div>
          <h2 class="font-heading text-xl sm:text-2xl text-primary font-bold flex items-center gap-2">
            <span>🎨</span>
            <span>Vintage Gig-affisch Studio</span>
          </h2>
          <p class="text-xs text-base-content/70">
            Skapa retro konsertaffischer för {{ gig.venue }} i {{ gig.city }}. Med officiell logotyp, bandfoto eller eget motiv.
          </p>
        </div>
        <button
          ref="closeButtonRef"
          type="button"
          class="btn btn-ghost btn-sm btn-circle text-lg"
          aria-label="Stäng affischstudio"
          @click="isOpen = false"
        >
          ✕
        </button>
      </div>

      <!-- Main Layout: Controls Left, Live Canvas Right -->
      <div class="grid lg:grid-cols-[1.15fr_1.25fr] gap-6 overflow-y-auto pr-1 flex-1 min-h-0 items-start">
        <!-- Controls Panel Left -->
        <div class="space-y-4 text-xs">
          <!-- 1. Theme & Format -->
          <div class="space-y-2 p-3.5 rounded-2xl bg-base-200/60 border border-primary/20">
            <div class="flex items-center justify-between gap-2">
              <label class="font-bold text-secondary uppercase tracking-wider text-[11px]">
                1. Retrostil & Format
              </label>
              <button
                v-if="selectedTheme === 'sunburst'"
                type="button"
                class="btn btn-ghost btn-xs text-[10px] text-primary hover:bg-primary/15 rounded-lg h-6 min-h-0 px-2 font-bold"
                title="Ladda ner den rengjorda affischmallen helt utan text"
                @click="downloadBlankSunburstTemplate"
              >
                📥 Ladda ner ren mall (utan text)
              </button>
            </div>

            <!-- Theme Buttons -->
            <div class="grid grid-cols-2 gap-2">
              <button
                v-for="(tItem, key) in themes"
                :key="key"
                type="button"
                class="p-2 rounded-xl border text-left transition-all flex items-center gap-2.5 cursor-pointer text-xs"
                :class="[
                  selectedTheme === key
                    ? 'border-primary bg-primary/10 shadow-md font-bold'
                    : 'border-base-content/10 bg-base-200/60 hover:bg-base-200',
                  key === 'sunburst' ? 'col-span-2' : '',
                ]"
                @click="selectThemeOption(key)"
              >
                <div class="w-4 h-4 rounded-full border border-base-content/20 shrink-0" :style="{ backgroundColor: tItem.primary }" />
                <span class="truncate">{{ tItem.name }}</span>
                <span v-if="key === 'sunburst'" class="ml-auto badge badge-xs badge-primary font-mono">★ Favorit</span>
              </button>
            </div>

            <!-- Format Buttons -->
            <div class="grid grid-cols-3 gap-2 pt-1">
              <button
                type="button"
                class="py-2 px-2.5 rounded-xl border text-center transition-all cursor-pointer font-bold text-xs"
                :class="selectedFormat === 'a4' ? 'border-primary bg-primary/15 text-primary' : 'border-base-content/10 bg-base-200/60 text-base-content/70'"
                @click="selectedFormat = 'a4'"
              >
                📄 Affisch (3:4)
              </button>
              <button
                type="button"
                class="py-2 px-2.5 rounded-xl border text-center transition-all cursor-pointer font-bold text-xs"
                :class="selectedFormat === 'story' ? 'border-primary bg-primary/15 text-primary' : 'border-base-content/10 bg-base-200/60 text-base-content/70'"
                @click="selectedFormat = 'story'"
              >
                📱 Story (9:16)
              </button>
              <button
                type="button"
                class="py-2 px-2.5 rounded-xl border text-center transition-all cursor-pointer font-bold text-xs"
                :class="selectedFormat === 'square' ? 'border-primary bg-primary/15 text-primary' : 'border-base-content/10 bg-base-200/60 text-base-content/70'"
                @click="selectedFormat = 'square'"
              >
                ⬛ Kvadrat (1:1)
              </button>
            </div>

            <!-- Font Selector Dropdown (7 Vintage & Rounded Fonts) -->
            <div class="pt-1.5 space-y-1">
              <div class="flex items-center justify-between">
                <label class="font-semibold text-base-content/80 text-[11px] flex items-center gap-1.5">
                  <span>🔤</span>
                  <span>Affisch-typsnitt (7 rundade vintage-stilar)</span>
                </label>
                <span class="text-[10px] font-mono text-primary font-bold">
                  {{ activeFontOption.name }}
                </span>
              </div>
              <select
                v-model="selectedFont"
                class="select select-bordered select-sm w-full bg-base-100 text-xs font-semibold rounded-xl border-primary/30 focus:border-primary"
                :style="{ fontFamily: `'${activeFontOption.family}', sans-serif`, fontWeight: activeFontOption.weight }"
              >
                <option
                  v-for="fOpt in posterFonts"
                  :key="fOpt.key"
                  :value="fOpt.key"
                  :style="{ fontFamily: `'${fOpt.family}', sans-serif`, fontWeight: fOpt.weight }"
                >
                  {{ fOpt.label }}
                </option>
              </select>
            </div>
          </div>

          <!-- 2. Band Logo & Image Controls -->
          <div class="space-y-3 p-3.5 rounded-2xl bg-base-200/60 border border-primary/20">
            <div class="flex items-center justify-between flex-wrap gap-2">
              <label class="font-bold text-secondary uppercase tracking-wider text-[11px]">
                2. Logotyp & Bandfoto
              </label>
              <div class="flex items-center gap-2.5">
                <div v-if="useBandLogo" class="flex items-center gap-1 bg-base-300/80 p-0.5 rounded-lg text-[10px]">
                  <button
                    type="button"
                    class="px-2 py-0.5 rounded-md font-bold transition-all cursor-pointer"
                    :class="logoSize === 'large' ? 'bg-primary text-primary-content shadow-xs' : 'text-base-content/60 hover:text-base-content'"
                    @click="logoSize = 'large'"
                  >
                    Stor
                  </button>
                  <button
                    type="button"
                    class="px-2 py-0.5 rounded-md font-bold transition-all cursor-pointer"
                    :class="logoSize === 'normal' ? 'bg-primary text-primary-content shadow-xs' : 'text-base-content/60 hover:text-base-content'"
                    @click="logoSize = 'normal'"
                  >
                    Mellan
                  </button>
                </div>
                <label class="flex items-center gap-1.5 cursor-pointer text-xs font-bold text-primary">
                  <input
                    v-model="useBandLogo"
                    type="checkbox"
                    class="checkbox checkbox-primary checkbox-xs"
                  >
                  <span>Bandlogotyp</span>
                </label>
              </div>
            </div>

            <!-- Image Source Selector Tabs -->
            <div class="grid grid-cols-3 gap-1 p-1 bg-base-300/60 rounded-xl" :class="adminUser ? 'sm:grid-cols-6' : 'sm:grid-cols-5'">
              <button
                type="button"
                class="py-1.5 px-0.5 rounded-lg text-center font-bold text-[10px] transition-all cursor-pointer truncate"
                :class="imageSource === 'photoshoot' ? 'bg-primary text-primary-content shadow' : 'text-base-content/70 hover:text-base-content'"
                @click="imageSource = 'photoshoot'"
              >
                📸 Bandfoto
              </button>
              <button
                type="button"
                class="py-1.5 px-0.5 rounded-lg text-center font-bold text-[10px] transition-all cursor-pointer truncate"
                :class="imageSource === 'gallery' ? 'bg-primary text-primary-content shadow' : 'text-base-content/70 hover:text-base-content'"
                @click="imageSource = 'gallery'"
              >
                🖼️ Galleri
              </button>
              <button
                v-if="adminUser"
                type="button"
                class="py-1.5 px-0.5 rounded-lg text-center font-bold text-[10px] transition-all cursor-pointer truncate"
                :class="imageSource === 'library' ? 'bg-primary text-primary-content shadow' : 'text-base-content/70 hover:text-base-content'"
                @click="if (selectedLibraryPhoto) { imageSource = 'library' } else { showLibraryPicker = true }"
              >
                🗂️ Bibliotek
              </button>
              <button
                type="button"
                class="py-1.5 px-0.5 rounded-lg text-center font-bold text-[10px] transition-all cursor-pointer truncate"
                :class="imageSource === 'ai' ? 'bg-primary text-primary-content shadow ring-1 ring-primary' : 'text-base-content/70 hover:text-base-content'"
                @click="imageSource = 'ai'; if (!aiGeneratedPosterImageUrl) generatePosterWithAi()"
              >
                🤖 Gemini AI
              </button>
              <button
                type="button"
                class="py-1.5 px-0.5 rounded-lg text-center font-bold text-[10px] transition-all cursor-pointer truncate"
                :class="imageSource === 'upload' ? 'bg-primary text-primary-content shadow' : 'text-base-content/70 hover:text-base-content'"
                @click="triggerFileUpload"
              >
                📤 Egen bild
              </button>
              <button
                type="button"
                class="py-1.5 px-0.5 rounded-lg text-center font-bold text-[10px] transition-all cursor-pointer truncate"
                :class="imageSource === 'none' ? 'bg-primary text-primary-content shadow' : 'text-base-content/70 hover:text-base-content'"
                @click="imageSource = 'none'"
              >
                🚫 Ingen bild
              </button>
            </div>

            <!-- Hidden File Input for Custom Upload -->
            <input
              ref="fileInputRef"
              type="file"
              accept="image/*"
              class="hidden"
              @change="onFileUpload"
            >

            <!-- Source: Official Photoshoot Carousel -->
            <div v-if="imageSource === 'photoshoot'" class="space-y-1.5">
              <span class="text-[10px] text-base-content/60 font-semibold">Välj bandfoto från fotograferingen:</span>
              <div class="grid grid-cols-4 gap-2 max-h-36 overflow-y-auto p-1 bg-base-300/40 rounded-xl border border-primary/10">
                <button
                  v-for="(photo, idx) in bandPhotos"
                  :key="idx"
                  type="button"
                  class="group relative aspect-square rounded-lg overflow-hidden border-2 transition-all cursor-pointer"
                  :class="selectedBandPhoto === photo.url ? 'border-primary shadow-lg ring-2 ring-primary/40' : 'border-transparent opacity-65 hover:opacity-100'"
                  :title="photo.title"
                  @click="selectedBandPhoto = photo.url"
                >
                  <img :src="photo.url" :alt="photo.title" class="w-full h-full object-cover">
                  <div class="absolute inset-x-0 bottom-0 bg-black/70 py-0.5 px-1 text-[8px] text-center text-white truncate">
                    {{ photo.title }}
                  </div>
                </button>
              </div>
            </div>

            <!-- Source: Site Gallery -->
            <div v-else-if="imageSource === 'gallery'" class="space-y-1.5">
              <span class="text-[10px] text-base-content/60 font-semibold">Välj bland sajtens publicerade foton:</span>
              <div v-if="galleryItems && galleryItems.length" class="grid grid-cols-4 gap-2 max-h-36 overflow-y-auto p-1 bg-base-300/40 rounded-xl border border-primary/10">
                <button
                  v-for="item in galleryItems"
                  :key="item.id"
                  type="button"
                  class="group relative aspect-square rounded-lg overflow-hidden border-2 transition-all cursor-pointer"
                  :class="selectedGalleryPhoto === item.url ? 'border-primary shadow-lg ring-2 ring-primary/40' : 'border-transparent opacity-65 hover:opacity-100'"
                  :title="item.title || 'Galleribild'"
                  @click="selectedGalleryPhoto = item.url"
                >
                  <img :src="item.url" :alt="item.title || 'Galleribild'" class="w-full h-full object-cover">
                </button>
              </div>
              <div v-else class="text-xs text-base-content/50 italic py-2">
                Inga galleribilder hittades.
              </div>
            </div>

            <!-- Source: Admin Media Library (Admin only) -->
            <div v-else-if="adminUser && imageSource === 'library'" class="space-y-2">
              <div class="flex items-center gap-3 bg-base-300/50 p-2.5 rounded-xl border border-primary/20">
                <div v-if="selectedLibraryPhoto" class="w-14 h-14 rounded-lg overflow-hidden border border-primary/40 shrink-0">
                  <img :src="selectedLibraryPhoto.url" :alt="selectedLibraryPhoto.name" class="w-full h-full object-cover">
                </div>
                <div class="flex-1 min-w-0">
                  <p class="font-bold text-xs truncate">
                    {{ selectedLibraryPhoto ? selectedLibraryPhoto.name : 'Ingen bild vald än' }}
                  </p>
                  <p class="text-[10px] text-base-content/60">
                    Välj en verifierad bild från mediebiblioteket utan duplicering.
                  </p>
                </div>
                <button
                  type="button"
                  class="btn btn-primary btn-xs rounded-lg cursor-pointer whitespace-nowrap"
                  @click="showLibraryPicker = true"
                >
                  Välj från mediebiblioteket
                </button>
              </div>
            </div>

            <!-- Source: Custom Upload Preview -->
            <div v-else-if="imageSource === 'upload'" class="space-y-2">
              <div class="flex items-center gap-3 bg-base-300/50 p-2.5 rounded-xl border border-primary/20">
                <div v-if="customUploadedPhoto" class="w-14 h-14 rounded-lg overflow-hidden border border-primary/40 shrink-0">
                  <img :src="customUploadedPhoto" alt="Uppladdad bild" class="w-full h-full object-cover">
                </div>
                <div class="flex-1 min-w-0">
                  <p class="font-bold text-xs truncate">
                    {{ customUploadedPhoto ? 'Egen bild laddad' : 'Ingen bild vald än' }}
                  </p>
                  <p class="text-[10px] text-base-content/60">
                    Ladda upp valfritt foto eller tidigare affisch (PNG/JPG).
                  </p>
                </div>
                <button
                  type="button"
                  class="btn btn-primary btn-xs rounded-lg"
                  @click="triggerFileUpload"
                >
                  Välj fil
                </button>
              </div>
            </div>

            <!-- Source: Gemini AI Artwork -->
            <div v-else-if="imageSource === 'ai'" class="space-y-2.5 p-3 bg-base-300/40 rounded-xl border border-primary/20">
              <div class="flex items-center justify-between">
                <span class="text-[11px] font-bold text-secondary flex items-center gap-1.5">
                  <span>🤖</span>
                  <span>Välj motiv & stämning för spelningen:</span>
                </span>
                <span v-if="aiGeneratedPosterImageUrl" class="badge badge-xs badge-primary font-mono font-bold">
                  ✓ AI-bild aktiv
                </span>
              </div>

              <!-- Preset motif options -->
              <div class="grid grid-cols-3 gap-1.5 text-[10px] font-mono">
                <button
                  type="button"
                  class="p-1.5 rounded-lg border text-left transition-all cursor-pointer flex flex-col gap-0.5"
                  :class="aiPosterPreset === 'club' ? 'bg-primary/20 border-primary text-primary font-bold shadow-sm' : 'border-white/10 hover:border-primary/40 text-base-content/80 bg-base-200/50'"
                  :disabled="isGeneratingPosterAi"
                  @click="aiPosterPreset = 'club'; generatePosterWithAi()"
                >
                  <span class="text-sm">🎷</span>
                  <span class="font-bold">Bluesklubb</span>
                  <span class="text-[8px] opacity-70">Rökigt 70-tal Chicago</span>
                </button>

                <button
                  type="button"
                  class="p-1.5 rounded-lg border text-left transition-all cursor-pointer flex flex-col gap-0.5"
                  :class="aiPosterPreset === 'stage' ? 'bg-primary/20 border-primary text-primary font-bold shadow-sm' : 'border-white/10 hover:border-primary/40 text-base-content/80 bg-base-200/50'"
                  :disabled="isGeneratingPosterAi"
                  @click="aiPosterPreset = 'stage'; generatePosterWithAi()"
                >
                  <span class="text-sm">🎸</span>
                  <span class="font-bold">Scen & Stärkare</span>
                  <span class="text-[8px] opacity-70">Fender/Marshall rör</span>
                </button>

                <button
                  type="button"
                  class="p-1.5 rounded-lg border text-left transition-all cursor-pointer flex flex-col gap-0.5"
                  :class="aiPosterPreset === 'folkpark' ? 'bg-primary/20 border-primary text-primary font-bold shadow-sm' : 'border-white/10 hover:border-primary/40 text-base-content/80 bg-base-200/50'"
                  :disabled="isGeneratingPosterAi"
                  @click="aiPosterPreset = 'folkpark'; generatePosterWithAi()"
                >
                  <span class="text-sm">🌲</span>
                  <span class="font-bold">Svensk Folkpark</span>
                  <span class="text-[8px] opacity-70">Skymning & lyktor</span>
                </button>

                <button
                  type="button"
                  class="p-1.5 rounded-lg border text-left transition-all cursor-pointer flex flex-col gap-0.5"
                  :class="aiPosterPreset === 'rockbar' ? 'bg-primary/20 border-primary text-primary font-bold shadow-sm' : 'border-white/10 hover:border-primary/40 text-base-content/80 bg-base-200/50'"
                  :disabled="isGeneratingPosterAi"
                  @click="aiPosterPreset = 'rockbar'; generatePosterWithAi()"
                >
                  <span class="text-sm">🍻</span>
                  <span class="font-bold">Svettig Rockbar</span>
                  <span class="text-[8px] opacity-70">Träpanel & neonljus</span>
                </button>

                <button
                  type="button"
                  class="p-1.5 rounded-lg border text-left transition-all cursor-pointer flex flex-col gap-0.5"
                  :class="aiPosterPreset === 'chicago' ? 'bg-primary/20 border-primary text-primary font-bold shadow-sm' : 'border-white/10 hover:border-primary/40 text-base-content/80 bg-base-200/50'"
                  :disabled="isGeneratingPosterAi"
                  @click="aiPosterPreset = 'chicago'; generatePosterWithAi()"
                >
                  <span class="text-sm">🏙️</span>
                  <span class="font-bold">Chicago Alley</span>
                  <span class="text-[8px] opacity-70">Natt, regn & neon</span>
                </button>

                <button
                  type="button"
                  class="p-1.5 rounded-lg border text-left transition-all cursor-pointer flex flex-col gap-0.5"
                  :class="aiPosterPreset === 'custom' ? 'bg-primary/20 border-primary text-primary font-bold shadow-sm' : 'border-white/10 hover:border-primary/40 text-base-content/80 bg-base-200/50'"
                  :disabled="isGeneratingPosterAi"
                  @click="aiPosterPreset = 'custom'"
                >
                  <span class="text-sm">✍️</span>
                  <span class="font-bold">Egen idé</span>
                  <span class="text-[8px] opacity-70">Skriv egen prompt</span>
                </button>
              </div>

              <!-- Custom prompt input -->
              <div v-if="aiPosterPreset === 'custom'" class="pt-1">
                <input
                  v-model="aiPosterCustomPrompt"
                  type="text"
                  placeholder="Beskriv scenen (t.ex. Bluesfestival i solnedgång vid havet...)"
                  class="input input-bordered input-xs w-full font-mono text-[11px] bg-base-100"
                  @keydown.enter.prevent="generatePosterWithAi"
                >
              </div>

              <!-- Include band members likeness toggle -->
              <div class="flex items-center justify-between pt-1 border-t border-primary/10">
                <div>
                  <label class="text-[11px] font-bold text-base-content/80 flex items-center gap-1.5 cursor-pointer">
                    <input
                      v-model="aiPosterIncludeBand"
                      type="checkbox"
                      class="checkbox checkbox-primary checkbox-xs"
                      :disabled="isGeneratingPosterAi"
                      @change="generatePosterWithAi"
                    >
                    <span>Generera bandmedlemmarna på scenen</span>
                  </label>
                  <p class="text-[9px] text-base-content/50 ml-5">
                    Använder referensfoto av Janis, Marcus, Bosse och Jonas.
                  </p>
                </div>
              </div>

              <!-- Error Alert if any -->
              <div v-if="aiPosterError" class="p-2 bg-error/15 border border-error/40 rounded-lg text-error text-[10px] font-bold">
                ⚠️ {{ aiPosterError }}
              </div>

              <!-- Generate Button & Action -->
              <div class="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  class="btn btn-primary btn-xs rounded-lg font-bold flex-1 flex items-center justify-center gap-1.5 shadow cursor-pointer"
                  :disabled="isGeneratingPosterAi"
                  @click="generatePosterWithAi"
                >
                  <span v-if="isGeneratingPosterAi" class="loading loading-spinner loading-xs" />
                  <span v-else>✨</span>
                  <span>{{ isGeneratingPosterAi ? 'Genererar AI-affischbild...' : (aiGeneratedPosterImageUrl ? '🎲 Generera ny AI-variant' : 'Skapa AI-affischbild') }}</span>
                </button>
              </div>
            </div>

            <!-- Photo Filter Selector (only if photo active) -->
            <div v-if="imageSource !== 'none'" class="space-y-1.5 pt-1 border-t border-primary/10">
              <span class="text-[10px] text-secondary font-bold uppercase tracking-wider">Bildfilter & färgton:</span>
              <div class="grid grid-cols-4 gap-1.5">
                <button
                  type="button"
                  class="py-1 px-1 rounded-lg border text-center font-bold text-[10px] transition-all cursor-pointer truncate"
                  :class="photoFilter === 'vintage' ? 'border-primary bg-primary/20 text-primary' : 'border-base-content/10 bg-base-200 text-base-content/70'"
                  @click="photoFilter = 'vintage'"
                >
                  🌾 Sepia
                </button>
                <button
                  type="button"
                  class="py-1 px-1 rounded-lg border text-center font-bold text-[10px] transition-all cursor-pointer truncate"
                  :class="photoFilter === 'bw' ? 'border-primary bg-primary/20 text-primary' : 'border-base-content/10 bg-base-200 text-base-content/70'"
                  @click="photoFilter = 'bw'"
                >
                  🎬 Svartvit
                </button>
                <button
                  type="button"
                  class="py-1 px-1 rounded-lg border text-center font-bold text-[10px] transition-all cursor-pointer truncate"
                  :class="photoFilter === 'duotone' ? 'border-primary bg-primary/20 text-primary' : 'border-base-content/10 bg-base-200 text-base-content/70'"
                  @click="photoFilter = 'duotone'"
                >
                  🎨 Tematon
                </button>
                <button
                  type="button"
                  class="py-1 px-1 rounded-lg border text-center font-bold text-[10px] transition-all cursor-pointer truncate"
                  :class="photoFilter === 'natural' ? 'border-primary bg-primary/20 text-primary' : 'border-base-content/10 bg-base-200 text-base-content/70'"
                  @click="photoFilter = 'natural'"
                >
                  ✨ Naturlig
                </button>
              </div>
            </div>
          </div>

          <PosterTextAndActionsPanel
            v-model:top-presenter="topPresenter"
            v-model:headline="headline"
            v-model:subheadline="subheadline"
            v-model:custom-notes="customNotes"
            v-model:include-band-members="includeBandMembers"
            :selected-theme="selectedTheme"
            :poster-url="gig.posterUrl"
            :is-admin="Boolean(adminUser)"
            :is-generating="isGenerating"
            :is-saving-official-poster="isSavingOfficialPoster"
            :is-publishing-story="isPublishingStory"
            :copy-toast="copyToast"
            :official-poster-saved-result="officialPosterSavedResult"
            :story-publish-result="storyPublishResult"
            :poster-conflict-message="posterConflictMessage"
            :has-cached-uploaded-poster="hasCachedUploadedPoster"
            :is-reloading-gig="isReloadingGig"
            @save-official="saveAsOfficialPoster()"
            @reload-latest-gig="reloadLatestGigAfterConflict"
            @overwrite-official-after-conflict="saveAsOfficialPoster({ overwriteAfterConflict: true })"
            @publish-story="publishStory"
            @download="downloadPoster"
            @copy="copyPosterToClipboard"
            @print="printPoster"
          />
        </div>

        <!-- Live Canvas Preview Right -->
        <div class="flex flex-col items-center justify-center bg-base-300/40 p-4 rounded-2xl border border-primary/20 lg:sticky lg:top-0">
          <div class="text-[10px] uppercase font-mono font-bold text-base-content/60 pb-2 flex items-center gap-2">
            <span>Förhandsgranskning: {{ dimensions.label }}</span>
            <span>•</span>
            <span>{{ dimensions.width }} × {{ dimensions.height }} px</span>
          </div>

          <div class="max-w-full max-h-[60vh] flex items-center justify-center overflow-hidden rounded-xl shadow-2xl border border-primary/30 bg-black/50">
            <canvas
              ref="canvasRef"
              class="w-auto h-auto max-h-[60vh] max-w-full object-contain"
            />
          </div>
        </div>
      </div>

      <!-- Footer -->
      <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-primary/20 shrink-0">
        <span class="text-xs text-base-content/60">
          Tips: Ladda ner som Story (9:16) för Instagram & Facebook, eller Affisch (3:4) för utskrift!
        </span>
        <button
          type="button"
          class="btn btn-ghost btn-sm rounded-xl font-bold"
          @click="isOpen = false"
        >
          Stäng
        </button>
      </div>
    </div>
  </div>
  <AdminMediaLibraryPickerModal
    v-if="adminUser"
    v-model="showLibraryPicker"
    :current-url="selectedLibraryPhoto?.url"
    @select="onLibraryPhotoSelected"
  />
</template>
