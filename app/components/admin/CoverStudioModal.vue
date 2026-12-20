<script setup lang="ts">
import { createLatestSelectionGuard } from '~/utils/async-selection-guard'
import {
  blobToDataUrl,
  createPendingMediaDraft,
  dataUrlToBlob,
  prepareLocalSourcePhotoForStudio,
  revokeObjectUrlSafe,
  revokePendingMediaDraft,
  type PendingMediaDraft,
  type PreparedLocalSourcePhoto,
} from '~/utils/pending-media'

const props = defineProps<{
  modelValue: boolean
  songKey?: string
  songTitle: string
  isOriginal: boolean
  originalArtist: string
  lyrics: string
  currentCoverImage: string
  pendingCoverDraft?: PendingMediaDraft | null
  initialLocalFile?: File | null
  galleryPhotos: Array<{ id: string; mediaUrl: string; captionSv?: string; epkTitleSv?: string }>
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  'apply-draft': [draft: PendingMediaDraft]
  toast: [message: string]
}>()

const dialogRef = ref<HTMLElement | null>(null)
const isStudioOpen = computed(() => props.modelValue)

useModalFocusTrap(isStudioOpen, dialogRef, {
  onClose: () => closeModal(),
})

const bandPhotosList = BAND_PHOTOSHOOT_LIST

const isGeneratingCover = ref(false)
const isPreparingLocalPhoto = ref(false)
const aiCoverProgressStep = ref(1)
const aiCoverSource = ref<'photo' | 'ai'>('photo')
const photoSubSource = ref<'band' | 'gallery' | 'library' | 'upload'>('band')
const selectedBandPhoto = ref(bandPhotosList[0]?.path || DEFAULT_BAND_PHOTO_PATH)
const selectedGalleryPhoto = ref<string>('')
const selectedLibraryPhoto = ref<{ url: string; name: string } | null>(null)
const showLibraryPicker = ref(false)
const localSourcePhoto = ref<PreparedLocalSourcePhoto | null>(null)

const onLibraryPhotoSelected = (image: { url: string; name: string }) => {
  selectedLibraryPhoto.value = { url: image.url, name: image.name }
  aiCoverSource.value = 'photo'
  photoSubSource.value = 'library'
  void generateCoverWithAi({ force: true })
}

const aiLayout = ref<'top_bottom' | 'diagonal_sash' | 'sidebar_modern' | 'poster_frame' | 'center_badge' | 'auto'>('top_bottom')
const aiStylePreset = ref<'auto' | 'sonet_gold' | 'chess_crimson' | 'stax_amber' | 'bluenote_navy' | 'vintage_cream' | 'harvest_green' | 'monochrome_accent'>('auto')
const aiAgingEffect = ref<'none' | 'ringwear' | 'worn_cardboard' | 'both'>('ringwear')
const aiPhotoFilter = ref<'natural' | 'vintage_warm' | 'bw' | 'punchy'>('vintage_warm')
const aiBadgeFormat = ref<'45_rpm' | 'stereo' | 'mono'>('45_rpm')
const aiCustomSubtitle = ref('')
const aiCatalogNumber = ref('')

const generateFunCatalogNumber = () => {
  const prefixes = ['D7G', 'GUNGET', 'BLUES', 'SEVENTH', 'GROOVE', 'SONET', 'CHESS', 'DELTA', 'MOJO', 'STAX', 'HARVEST', 'CHICAGO']
  const formats = ['45', 'SP', '7', 'EP']
  const randomNum = Math.floor(Math.random() * 899) + 100
  const p = prefixes[Math.floor(Math.random() * prefixes.length)] || 'D7G'
  const f = formats[Math.floor(Math.random() * formats.length)] || '45'
  return `${p}-${f}-${randomNum}`
}

const aiEra = ref<'60s' | '70s'>('70s')
const aiTextRenderer = ref<'theme' | 'ai_native'>('theme')
const aiIncludeBand = ref(false)
const aiPromptMode = ref<'standard' | 'custom'>('standard')
const aiCustomPrompt = ref('')
const aiEngineHealth = ref<{ engine: string; available: boolean; message: string } | null>(null)
const isCheckingEngine = ref(false)

interface GeneratedCoverPreviewState {
  success: boolean
  url: string
  coverUrl: string
  draft: PendingMediaDraft | null
  ownedByModal: boolean
  engine?: string
  styleName?: string
  layout?: string
  agingEffect?: string
  title?: string
  prompt?: string
}

const generatedCoverResult = ref<GeneratedCoverPreviewState | null>(null)
const aiGenerationError = ref<string | null>(null)
const statusAnnouncement = ref('')
const showCoverZoomModal = ref(false)

// Coordinated generation scheduler state
let coverDebounceTimer: ReturnType<typeof setTimeout> | null = null
let activeStepTimer: ReturnType<typeof setInterval> | null = null
let activeAbortController: AbortController | null = null
let generationSequence = 0
let lastCompletedSignature = ''
let modalSessionId = 0
const localPhotoSelectionGuard = createLatestSelectionGuard()

const clearTimersAndAbort = () => {
  if (coverDebounceTimer) {
    clearTimeout(coverDebounceTimer)
    coverDebounceTimer = null
  }
  if (activeStepTimer) {
    clearInterval(activeStepTimer)
    activeStepTimer = null
  }
  if (activeAbortController) {
    activeAbortController.abort()
    activeAbortController = null
  }
}

const releaseModalOwnedPreview = () => {
  const current = generatedCoverResult.value
  if (current?.ownedByModal && current.draft) {
    revokePendingMediaDraft(current.draft)
  }
}

const releaseLocalSourcePhoto = () => {
  if (localSourcePhoto.value?.objectUrl) {
    revokeObjectUrlSafe(localSourcePhoto.value.objectUrl)
  }
  localSourcePhoto.value = null
}

const closeModal = () => {
  localPhotoSelectionGuard.invalidate()
  clearTimersAndAbort()
  generationSequence += 1
  isGeneratingCover.value = false
  isPreparingLocalPhoto.value = false
  showCoverZoomModal.value = false
  releaseModalOwnedPreview()
  generatedCoverResult.value = null
  releaseLocalSourcePhoto()
  emit('update:modelValue', false)
}

// Prevent background page scroll while modal is open (mobile + desktop)
watch(
  isStudioOpen,
  (open) => {
    if (!import.meta.client) return
    document.body.style.overflow = open ? 'hidden' : ''
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  localPhotoSelectionGuard.dispose()
  clearTimersAndAbort()
  releaseModalOwnedPreview()
  releaseLocalSourcePhoto()
  if (import.meta.client) {
    document.body.style.overflow = ''
  }
})

const checkEngineHealth = async () => {
  isCheckingEngine.value = true
  try {
    const res = await $fetch<{ engine: string; available: boolean; message: string }>('/api/admin/songs/cover-engine-status')
    aiEngineHealth.value = res
  } catch (err: unknown) {
    const errorObj = err as { statusCode?: number; data?: { statusCode?: number; statusMessage?: string; message?: string }; message?: string }
    const isAuth = errorObj?.statusCode === 401 || errorObj?.data?.statusCode === 401 || errorObj?.data?.statusMessage === 'Unauthorized'
    aiEngineHealth.value = {
      engine: 'gemini',
      available: false,
      message: isAuth ? 'Inloggningen har löpt ut – logga in på nytt' : (errorObj?.data?.message || errorObj?.data?.statusMessage || 'Kunde inte kontakta AI-motorn'),
    }
  } finally {
    isCheckingEngine.value = false
  }
}

const buildDeterministicSignature = (activePhoto: string) => {
  return JSON.stringify({
    songKey: props.songKey || '',
    title: props.songTitle || '',
    isOriginal: props.isOriginal,
    originalArtist: props.originalArtist || '',
    source: aiCoverSource.value,
    photoSubSource: photoSubSource.value,
    activePhoto,
    layout: aiLayout.value,
    stylePreset: aiStylePreset.value,
    agingEffect: aiAgingEffect.value,
    photoFilter: aiPhotoFilter.value,
    badgeFormat: aiBadgeFormat.value,
    subtitle: aiCustomSubtitle.value.trim(),
    catalogNumber: aiCatalogNumber.value.trim(),
    era: aiEra.value,
    textRenderer: aiTextRenderer.value,
    includeBand: aiIncludeBand.value,
    promptMode: aiPromptMode.value,
    customPrompt: aiCustomPrompt.value.trim(),
  })
}

const loadLocalFileIntoStudio = async (file: File) => {
  const sessionAtStart = modalSessionId
  isPreparingLocalPhoto.value = true
  aiGenerationError.value = null

  await localPhotoSelectionGuard.runLatest(
    async () => await prepareLocalSourcePhotoForStudio(file),
    {
      onCommit: async (prepared) => {
        if (!props.modelValue || sessionAtStart !== modalSessionId) {
          revokeObjectUrlSafe(prepared.objectUrl)
          return
        }
        releaseLocalSourcePhoto()
        localSourcePhoto.value = prepared
        photoSubSource.value = 'upload'
        aiCoverSource.value = 'photo'
        if (!aiCatalogNumber.value) {
          aiCatalogNumber.value = generateFunCatalogNumber()
        }
        statusAnnouncement.value = 'Lokalt foto inläst för förhandsvisning.'
        emit('toast', '✓ Lokalt foto inläst! Skapar förhandsvisning utan att ladda upp ännu...')
        await generateCoverWithAi({ force: true })
      },
      onStale: (prepared) => {
        revokeObjectUrlSafe(prepared.objectUrl)
      },
      onError: (err) => {
        if (!props.modelValue || sessionAtStart !== modalSessionId) return
        const msg = err instanceof Error ? err.message : 'Kunde inte läsa den valda bildfilen.'
        aiGenerationError.value = msg
        statusAnnouncement.value = msg
        emit('toast', `⚠️ ${msg}`)
      },
      onFinally: (wasCurrent) => {
        if (wasCurrent) {
          isPreparingLocalPhoto.value = false
        }
      },
    },
  )
}

watch(
  () => [props.modelValue, props.initialLocalFile, props.songKey] as const,
  async ([isOpen, initialFile]) => {
    if (!isOpen) return
    clearTimersAndAbort()
    modalSessionId += 1
    generationSequence += 1
    lastCompletedSignature = ''
    aiGenerationError.value = null
    statusAnnouncement.value = ''

    if (!aiCatalogNumber.value) {
      aiCatalogNumber.value = generateFunCatalogNumber()
    }

    checkEngineHealth()

    if (initialFile) {
      await loadLocalFileIntoStudio(initialFile)
      return
    }

    // If the parent form already has an applied unsaved draft, show it immediately without discarding it!
    if (props.pendingCoverDraft) {
      releaseModalOwnedPreview()
      generatedCoverResult.value = {
        success: true,
        url: props.pendingCoverDraft.objectUrl,
        coverUrl: props.pendingCoverDraft.objectUrl,
        draft: props.pendingCoverDraft,
        ownedByModal: false, // Owned by parent form! Do NOT revoke on cancel.
        engine: props.pendingCoverDraft.sourceKind === 'canvas' ? 'canvas' : 'preview',
        styleName: aiStylePreset.value,
        layout: aiLayout.value,
        agingEffect: aiAgingEffect.value,
        title: props.songTitle || 'Det 7:e Gunget',
      }
      aiCoverSource.value = 'photo'
      photoSubSource.value = 'band'
      return
    }

    const isBand = bandPhotosList.some((b) => b.path === props.currentCoverImage)
    const isGal = props.galleryPhotos.some((g) => g.mediaUrl === props.currentCoverImage)
    releaseLocalSourcePhoto()
    if (isBand) {
      selectedBandPhoto.value = props.currentCoverImage
      photoSubSource.value = 'band'
    } else if (isGal) {
      selectedGalleryPhoto.value = props.currentCoverImage
      photoSubSource.value = 'gallery'
    } else {
      photoSubSource.value = 'band'
    }
    aiCoverSource.value = 'photo'

    releaseModalOwnedPreview()
    generatedCoverResult.value = null
    await generateCoverWithAi({ force: true })
  },
  { immediate: true },
)

const handleCoverPhotoUpload = async (event: Event) => {
  const input = event.target as HTMLInputElement
  if (!input.files || input.files.length === 0) return
  const file = input.files[0]
  input.value = ''
  if (!file) return
  await loadLocalFileIntoStudio(file)
}

const randomizeCoverStyle = () => {
  const layouts = ['top_bottom', 'diagonal_sash', 'sidebar_modern', 'poster_frame', 'center_badge'] as const
  const styles = ['sonet_gold', 'chess_crimson', 'stax_amber', 'bluenote_navy', 'vintage_cream', 'harvest_green', 'monochrome_accent'] as const
  const agings = ['ringwear', 'both', 'worn_cardboard', 'none'] as const
  const filters = ['vintage_warm', 'natural', 'bw', 'punchy'] as const
  const badges = ['45_rpm', 'stereo', 'mono'] as const

  aiLayout.value = layouts[Math.floor(Math.random() * layouts.length)] || 'top_bottom'
  aiStylePreset.value = styles[Math.floor(Math.random() * styles.length)] || 'sonet_gold'
  aiAgingEffect.value = agings[Math.floor(Math.random() * agings.length)] || 'ringwear'
  aiPhotoFilter.value = filters[Math.floor(Math.random() * filters.length)] || 'vintage_warm'
  aiBadgeFormat.value = badges[Math.floor(Math.random() * badges.length)] || '45_rpm'
  aiCatalogNumber.value = generateFunCatalogNumber()

  if (aiCoverSource.value === 'photo' && photoSubSource.value === 'gallery' && props.galleryPhotos.length > 0) {
    const randomGal = props.galleryPhotos[Math.floor(Math.random() * props.galleryPhotos.length)]
    if (randomGal?.mediaUrl) {
      selectedGalleryPhoto.value = randomGal.mediaUrl
    }
  } else if (aiCoverSource.value === 'photo' && photoSubSource.value === 'band') {
    const randomPhoto = bandPhotosList[Math.floor(Math.random() * bandPhotosList.length)]
    if (randomPhoto) {
      selectedBandPhoto.value = randomPhoto.path
    }
  }

  emit('toast', `🎲 Slumpade stil & katalognr ${aiCatalogNumber.value}!`)
  void generateCoverWithAi({ force: true })
}

const debouncedGenerateCover = (delay = 450) => {
  if (coverDebounceTimer) {
    clearTimeout(coverDebounceTimer)
  }
  coverDebounceTimer = setTimeout(() => {
    coverDebounceTimer = null
    void generateCoverWithAi({ force: false })
  }, delay)
}

const handleTextInputCommit = () => {
  if (coverDebounceTimer) {
    clearTimeout(coverDebounceTimer)
    coverDebounceTimer = null
  }
  void generateCoverWithAi({ force: false })
}

const randomizeCatalogNumber = () => {
  if (coverDebounceTimer) {
    clearTimeout(coverDebounceTimer)
    coverDebounceTimer = null
  }
  aiCatalogNumber.value = generateFunCatalogNumber()
  void generateCoverWithAi({ force: true })
}

const resolveActivePhotoSource = (): string => {
  if (aiCoverSource.value !== 'photo') return ''
  if (photoSubSource.value === 'upload' && localSourcePhoto.value) {
    return localSourcePhoto.value.objectUrl
  }
  if (photoSubSource.value === 'library' && selectedLibraryPhoto.value) {
    return selectedLibraryPhoto.value.url
  }
  if (photoSubSource.value === 'gallery' && selectedGalleryPhoto.value) {
    return selectedGalleryPhoto.value
  }
  if (photoSubSource.value === 'gallery' && props.galleryPhotos[0]?.mediaUrl) {
    selectedGalleryPhoto.value = props.galleryPhotos[0].mediaUrl
    return selectedGalleryPhoto.value
  }
  return selectedBandPhoto.value || bandPhotosList[0]?.path || DEFAULT_BAND_PHOTO_PATH
}

const generateCoverWithAi = async (opts: { force?: boolean } = {}) => {
  if (!props.modelValue) return

  if (coverDebounceTimer) {
    clearTimeout(coverDebounceTimer)
    coverDebounceTimer = null
  }

  const activePhoto = resolveActivePhotoSource()
  const signature = buildDeterministicSignature(activePhoto)

  // Prevent redundant generation (e.g., Enter immediately followed by blur) when deterministic inputs haven't changed
  if (!opts.force && aiCoverSource.value === 'photo' && signature === lastCompletedSignature && generatedCoverResult.value) {
    return
  }

  // Cancel any previous in-flight request cleanly
  if (activeAbortController) {
    activeAbortController.abort()
    activeAbortController = null
  }
  if (activeStepTimer) {
    clearInterval(activeStepTimer)
    activeStepTimer = null
  }

  const seq = ++generationSequence
  const sessionAtStart = modalSessionId
  const songKeyAtStart = props.songKey || ''
  const controller = new AbortController()
  activeAbortController = controller

  const isStale = () => {
    return (
      seq !== generationSequence
      || sessionAtStart !== modalSessionId
      || (props.songKey || '') !== songKeyAtStart
      || !props.modelValue
      || controller.signal.aborted
    )
  }

  isGeneratingCover.value = true
  aiGenerationError.value = null
  aiCoverProgressStep.value = 1
  statusAnnouncement.value = 'Skapar förhandsvisning av singelomslag...'

  activeStepTimer = setInterval(() => {
    if (seq === generationSequence && aiCoverProgressStep.value < 4) {
      aiCoverProgressStep.value++
    }
  }, 350)

  const safeTitleSlug = (props.songTitle || 'omslag').toLowerCase().replace(/[^a-z0-9]/g, '_').slice(0, 30)

  try {
    if (aiCoverSource.value === 'photo') {
      try {
        const canvasResult = await renderCoverStudioCanvas({
          title: props.songTitle || 'Det 7:e Gunget',
          bandName: 'DET 7:e GUNGET',
          subtitle: aiCustomSubtitle.value || undefined,
          catalogNumber: aiCatalogNumber.value || undefined,
          isOriginal: props.isOriginal,
          originalArtist: props.originalArtist || undefined,
          layout: aiLayout.value,
          stylePreset: aiStylePreset.value,
          agingEffect: aiAgingEffect.value,
          photoFilter: aiPhotoFilter.value,
          badgeFormat: aiBadgeFormat.value,
          sourceImageUrl: activePhoto,
          returnDataUrl: false,
        })

        if (isStale()) return

        const draft = createPendingMediaDraft(
          canvasResult.blob,
          `cover_${safeTitleSlug}_${Date.now()}.jpg`,
          'canvas',
        )

        releaseModalOwnedPreview()
        generatedCoverResult.value = {
          success: true,
          url: draft.objectUrl,
          coverUrl: draft.objectUrl,
          draft,
          ownedByModal: true,
          engine: 'canvas',
          styleName: canvasResult.chosenStyle,
          layout: canvasResult.chosenLayout,
          agingEffect: canvasResult.chosenAging,
          title: props.songTitle || 'Det 7:e Gunget',
        }
        lastCompletedSignature = signature
        statusAnnouncement.value = 'Förhandsvisning klar.'
        return
      } catch (canvasErr) {
        if (isStale()) return
        console.warn('[CoverStudio] Client canvas render fallback to server preview:', canvasErr)
      }
    }

    // Server temporary preview (AI mode or canvas fallback) — NEVER persists to permanent storage
    let serverPhotoPayload = activePhoto
    if (aiCoverSource.value === 'photo' && photoSubSource.value === 'upload' && localSourcePhoto.value) {
      // Never send a browser blob: URL to the server; send bounded data URL for preview-only fallback
      serverPhotoPayload = await blobToDataUrl(localSourcePhoto.value.blob)
      if (isStale()) return
    }

    const res = await $fetch<{
      success: boolean
      temporary?: boolean
      previewDataUrl?: string
      coverUrl?: string
      url?: string
      contentType?: string
      extension?: string
      engine?: string
      styleName?: string
      layout?: string
      agingEffect?: string
      title?: string
      prompt?: string
    }>('/api/admin/songs/generate-cover', {
      method: 'POST',
      signal: controller.signal,
      body: {
        title: props.songTitle || 'Det 7:e Gunget Singel',
        isOriginal: props.isOriginal,
        originalArtist: props.originalArtist,
        lyrics: props.lyrics,
        era: aiEra.value,
        stylePreset: aiStylePreset.value,
        layout: aiLayout.value,
        agingEffect: aiAgingEffect.value,
        photoFilter: aiPhotoFilter.value,
        badgeFormat: aiBadgeFormat.value,
        subtitle: aiCustomSubtitle.value || undefined,
        catalogNumber: aiCatalogNumber.value || undefined,
        includeBand: aiIncludeBand.value,
        customPrompt: aiPromptMode.value === 'custom' ? aiCustomPrompt.value : undefined,
        textRenderer: aiTextRenderer.value,
        source: aiCoverSource.value,
        photoPath: serverPhotoPayload,
        photoUrl: serverPhotoPayload,
      },
    })

    if (isStale()) return

    const previewData = res.previewDataUrl || res.coverUrl || res.url
    if (res.success && previewData && previewData.startsWith('data:image/')) {
      const previewBlob = dataUrlToBlob(previewData)
      const ext = res.extension || '.jpg'
      const draft = createPendingMediaDraft(
        previewBlob,
        `cover_${safeTitleSlug}_${Date.now()}${ext}`,
        'server-preview',
      )

      releaseModalOwnedPreview()
      generatedCoverResult.value = {
        success: true,
        url: draft.objectUrl,
        coverUrl: draft.objectUrl,
        draft,
        ownedByModal: true,
        engine: res.engine,
        styleName: res.styleName,
        layout: res.layout,
        agingEffect: res.agingEffect,
        title: res.title || props.songTitle || 'Det 7:e Gunget',
        prompt: res.prompt,
      }
      lastCompletedSignature = signature
      statusAnnouncement.value = 'Förhandsvisning skapad.'
      emit('toast', '✓ Förhandsvisning klar! Omslaget laddas upp först när du sparar låten.')
    } else {
      aiGenerationError.value = 'Förhandsvisningen kunde inte skapas. Försök igen.'
      statusAnnouncement.value = aiGenerationError.value
    }
  } catch (err: unknown) {
    // Ignore aborted or superseded requests completely — never overwrite newer state or error
    if (isStale()) return
    const errName = (err as { name?: string })?.name
    if (errName === 'AbortError') return

    const errorObj = err as { statusCode?: number; data?: { statusCode?: number; statusMessage?: string; message?: string }; message?: string }
    const isAuth = errorObj?.statusCode === 401 || errorObj?.data?.statusCode === 401 || errorObj?.data?.statusMessage === 'Unauthorized'
    const errMsg = isAuth
      ? 'Inloggningssessionen har löpt ut. Logga in igen som administratör för att använda Gemini AI.'
      : (errorObj?.data?.message || errorObj?.message || 'Förhandsvisningen kunde inte skapas. Försök igen.')

    // Preserve any preceding valid preview! Only show controlled error & retry
    aiGenerationError.value = errMsg
    statusAnnouncement.value = errMsg
    emit('toast', `⚠️ ${errMsg}`)
  } finally {
    if (seq === generationSequence) {
      if (activeStepTimer) {
        clearInterval(activeStepTimer)
        activeStepTimer = null
      }
      if (activeAbortController === controller) {
        activeAbortController = null
      }
      isGeneratingCover.value = false
    }
  }
}

const applyGeneratedCover = () => {
  const current = generatedCoverResult.value
  if (!current?.draft) return

  // Transfer ownership of the pending draft to the parent form (ZERO permanent upload here!)
  const draftToTransfer = current.draft
  current.ownedByModal = false
  showCoverZoomModal.value = false
  clearTimersAndAbort()
  generationSequence += 1
  isGeneratingCover.value = false
  releaseLocalSourcePhoto()

  emit('apply-draft', draftToTransfer)
  emit('update:modelValue', false)
  emit('toast', '✓ Omslaget tilldelades formuläret! Det sparas permanent när du klickar på Spara låt.')
}
</script>

<template>
  <!-- VINTAGE VINYL & AI COVER STUDIO MODAL -->
  <div
    v-if="modelValue"
    ref="dialogRef"
    role="dialog"
    aria-modal="true"
    aria-label="Cover Studio"
    tabindex="-1"
    class="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex items-center justify-center p-2 sm:p-4 overflow-hidden"
  >
    <div class="stage-card max-w-5xl w-full max-h-[94vh] flex flex-col rounded-3xl border-2 border-primary/40 shadow-2xl bg-base-100 relative overflow-hidden">
      <!-- Accessible live status announcements -->
      <span class="sr-only" role="status" aria-live="polite">{{ statusAnnouncement }}</span>

      <!-- 1. Header -->
      <div class="flex items-center justify-between gap-2 sm:gap-3 border-b border-primary/20 p-3 sm:px-5 sm:py-3.5 shrink-0 bg-base-100">
        <div class="space-y-0.5 min-w-0">
          <div class="flex items-center gap-2">
            <span class="text-xl animate-pulse" aria-hidden="true">✨</span>
            <h3 class="font-heading text-base sm:text-lg text-primary font-black truncate">
              Cover Studio (7"-singel) <AdminHelpTooltip topic="songs-cover-studio" />
            </h3>
          </div>
          <p class="text-[11px] text-base-content/70 hidden sm:block">
            Skapa autentiskt vinylsingelomslag för <strong class="text-primary font-bold">{{ songTitle || 'låten' }}</strong>. Bandnamn &amp; låttitel stämplas automatiskt.
          </p>
        </div>

        <div class="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            v-if="generatedCoverResult"
            type="button"
            class="hidden sm:flex btn btn-xs btn-primary rounded-full font-bold px-3 py-1.5 h-auto items-center gap-1 cursor-pointer shadow-md hover:scale-105 transition-transform"
            title="Tilldela detta omslag till låtformuläret (laddas upp vid Spara låt)"
            :disabled="isGeneratingCover || isPreparingLocalPhoto"
            @click="applyGeneratedCover"
          >
            <span>✓</span>
            <span>Använd omslag</span>
          </button>

          <button
            type="button"
            class="btn btn-xs btn-outline btn-secondary rounded-full font-bold px-3 py-1.5 h-auto flex items-center gap-1 cursor-pointer"
            title="Slumpa fram en helt ny kombination av layout, färg och patina!"
            :disabled="isGeneratingCover || isPreparingLocalPhoto"
            @click="randomizeCoverStyle"
          >
            <span>🎲</span>
            <span class="hidden sm:inline">Slumpa stil</span>
          </button>

          <div
            v-if="aiEngineHealth"
            class="hidden sm:flex badge badge-sm gap-1.5 font-mono py-2 px-2.5 border shadow-sm"
            :class="aiEngineHealth.available ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300' : 'bg-amber-500/15 border-amber-500/40 text-amber-300'"
            :title="aiEngineHealth.message"
          >
            <span class="w-1.5 h-1.5 rounded-full" :class="aiEngineHealth.available ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'" />
            <span class="font-bold text-[9px]">{{ aiEngineHealth.available ? 'Gemini AI Aktiv' : 'Grafikmotor' }}</span>
          </div>

          <button
            type="button"
            class="btn btn-sm btn-circle btn-ghost text-lg cursor-pointer"
            aria-label="Stäng Cover Studio"
            @click="closeModal"
          >
            ✕
          </button>
        </div>
      </div>

      <!-- 2. Body -->
      <div class="p-3 sm:p-4 overflow-y-auto flex-1 min-h-0 overscroll-contain">
        <div class="grid grid-cols-1 md:grid-cols-12 gap-3.5 items-start">
          <!-- LEFT COLUMN: Låtinfo & Bildkälla -->
          <div class="md:col-span-6 space-y-2.5 text-xs">
            <div class="p-2.5 bg-base-200/80 rounded-xl border border-primary/20 space-y-1.5">
              <div class="flex items-center justify-between">
                <div class="truncate mr-2">
                  <span class="text-[9px] uppercase font-bold text-secondary tracking-wider block">Låt &amp; Band</span>
                  <span class="font-heading font-black text-primary text-sm truncate">{{ songTitle || 'Namnlös låt' }}</span>
                  <span class="text-base-content/80 ml-1.5 font-mono text-[10px] font-bold">
                    • DET 7:e GUNGET
                  </span>
                </div>
                <span class="badge badge-xs font-mono shrink-0" :class="isOriginal ? 'badge-primary font-bold' : 'badge-outline border-secondary text-secondary'">
                  {{ isOriginal ? 'SIDA A (Original)' : 'SIDA B (Cover)' }}
                </span>
              </div>

              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 border-t border-primary/10 text-[11px]">
                <div>
                  <label for="cover-studio-subtitle" class="block text-[9px] text-base-content/60 font-mono mb-0.5">Undertitel (Valfritt):</label>
                  <input
                    id="cover-studio-subtitle"
                    v-model="aiCustomSubtitle"
                    type="text"
                    :placeholder="isOriginal ? 'ORIGINALKOMPOSITION' : `COVER AV ${(originalArtist || '').toUpperCase()}`"
                    class="input input-bordered input-xs w-full bg-base-100 font-mono text-[10px]"
                    @input="debouncedGenerateCover(450)"
                    @blur="handleTextInputCommit"
                    @keydown.enter.prevent="handleTextInputCommit"
                  >
                </div>
                <div>
                  <label for="cover-studio-catalog" class="block text-[9px] text-base-content/60 font-mono mb-0.5">Katalognummer:</label>
                  <div class="flex items-center gap-1">
                    <input
                      id="cover-studio-catalog"
                      v-model="aiCatalogNumber"
                      type="text"
                      placeholder="T.ex. D7G-45-777"
                      class="input input-bordered input-xs flex-1 bg-base-100 font-mono text-[10px]"
                      @input="debouncedGenerateCover(450)"
                      @blur="handleTextInputCommit"
                      @keydown.enter.prevent="handleTextInputCommit"
                    >
                    <button
                      type="button"
                      class="btn btn-xs btn-outline btn-secondary font-mono text-[10px] px-2 h-6 min-h-0 cursor-pointer flex items-center gap-1 shadow-sm shrink-0"
                      title="Slumpa ett nytt vintage katalognummer"
                      :disabled="isGeneratingCover"
                      @click="randomizeCatalogNumber"
                    >
                      <span>🎲</span>
                      <span>Slumpa</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <!-- Bildkälla -->
            <div class="space-y-1.5">
              <span class="text-[11px] font-bold text-secondary flex items-center justify-between">
                <span class="flex items-center gap-1.5">
                  <span>🖼️</span> Välj bildkälla:
                </span>
                <span v-if="aiCoverSource === 'photo' && photoSubSource === 'upload' && localSourcePhoto" class="text-[10px] text-emerald-400 font-mono">
                  ✓ Lokalt foto aktivt
                </span>
                <span v-else-if="aiCoverSource === 'photo' && photoSubSource === 'library' && selectedLibraryPhoto" class="text-[10px] text-primary font-mono">
                  ✓ Biblioteksbild aktiv
                </span>
                <span v-else-if="aiCoverSource === 'photo' && photoSubSource === 'gallery'" class="text-[10px] text-secondary font-mono">
                  ✓ Galleribild aktiv
                </span>
                <span v-else-if="aiCoverSource === 'photo' && photoSubSource === 'band'" class="text-[10px] text-primary font-mono">
                  ✓ Bandfoto aktivt
                </span>
              </span>

              <div class="grid grid-cols-2 gap-1.5 bg-base-200 p-1 rounded-xl border border-white/5 font-bold font-mono text-xs">
                <button
                  type="button"
                  class="py-1.5 px-2.5 rounded-lg transition-all flex items-center justify-center gap-1.5 cursor-pointer text-xs"
                  :class="aiCoverSource === 'photo' ? 'bg-primary text-neutral font-black shadow' : 'text-base-content/70 hover:text-primary'"
                  :disabled="isGeneratingCover"
                  @click="aiCoverSource = 'photo'; generateCoverWithAi({ force: true })"
                >
                  <span>📸</span>
                  <span>Fotografi</span>
                </button>

                <button
                  type="button"
                  class="py-1.5 px-2.5 rounded-lg transition-all flex items-center justify-center gap-1.5 cursor-pointer text-xs"
                  :class="aiCoverSource === 'ai' ? 'bg-primary text-neutral font-black shadow' : 'text-base-content/70 hover:text-primary'"
                  :disabled="isGeneratingCover"
                  @click="aiCoverSource = 'ai'; generateCoverWithAi({ force: true })"
                >
                  <span>🤖</span>
                  <span>Gemini AI-konst</span>
                </button>
              </div>

              <!-- Sub-options for Photo source -->
              <div v-if="aiCoverSource === 'photo'" class="p-2.5 bg-base-200/60 rounded-xl border border-primary/20 space-y-2">
                <div class="grid grid-cols-2 sm:grid-cols-4 gap-1 bg-base-300/80 p-0.5 rounded-lg text-[10px] font-mono font-bold">
                  <button
                    type="button"
                    class="py-1 px-1.5 rounded transition-all text-center cursor-pointer flex items-center justify-center gap-1"
                    :class="photoSubSource === 'band' ? 'bg-primary text-neutral font-black shadow-sm' : 'text-base-content/70 hover:text-primary'"
                    :disabled="isGeneratingCover"
                    @click="photoSubSource = 'band'; generateCoverWithAi({ force: true })"
                  >
                    <span>🎸</span>
                    <span class="truncate">Bandfoton ({{ bandPhotosList.length }})</span>
                  </button>

                  <button
                    type="button"
                    class="py-1 px-1.5 rounded transition-all text-center cursor-pointer flex items-center justify-center gap-1"
                    :class="photoSubSource === 'gallery' ? 'bg-primary text-neutral font-black shadow-sm' : 'text-base-content/70 hover:text-primary'"
                    :disabled="isGeneratingCover"
                    @click="photoSubSource = 'gallery'; if (!selectedGalleryPhoto && galleryPhotos[0]?.mediaUrl) selectedGalleryPhoto = galleryPhotos[0].mediaUrl; generateCoverWithAi({ force: true })"
                  >
                    <span>🖼️</span>
                    <span class="truncate">Galleriet ({{ galleryPhotos.length }})</span>
                  </button>

                  <button
                    type="button"
                    class="py-1 px-1.5 rounded transition-all text-center cursor-pointer flex items-center justify-center gap-1"
                    :class="photoSubSource === 'library' ? 'bg-primary text-neutral font-black shadow-sm' : 'text-base-content/70 hover:text-primary'"
                    :disabled="isGeneratingCover"
                    @click="if (selectedLibraryPhoto) { photoSubSource = 'library'; generateCoverWithAi({ force: true }) } else { showLibraryPicker = true }"
                  >
                    <span>🗂️</span>
                    <span class="truncate">Biblioteket</span>
                  </button>

                  <button
                    type="button"
                    class="py-1 px-1.5 rounded transition-all text-center cursor-pointer flex items-center justify-center gap-1"
                    :class="photoSubSource === 'upload' ? 'bg-primary text-neutral font-black shadow-sm' : 'text-base-content/70 hover:text-primary'"
                    :disabled="isGeneratingCover"
                    @click="photoSubSource = 'upload'; if (localSourcePhoto) generateCoverWithAi({ force: true })"
                  >
                    <span>📷</span>
                    <span class="truncate">Eget foto</span>
                  </button>
                </div>

                <!-- Tab 1: Bandfoton -->
                <div v-if="photoSubSource === 'band'" class="space-y-1.5">
                  <div class="grid grid-cols-7 gap-1.5">
                    <button
                      v-for="(bp, idx) in bandPhotosList"
                      :key="bp.path"
                      type="button"
                      class="relative rounded-lg overflow-hidden border-2 transition-all aspect-square cursor-pointer group"
                      :class="selectedBandPhoto === bp.path ? 'border-primary ring-2 ring-primary/50 shadow-md scale-105 z-10' : 'border-white/10 hover:border-primary/50 opacity-70 hover:opacity-100'"
                      :title="bp.label"
                      @click="selectedBandPhoto = bp.path; generateCoverWithAi({ force: true })"
                    >
                      <img :src="bp.path" :alt="bp.label" class="w-full h-full object-cover">
                      <span class="absolute bottom-0 inset-x-0 bg-black/75 text-[8px] font-mono text-center py-0.5 text-white/90 truncate px-0.5">
                        #{{ idx + 1 }}
                      </span>
                    </button>
                  </div>

                  <select
                    v-model="selectedBandPhoto"
                    aria-label="Välj bandfoto"
                    :disabled="isGeneratingCover"
                    class="select select-bordered w-full bg-base-100 select-xs text-[11px] font-semibold"
                    @change="generateCoverWithAi({ force: true })"
                  >
                    <option v-for="bp in bandPhotosList" :key="bp.path" :value="bp.path">
                      {{ bp.label }}
                    </option>
                  </select>
                </div>

                <!-- Tab 2: Galleribilder -->
                <div v-else-if="photoSubSource === 'gallery'" class="space-y-1.5">
                  <div v-if="galleryPhotos.length === 0" class="p-3 text-center text-base-content/60 bg-base-100/50 rounded-lg text-xs">
                    Inga foton hittades i galleriet.
                  </div>

                  <div v-else class="space-y-1.5">
                    <div class="grid grid-cols-4 sm:grid-cols-6 gap-1.5 max-h-32 overflow-y-auto p-1 bg-base-100/60 rounded-lg border border-white/5">
                      <button
                        v-for="gp in galleryPhotos"
                        :key="gp.id"
                        type="button"
                        class="relative rounded-lg overflow-hidden border-2 transition-all aspect-square cursor-pointer group"
                        :class="selectedGalleryPhoto === gp.mediaUrl ? 'border-primary ring-2 ring-primary/50 shadow-md scale-105 z-10' : 'border-white/10 hover:border-primary/50 opacity-75 hover:opacity-100'"
                        :title="gp.captionSv || gp.epkTitleSv || 'Galleribild'"
                        @click="selectedGalleryPhoto = gp.mediaUrl; generateCoverWithAi({ force: true })"
                      >
                        <img :src="gp.mediaUrl" :alt="gp.captionSv || 'Galleribild'" class="w-full h-full object-cover">
                      </button>
                    </div>

                    <select
                      v-model="selectedGalleryPhoto"
                      aria-label="Välj galleribild"
                      :disabled="isGeneratingCover"
                      class="select select-bordered w-full bg-base-100 select-xs text-[11px] font-semibold"
                      @change="generateCoverWithAi({ force: true })"
                    >
                      <option v-for="(gp, i) in galleryPhotos" :key="gp.id" :value="gp.mediaUrl">
                        {{ gp.captionSv || gp.epkTitleSv || `Galleribild #${i + 1}` }}
                      </option>
                    </select>
                  </div>
                </div>

                <!-- Tab 3: Mediebiblioteket -->
                <div v-else-if="photoSubSource === 'library'" class="space-y-2">
                  <div class="flex items-center justify-between gap-2 flex-wrap">
                    <button
                      type="button"
                      class="btn btn-xs btn-outline btn-primary rounded-lg cursor-pointer whitespace-nowrap"
                      :disabled="isGeneratingCover"
                      @click="showLibraryPicker = true"
                    >
                      🗂️ Välj från mediebiblioteket
                    </button>
                    <button
                      v-if="selectedLibraryPhoto"
                      type="button"
                      class="btn btn-xs btn-ghost text-error text-[10px] cursor-pointer"
                      @click="selectedLibraryPhoto = null; photoSubSource = 'band'; generateCoverWithAi({ force: true })"
                    >
                      ✕ Rensa val
                    </button>
                  </div>
                  <div v-if="selectedLibraryPhoto" class="flex items-center gap-2 p-1.5 bg-base-300/80 rounded-lg border border-primary/30">
                    <img :src="selectedLibraryPhoto.url" :alt="selectedLibraryPhoto.name" class="w-10 h-10 object-cover rounded-md border border-primary/40 shadow">
                    <div class="text-[10px] truncate flex-1">
                      <span class="font-bold text-primary block">✓ Bild från mediebiblioteket</span>
                      <span class="text-base-content/70 font-mono text-[9px] truncate block">{{ selectedLibraryPhoto.name }}</span>
                    </div>
                  </div>
                  <p v-else class="text-[10px] text-base-content/60">
                    Öppna mediebiblioteket för att välja en verifierad bild som grund till singelomslaget.
                  </p>
                </div>

                <!-- Tab 4: Eget foto (Lokal förhandsvisning — ingen permanent uppladdning förrän Spara låt) -->
                <div v-else-if="photoSubSource === 'upload'" class="space-y-2">
                  <div class="flex items-center justify-between gap-2">
                    <label
                      class="btn btn-xs btn-outline btn-secondary rounded-lg cursor-pointer whitespace-nowrap"
                      :class="isPreparingLocalPhoto ? 'loading' : ''"
                    >
                      <span>📷 Välj foto från dator/mobil</span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,image/gif,image/avif,image/*"
                        class="hidden"
                        :disabled="isPreparingLocalPhoto"
                        @change="handleCoverPhotoUpload"
                      >
                    </label>

                    <button
                      v-if="localSourcePhoto"
                      type="button"
                      class="btn btn-xs btn-ghost text-error text-[10px] cursor-pointer"
                      title="Ta bort valt lokalt foto och återgå till bandfoto"
                      @click="releaseLocalSourcePhoto(); photoSubSource = 'band'; generateCoverWithAi({ force: true })"
                    >
                      ✕ Ta bort foto
                    </button>
                  </div>

                  <div v-if="localSourcePhoto" class="flex items-center gap-2 p-1.5 bg-base-300/80 rounded-lg border border-emerald-500/30">
                    <img :src="localSourcePhoto.objectUrl" alt="Valt lokalt foto" class="w-10 h-10 object-cover rounded-md border border-primary/40 shadow">
                    <div class="text-[10px] truncate flex-1">
                      <span class="font-bold text-emerald-400 flex items-center gap-1">
                        <span>✓</span> Lokalt foto inläst (laddas ej upp förrän sparande)
                      </span>
                      <span class="text-base-content/60 font-mono text-[9px] truncate block">{{ localSourcePhoto.filename }}</span>
                    </div>
                  </div>

                  <div v-else class="p-2.5 border-2 border-dashed border-white/10 rounded-xl text-center space-y-0.5">
                    <p class="text-xs text-base-content/70">
                      Inget lokalt foto valt för denna låt än.
                    </p>
                    <p class="text-[9px] text-base-content/50">
                      Klicka på knappen ovan för att välja en bild för förhandsvisning.
                    </p>
                  </div>
                </div>
              </div>

              <!-- Sub-options for AI source -->
              <div v-else class="p-2.5 bg-base-200/60 rounded-xl border border-primary/20 space-y-1.5">
                <div class="flex items-center justify-between">
                  <label for="cover-studio-include-band" class="text-[11px] font-bold text-secondary">Inkludera bandmedlemmarna:</label>
                  <input id="cover-studio-include-band" v-model="aiIncludeBand" type="checkbox" class="toggle toggle-primary toggle-xs" @change="generateCoverWithAi({ force: true })">
                </div>
                <p class="text-[10px] text-base-content/60">
                  När aktiverad använder AI referensfotot av Janis, Marcus, Bosse och Jonas på scen.
                </p>
              </div>
            </div>
          </div>

          <!-- RIGHT COLUMN: Live Förhandsgranskning & Stylingfält -->
          <div class="md:col-span-6 space-y-2.5 text-xs">
            <div class="p-2.5 sm:p-3 bg-black/60 rounded-xl border border-primary/30 flex flex-col items-center justify-center relative overflow-hidden min-h-45">
              <!-- STATE 1: Genererar -->
              <div v-if="isGeneratingCover" class="py-3 flex flex-col items-center justify-center text-center space-y-2.5">
                <div class="relative w-16 h-16 flex items-center justify-center">
                  <div class="absolute inset-0 rounded-full bg-primary/20 animate-ping opacity-60 pointer-events-none" />
                  <div class="absolute inset-1 rounded-full border-2 border-primary/40 animate-spin opacity-80" style="animation-duration: 4s;" />
                  <div class="w-14 h-14 rounded-full bg-[#0d0b0a] border-2 border-amber-900/60 shadow-2xl flex items-center justify-center relative overflow-hidden animate-spin" style="animation-duration: 2.5s;">
                    <div class="w-5 h-5 rounded-full bg-linear-to-tr from-secondary via-primary to-secondary flex flex-col items-center justify-center p-0.5 text-[5px] font-black text-neutral shadow-inner">
                      <span>45</span>
                    </div>
                  </div>
                </div>

                <div class="space-y-1 max-w-xs">
                  <h4 class="text-xs font-heading font-black text-primary animate-pulse">
                    {{
                      aiCoverProgressStep === 1
                        ? '1/4 Förbereder komposition...'
                        : aiCoverProgressStep === 2
                          ? '2/4 Applicerar färgton & vinylpatina...'
                          : aiCoverProgressStep === 3
                            ? '3/4 Stämplar bandnamn & låttitel...'
                            : '4/4 Färdigställer förhandsvisning...'
                    }}
                  </h4>
                  <div class="w-44 bg-base-300 rounded-full h-1.5 overflow-hidden border border-primary/20 mt-1">
                    <div
                      class="bg-linear-to-r from-secondary to-primary h-full transition-all duration-700 rounded-full"
                      :style="{ width: `${aiCoverProgressStep * 25}%` }"
                    />
                  </div>
                </div>
              </div>

              <!-- STATE 2: Färdigt resultat -->
              <div v-else-if="generatedCoverResult" class="flex flex-col sm:flex-row items-center justify-center gap-3 sm:gap-3.5 w-full py-0.5">
                <div
                  class="relative w-36 sm:w-40 aspect-square shrink-0 group cursor-pointer"
                  title="🔍 Klicka för att granska omslaget i full storlek!"
                  @click="showCoverZoomModal = true"
                >
                  <div class="absolute -top-2 -right-2 w-32 h-32 rounded-full bg-[#0d0b0a] border border-white/10 shadow-2xl flex items-center justify-center animate-spin pointer-events-none group-hover:scale-105 transition-transform" style="animation-duration: 16s;">
                    <div class="w-8 h-8 rounded-full bg-primary text-neutral text-[7px] font-black flex flex-col items-center justify-center shadow-inner">
                      <span>45</span>
                      <span>RPM</span>
                    </div>
                  </div>

                  <div class="relative z-10 w-full h-full rounded-lg overflow-hidden border-2 border-amber-900/60 shadow-2xl bg-[#140e0a] group-hover:border-primary group-hover:shadow-primary/40 transition-all">
                    <img
                      :src="generatedCoverResult.coverUrl || generatedCoverResult.url"
                      :alt="generatedCoverResult.title || 'Skivomslag'"
                      class="w-full h-full object-cover"
                    >
                    <div class="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center gap-0.5 text-white text-[10px] font-bold backdrop-blur-[1px]">
                      <span class="text-base">🔍</span>
                      <span>Klicka för att förstora</span>
                    </div>
                  </div>
                </div>

                <div class="space-y-1 text-left flex-1 min-w-0">
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="inline-flex px-2 py-0.5 rounded bg-emerald-800 text-emerald-100 font-mono text-[9px] font-bold">
                      ✓ FÖRHANDSVISNING KLAR
                    </span>
                    <button
                      type="button"
                      class="text-[10px] text-primary hover:underline font-mono cursor-pointer flex items-center gap-0.5"
                      title="Förstora skivomslaget för att se alla detaljer"
                      @click="showCoverZoomModal = true"
                    >
                      <span>🔍</span>
                      <span>Förstora</span>
                    </button>
                  </div>
                  <p class="text-xs text-base-content font-heading font-black truncate">
                    {{ songTitle || 'Det 7:e Gunget' }}
                  </p>
                  <p class="text-[10px] text-base-content/70 font-mono">
                    7"-singel • 45 RPM
                  </p>
                  <div class="text-[9px] text-base-content/60 font-mono space-y-0.5 pt-1 border-t border-white/10">
                    <div class="truncate">Stil: <span class="text-primary font-bold">{{ generatedCoverResult.styleName || aiStylePreset }}</span></div>
                    <div class="truncate">Layout: <span class="text-secondary font-bold">{{ generatedCoverResult.layout || aiLayout }}</span></div>
                  </div>
                </div>
              </div>

              <!-- STATE 3: Initialt (Tomt) -->
              <div v-else class="py-3 flex flex-col items-center justify-center text-center space-y-1.5">
                <div class="w-14 h-14 rounded-xl border-2 border-dashed border-primary/40 bg-base-200/50 flex flex-col items-center justify-center text-primary/60">
                  <span class="text-xl">💿</span>
                </div>
                <p class="text-[10px] text-base-content/60 max-w-xs">
                  Klicka på <strong class="text-primary">"Skapa från foto"</strong> eller <strong class="text-secondary">"Slumpa stil"</strong>.
                </p>
              </div>

              <div v-if="aiGenerationError" role="alert" class="p-2 mt-2 bg-error/15 border border-error/40 rounded-lg text-center text-[11px] text-error w-full space-y-1.5">
                <div class="font-bold flex items-center justify-center gap-1">
                  <span>⚠️</span>
                  <span>{{ aiGenerationError }}</span>
                </div>
                <div class="flex items-center justify-center gap-2 flex-wrap pt-0.5">
                  <button
                    type="button"
                    class="btn btn-xs btn-outline btn-error font-bold cursor-pointer"
                    :disabled="isGeneratingCover"
                    @click="generateCoverWithAi({ force: true })"
                  >
                    ↻ Försök igen
                  </button>
                  <NuxtLink
                    v-if="aiGenerationError.includes('Logga in') || aiGenerationError.includes('session')"
                    to="/admin/login"
                    target="_blank"
                    class="btn btn-xs btn-primary font-bold shadow-sm inline-flex items-center gap-1 text-[10px]"
                  >
                    <span>🔑</span>
                    <span>Logga in i ny flik</span>
                  </NuxtLink>
                </div>
              </div>
            </div>

            <!-- 2. Layout & Styling Settings Grid -->
            <div class="p-2.5 bg-base-200/70 rounded-xl border border-primary/20 space-y-2 text-xs">
              <div>
                <div class="flex items-center justify-between mb-0.5">
                  <label for="cover-studio-layout" class="text-[10px] font-bold text-secondary">Layoutmall (Var hamnar texten?):</label>
                  <button
                    type="button"
                    class="text-[9px] text-primary hover:underline cursor-pointer font-mono"
                    @click="aiLayout = 'auto'; generateCoverWithAi({ force: true })"
                  >
                    🎲 Auto
                  </button>
                </div>
                <select id="cover-studio-layout" v-model="aiLayout" :disabled="isGeneratingCover" class="select select-bordered w-full bg-base-100 select-xs text-[11px]" @change="generateCoverWithAi({ force: true })">
                  <option value="top_bottom">Classic 70s (Topp- &amp; Bottenbalk)</option>
                  <option value="diagonal_sash">Diagonal Retro Sash (Hörnbanderoll)</option>
                  <option value="sidebar_modern">Blue Note Kolumn (Modernistiskt Sidoband)</option>
                  <option value="poster_frame">Vintage Posterram (Minimalistisk Ram)</option>
                  <option value="center_badge">Vinyl Rondell (Cirkulär Skivetikett)</option>
                </select>
              </div>

              <div class="grid grid-cols-2 gap-2">
                <div>
                  <label for="cover-studio-style" class="block text-[10px] font-bold text-secondary mb-0.5">Skivbolagstema &amp; Färg:</label>
                  <select id="cover-studio-style" v-model="aiStylePreset" :disabled="isGeneratingCover" class="select select-bordered w-full bg-base-100 select-xs text-[10px]" @change="generateCoverWithAi({ force: true })">
                    <option value="auto">🎲 Auto (Baserat på låten)</option>
                    <option value="sonet_gold">🟡 Sonet (Guld &amp; Svart)</option>
                    <option value="chess_crimson">🔴 Chess (Djupröd &amp; Kräm)</option>
                    <option value="stax_amber">🟠 Stax (Bärnsten &amp; Rost)</option>
                    <option value="bluenote_navy">🔵 Blue Note (Nattblå &amp; Cyan)</option>
                    <option value="vintage_cream">⚪ Sepia (Krämvit &amp; Läder)</option>
                    <option value="harvest_green">🟢 Harvest (Skogsgrön)</option>
                    <option value="monochrome_accent">⚫ Mono Deluxe (Svartvitt)</option>
                  </select>
                </div>

                <div>
                  <label for="cover-studio-aging" class="block text-[10px] font-bold text-secondary mb-0.5">Vinylpatina &amp; Slitage:</label>
                  <select id="cover-studio-aging" v-model="aiAgingEffect" :disabled="isGeneratingCover" class="select select-bordered w-full bg-base-100 select-xs text-[10px]" @change="generateCoverWithAi({ force: true })">
                    <option value="ringwear">💿 Vinylring (Ringwear)</option>
                    <option value="both">📜 Ring + Kartongveck</option>
                    <option value="worn_cardboard">📦 Endast kartong</option>
                    <option value="none">✨ Nyskick / Rent</option>
                  </select>
                </div>
              </div>

              <div class="grid grid-cols-2 gap-2">
                <div>
                  <label for="cover-studio-filter" class="block text-[10px] font-bold text-secondary mb-0.5">Fotofilter / Färgton:</label>
                  <select id="cover-studio-filter" v-model="aiPhotoFilter" :disabled="isGeneratingCover" class="select select-bordered w-full bg-base-100 select-xs text-[10px]" @change="generateCoverWithAi({ force: true })">
                    <option value="vintage_warm">🎞️ Analog Ektachrome</option>
                    <option value="natural">📷 Naturliga färger</option>
                    <option value="bw">🖤 Rå svartvit / Duotone</option>
                    <option value="punchy">💥 Rikt mättat 70-tal</option>
                  </select>
                </div>

                <div>
                  <label for="cover-studio-badge" class="block text-[10px] font-bold text-secondary mb-0.5">Format-badge:</label>
                  <select id="cover-studio-badge" v-model="aiBadgeFormat" :disabled="isGeneratingCover" class="select select-bordered w-full bg-base-100 select-xs text-[10px]" @change="generateCoverWithAi({ force: true })">
                    <option value="45_rpm">45 R.P.M.</option>
                    <option value="stereo">FULL STEREO</option>
                    <option value="mono">HI-FI MONO</option>
                  </select>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 3. Action Footer -->
      <div class="border-t border-primary/20 p-3 sm:p-4 bg-base-200/95 backdrop-blur-md shrink-0 flex flex-wrap items-center justify-between gap-2">
        <template v-if="!isGeneratingCover && !generatedCoverResult">
          <button
            type="button"
            class="btn btn-ghost btn-sm rounded-full cursor-pointer"
            @click="closeModal"
          >
            Avbryt
          </button>
          <div class="flex items-center gap-2">
            <button
              type="button"
              class="btn btn-outline btn-secondary btn-sm rounded-full font-bold gap-1 cursor-pointer"
              @click="randomizeCoverStyle"
            >
              <span>🎲 Slumpa stil</span>
            </button>
            <button
              type="button"
              class="btn btn-primary btn-sm rounded-full font-bold px-5 shadow-lg shadow-primary/30 flex items-center gap-2 cursor-pointer"
              @click="generateCoverWithAi({ force: true })"
            >
              <span>{{ aiCoverSource === 'photo' ? '📷' : '✨' }}</span>
              <span>{{ aiCoverSource === 'photo' ? 'Skapa från foto' : 'Generera med AI' }}</span>
            </button>
          </div>
        </template>

        <template v-else-if="isGeneratingCover">
          <span class="text-xs text-primary font-mono animate-pulse flex items-center gap-1.5">
            <span>⏳</span> Komponerar singelomslag med typografi...
          </span>
          <button
            type="button"
            class="btn btn-ghost btn-sm rounded-full text-xs cursor-pointer"
            @click="closeModal"
          >
            Avbryt
          </button>
        </template>

        <template v-else-if="generatedCoverResult">
          <div class="flex items-center gap-2">
            <button
              type="button"
              class="btn btn-outline btn-secondary btn-sm rounded-full gap-1.5 font-bold text-xs cursor-pointer"
              :disabled="isGeneratingCover"
              title="Slumpa fram en helt ny kombination av layout, färg och patina!"
              @click="randomizeCoverStyle"
            >
              <span>🎲</span>
              <span>Slumpa ny stil</span>
            </button>
          </div>

          <div class="flex items-center gap-2">
            <button
              type="button"
              class="btn btn-ghost btn-sm rounded-full text-xs cursor-pointer"
              @click="closeModal"
            >
              Avbryt
            </button>
            <button
              type="button"
              class="btn btn-primary btn-sm rounded-full font-bold px-5 shadow-lg shadow-primary/30 text-xs sm:text-sm cursor-pointer"
              :disabled="isGeneratingCover || isPreparingLocalPhoto"
              @click="applyGeneratedCover"
            >
              <span>✓</span>
              <span>Använd detta omslag</span>
            </button>
          </div>
        </template>
      </div>
    </div>
  </div>

  <AdminCoverStudioZoomModal
    :open="showCoverZoomModal && Boolean(generatedCoverResult)"
    :song-title="songTitle"
    :cover-url="generatedCoverResult?.coverUrl || generatedCoverResult?.url || null"
    :style-name="generatedCoverResult?.styleName || aiStylePreset"
    :layout-name="generatedCoverResult?.layout || aiLayout"
    :catalog-number="aiCatalogNumber"
    @close="showCoverZoomModal = false"
    @apply="applyGeneratedCover"
  />
  <AdminMediaLibraryPickerModal
    v-model="showLibraryPicker"
    :current-url="selectedLibraryPhoto?.url"
    @select="onLibraryPhotoSelected"
  />
</template>
