<script setup lang="ts">
import type { GalleryItem, NewsPost } from '~/types'
import { createLatestSelectionGuard } from '~/utils/async-selection-guard'
import {
  createPendingMediaDraft,
  dataUrlToBlob,
  isTemporaryPreviewUrl,
  prepareLocalSourcePhotoForStudio,
  revokeObjectUrlSafe,
  revokePendingMediaDraft,
  type PendingMediaDraft,
} from '~/utils/pending-media'

interface NewsHashtag {
  id: string
  tag: string
  category?: string | null
  isActive?: boolean | null
}

interface ShareNewsItem {
  id: string
  title: string
  notes: string
  imageUrl?: string
}

definePageMeta({
  layout: 'admin',
  middleware: 'admin-auth',
})

useSeoMeta({
  title: 'Nyheter & Inlägg | Det 7:e Gunget Admin',
})

const { showToast } = useAdminToast()
const { isUploading, uploadProgress, uploadAdminFile, resetUploadOperation } = useAdminUpload('admin-news')
const { translateField, isFieldTranslating } = useTranslation()
const isPreparingCover = ref(false)
const coverSelectionGuard = createLatestSelectionGuard()

const pendingNewsCoverDraft = ref<PendingMediaDraft | null>(null)
const showLibraryPicker = ref(false)

const onLibraryCoverSelected = (image: { url: string; name: string }) => {
  onManualNewsCoverChange()
  form.coverImageUrl = image.url
  showToast(`✓ Bild vald från mediebiblioteket (${image.name}). Spara inlägget för att verkställa.`)
}
const editingExpectedUpdatedAt = ref<string | null>(null)
const newsConflictMessage = ref<string | null>(null)
const newsSaveErrorMessage = ref<string | null>(null)
const aiNewsError = ref<string | null>(null)
let newsAiAbortController: AbortController | null = null
let newsAiSequence = 0
let newsFormSessionId = 0

const clearPendingNewsCoverDraft = () => {
  isPreparingCover.value = false
  coverSelectionGuard.invalidate()
  if (pendingNewsCoverDraft.value) {
    revokePendingMediaDraft(pendingNewsCoverDraft.value)
    pendingNewsCoverDraft.value = null
  }
  aiNewsError.value = null
  newsConflictMessage.value = null
  newsSaveErrorMessage.value = null
}

const abortPendingNewsAi = () => {
  if (newsAiAbortController) {
    newsAiAbortController.abort()
    newsAiAbortController = null
  }
  newsAiSequence += 1
  isGeneratingAi.value = false
}

const displayedNewsCoverUrl = computed(() => {
  return pendingNewsCoverDraft.value?.objectUrl || form.coverImageUrl
})

const uploadCoverImage = async (event: Event) => {
  if (isSaving.value) return
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return

  const sessionAtStart = newsFormSessionId
  abortPendingNewsAi()
  isPreparingCover.value = true
  let skipDuplicateCheck = false
  try {
    const { checkAndPromptDuplicateImage } = useDuplicateUploadPrompt()
    const dup = await checkAndPromptDuplicateImage(file, file.name)
    if (sessionAtStart !== newsFormSessionId || editingId.value === null) {
      isPreparingCover.value = false
      return
    }
    if (dup.decision === 'cancel') {
      isPreparingCover.value = false
      showToast('Uppladdningen avbröts.')
      return
    }
    if (dup.decision === 'use_existing') {
      isPreparingCover.value = false
      clearPendingNewsCoverDraft()
      form.coverImageUrl = dup.url
      aiNewsError.value = null
      showToast(`✓ Befintlig bild vald från mediebiblioteket (${dup.name}). Spara inlägget för att verkställa.`)
      return
    }
    if (dup.decision === 'upload_anyway') {
      skipDuplicateCheck = true
    }
  } catch {
    // Proceed with local preparation if duplicate check fails
  }

  await coverSelectionGuard.runLatest(
    async () => {
      // Zero premature upload: prepare local preview draft; upload only on Save
      return await prepareLocalSourcePhotoForStudio(file)
    },
    {
      onFinally: (current) => { if (current) isPreparingCover.value = false },
      onCommit: (prepared) => {
        revokeObjectUrlSafe(prepared.objectUrl)
        if (sessionAtStart !== newsFormSessionId || editingId.value === null) return
        const draft = createPendingMediaDraft(prepared.blob, prepared.filename, 'local-file')
        draft.skipDuplicateCheck = skipDuplicateCheck
        if (pendingNewsCoverDraft.value) {
          revokePendingMediaDraft(pendingNewsCoverDraft.value)
        }
        pendingNewsCoverDraft.value = draft
        aiNewsError.value = null
        showToast('✓ Omslagsbild vald för förhandsvisning! Den sparas när du klickar på Spara inlägg.')
      },
      onStale: (prepared) => {
        revokeObjectUrlSafe(prepared.objectUrl)
      },
      onError: (err) => {
        if (sessionAtStart !== newsFormSessionId || editingId.value === null) return
        const msg = err instanceof Error ? err.message : 'Kunde inte läsa vald bildfil'
        showToast(`⚠️ ${msg}`)
      },
    },
  )
}

const isGeneratingAi = ref(false)
const includeBandInAi = ref(false)
const aiCustomHint = ref('')

const generateNewsAiImage = async () => {
  if (isSaving.value) return
  if (!form.titleSv.trim() && !form.bodySv.trim() && !aiCustomHint.value.trim()) {
    showToast('⚠️ Skriv åtminstone en rubrik eller text först så AI:n vet vad bilden ska föreställa!')
    return
  }

  if (newsAiAbortController) {
    newsAiAbortController.abort()
    newsAiAbortController = null
  }
  const controller = new AbortController()
  newsAiAbortController = controller
  const seq = ++newsAiSequence
  const sessionAtStart = newsFormSessionId

  const isStale = () => {
    return (
      seq !== newsAiSequence
      || sessionAtStart !== newsFormSessionId
      || editingId.value === null
      || controller.signal.aborted
    )
  }

  coverSelectionGuard.invalidate()
  isPreparingCover.value = false
  isGeneratingAi.value = true
  aiNewsError.value = null
  try {
    const res = await $fetch<{
      success: boolean
      temporary?: boolean
      previewDataUrl?: string
      imageUrl?: string
      extension?: string
    }>('/api/admin/news/generate-image-ai', {
      method: 'POST',
      signal: controller.signal,
      body: {
        title: form.titleSv,
        body: form.bodySv,
        includeBand: includeBandInAi.value,
        customHint: aiCustomHint.value,
      },
    })

    if (isStale()) return

    const previewData = res.previewDataUrl || res.imageUrl
    if (res.success && previewData && previewData.startsWith('data:image/')) {
      const blob = dataUrlToBlob(previewData)
      const safeSlug = (form.titleSv || 'news').toLowerCase().replace(/[^a-z0-9]/g, '-').slice(0, 25)
      const ext = res.extension || '.jpg'
      const draft = createPendingMediaDraft(blob, `news-ai-${safeSlug}-${Date.now()}${ext}`, 'server-preview')
      if (pendingNewsCoverDraft.value) {
        revokePendingMediaDraft(pendingNewsCoverDraft.value)
      }
      pendingNewsCoverDraft.value = draft
      showToast('✨ Förhandsvisning skapad! Bilden sparas permanent när du klickar på Spara inlägg.')
    } else {
      aiNewsError.value = 'Förhandsvisningen kunde inte skapas. Försök igen.'
      showToast(`⚠️ ${aiNewsError.value}`)
    }
  } catch (err: unknown) {
    if (isStale()) return
    const errName = (err as { name?: string })?.name
    if (errName === 'AbortError') return
    const errObj = err as { data?: { message?: string }; message?: string } | null
    aiNewsError.value = errObj?.data?.message || errObj?.message || 'Förhandsvisningen kunde inte skapas. Försök igen.'
    showToast(`⚠️ ${aiNewsError.value}`)
  } finally {
    if (seq === newsAiSequence) {
      if (newsAiAbortController === controller) {
        newsAiAbortController = null
      }
      isGeneratingAi.value = false
    }
  }
}

const { data: newsList, refresh: refreshNews } = await useFetch<NewsPost[]>('/api/admin/news', {
  default: () => [],
})
const { data: hashtagsData } = useFetch<NewsHashtag[]>('/api/admin/hashtags', { default: () => [], lazy: true })
const { data: galleryData } = useFetch<GalleryItem[]>('/api/gallery', { default: () => [], lazy: true })

const allHashtags = computed<NewsHashtag[]>(() => (Array.isArray(hashtagsData.value) ? hashtagsData.value : []))
const availableNewsTags = computed(() => {
  return allHashtags.value.filter((t) => {
    if (!t?.isActive || !t?.category) return false
    if (t.category === 'all') return true
    return t.category.split(',').map((s: string) => s.trim()).includes('news')
  })
})

const editingId = ref<string | null>(null)
const isSaving = ref(false)
const selectedNewsTags = ref<string[]>([])
const shareModalOpen = ref(false)
const selectedShareItem = ref<ShareNewsItem | null>(null)

const form = reactive({
  id: '',
  titleSv: '',
  titleEn: '',
  bodySv: '',
  bodyEn: '',
  coverImageUrl: '',
  isPublished: true,
  publishedAtInput: '',
  postToSocials: false,
})

const { isDirty: isFormDirty, markClean: markNewsClean } = useFormDirty(
  () => ({
    ...form,
    pendingCoverDraftId: pendingNewsCoverDraft.value?.draftId || '',
  }),
  computed(() => editingId.value !== null),
)

onBeforeUnmount(() => {
  coverSelectionGuard.dispose()
  resetUploadOperation()
  abortPendingNewsAi()
  clearPendingNewsCoverDraft()
})
const isScheduledForm = computed(() => {
  if (!form.isPublished || !form.publishedAtInput) return false
  const ts = new Date(form.publishedAtInput).getTime()
  return !Number.isNaN(ts) && ts > Date.now()
})

const isPostScheduled = (post: NewsPost) => {
  if (!post.publishedAt) return false
  const ts = new Date(post.publishedAt).getTime()
  return !Number.isNaN(ts) && ts > Date.now()
}

const toDatetimeLocal = (raw: Date | number | string | null | undefined) => {
  const d = raw ? new Date(raw) : new Date()
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const resetForm = () => {
  form.id = ''
  form.titleSv = ''
  form.titleEn = ''
  form.bodySv = ''
  form.bodyEn = ''
  form.coverImageUrl = ''
  form.isPublished = true
  form.publishedAtInput = toDatetimeLocal(new Date())
  form.postToSocials = false
  selectedNewsTags.value = availableNewsTags.value.map((t) => t.tag)
}

const openAddNews = () => {
  if (isSaving.value) return
  if (isFormDirty.value) {
    const ok = confirm('⚠️ Du har osparade ändringar i nyhetsformuläret.\n\nVill du avbryta och börja på ett nytt inlägg istället?')
    if (!ok) return
  }
  abortPendingNewsAi()
  clearPendingNewsCoverDraft()
  newsFormSessionId += 1
  editingExpectedUpdatedAt.value = null
  resetForm()
  markNewsClean()
  editingId.value = 'new'
}

const openEditNews = (post: NewsPost) => {
  if (isSaving.value) return
  if (isFormDirty.value && editingId.value !== post.id) {
    const ok = confirm('⚠️ Du har osparade ändringar i nyhetsformuläret.\n\nVill du avbryta och redigera detta inlägg istället?')
    if (!ok) return
  }
  abortPendingNewsAi()
  clearPendingNewsCoverDraft()
  newsFormSessionId += 1
  editingExpectedUpdatedAt.value = post.updatedAt ? new Date(post.updatedAt).toISOString() : null
  form.id = post.id
  form.titleSv = post.titleSv || ''
  form.titleEn = post.titleEn || ''
  form.bodySv = post.bodySv || ''
  form.bodyEn = post.bodyEn || ''
  form.coverImageUrl = post.coverImageUrl || ''
  form.isPublished = Boolean(post.publishedAt)
  form.publishedAtInput = toDatetimeLocal(post.publishedAt || post.createdAt || new Date())
  form.postToSocials = false
  selectedNewsTags.value = availableNewsTags.value.map((t) => t.tag)
  markNewsClean()
  editingId.value = post.id
}

const reloadConflictedNews = async () => {
  const currentId = form.id
  const session = newsFormSessionId
  await refreshNews()
  if (session !== newsFormSessionId || isSaving.value) return
  const latest = (newsList.value || []).find((p: NewsPost) => p.id === currentId)
  if (latest) {
    abortPendingNewsAi()
    clearPendingNewsCoverDraft()
    editingExpectedUpdatedAt.value = latest.updatedAt ? new Date(latest.updatedAt).toISOString() : null
    form.titleSv = latest.titleSv || ''
    form.titleEn = latest.titleEn || ''
    form.bodySv = latest.bodySv || ''
    form.bodyEn = latest.bodyEn || ''
    form.coverImageUrl = latest.coverImageUrl || ''
    form.isPublished = Boolean(latest.publishedAt)
    form.publishedAtInput = toDatetimeLocal(latest.publishedAt || latest.createdAt || new Date())
    markNewsClean()
    showToast('✓ Senaste versionen av inlägget har laddats in.')
  }
}

const cancelEdit = () => {
  if (isSaving.value) return
  if (isFormDirty.value) {
    const ok = confirm('Är du säker på att du vill avbryta och slänga osparade ändringar?')
    if (!ok) return
  }
  abortPendingNewsAi()
  clearPendingNewsCoverDraft()
  newsFormSessionId += 1
  editingExpectedUpdatedAt.value = null
  editingId.value = null
}

const discardForm = () => {
  if (isSaving.value) return
  abortPendingNewsAi()
  clearPendingNewsCoverDraft()
  newsFormSessionId += 1
  editingExpectedUpdatedAt.value = null
  editingId.value = null
}

const clearCoverImage = () => {
  if (isSaving.value) return
  abortPendingNewsAi()
  isPreparingCover.value = false
  coverSelectionGuard.invalidate()
  if (pendingNewsCoverDraft.value) {
    revokePendingMediaDraft(pendingNewsCoverDraft.value)
    pendingNewsCoverDraft.value = null
  } else {
    form.coverImageUrl = ''
  }
}

const onManualNewsCoverChange = () => {
  if (isSaving.value) return
  abortPendingNewsAi()
  isPreparingCover.value = false
  coverSelectionGuard.invalidate()
  if (pendingNewsCoverDraft.value) {
    revokePendingMediaDraft(pendingNewsCoverDraft.value)
    pendingNewsCoverDraft.value = null
  }
}

const toggleTag = (tag: string) => {
  if (selectedNewsTags.value.includes(tag)) {
    selectedNewsTags.value = selectedNewsTags.value.filter((t) => t !== tag)
  } else {
    selectedNewsTags.value.push(tag)
  }
}

const saveNews = async () => {
  if (isSaving.value || isGeneratingAi.value || isPreparingCover.value) return

  // 1. Validate form BEFORE any media upload
  if (!form.titleSv.trim() || !form.bodySv.trim()) {
    newsSaveErrorMessage.value = 'Svensk rubrik och brödtext måste fyllas i.'
    showToast('⚠️ Svensk rubrik och brödtext måste fyllas i.')
    return
  }
  if (form.coverImageUrl && isTemporaryPreviewUrl(form.coverImageUrl)) {
    newsSaveErrorMessage.value = 'Tillfälliga förhandsvisningslänkar kan inte sparas direkt.'
    showToast('⚠️ Tillfälliga förhandsvisningslänkar kan inte sparas direkt.')
    return
  }

  newsConflictMessage.value = null
  newsSaveErrorMessage.value = null
  isSaving.value = true
  const sessionAtSave = newsFormSessionId

  try {
    let finalCoverUrl = form.coverImageUrl

    // 2. Persist pending image ONCE at Save time (reusing cached URL on DB-failure retry)
    if (pendingNewsCoverDraft.value) {
      if (pendingNewsCoverDraft.value.uploadedPermanentUrl) {
        finalCoverUrl = pendingNewsCoverDraft.value.uploadedPermanentUrl
      } else {
        try {
          const draft = pendingNewsCoverDraft.value
          const file = new File([draft.blob], draft.filename, { type: draft.contentType })
          const uploadedUrl = await uploadAdminFile(file, {
            uploadOperationId: draft.uploadOperationId,
            contextKey: 'admin-news-cover',
            checkDuplicates: !draft.skipDuplicateCheck,
            onOperationIdChange: (nextId) => {
              draft.uploadOperationId = nextId || undefined
            },
          })
          if (sessionAtSave !== newsFormSessionId) return
          draft.uploadedPermanentUrl = uploadedUrl
          finalCoverUrl = uploadedUrl
        } catch (uploadErr: unknown) {
          if (isUploadCancelledError(uploadErr)) {
            showToast('Sparandet avbröts. Dina ändringar finns kvar.')
            return
          }
          const msg = uploadErr instanceof Error ? uploadErr.message : 'Bilden kunde inte sparas.'
          newsSaveErrorMessage.value = `Bilden kunde inte sparas. Dina ändringar finns kvar. (${msg})`
          showToast('⚠️ Bilden kunde inte sparas. Dina ändringar finns kvar.')
          return
        }
      }
    }

    const res = await $fetch<{ success: boolean; id: string; updatedAt?: string; social?: { success: boolean; message?: string } }>('/api/admin/news', {
      method: 'POST',
      body: {
        id: form.id || undefined,
        expectedUpdatedAt: form.id ? editingExpectedUpdatedAt.value : undefined,
        titleSv: form.titleSv,
        titleEn: form.titleEn,
        bodySv: form.bodySv,
        bodyEn: form.bodyEn,
        coverImageUrl: finalCoverUrl,
        isPublished: form.isPublished,
        publishedAt: form.isPublished && form.publishedAtInput ? new Date(form.publishedAtInput).toISOString() : null,
        postToSocials: form.postToSocials,
        hashtags: selectedNewsTags.value,
      },
    })

    if (sessionAtSave !== newsFormSessionId) return

    form.coverImageUrl = finalCoverUrl
    clearPendingNewsCoverDraft()
    editingExpectedUpdatedAt.value = null
    editingId.value = null
    isSaving.value = false
    await refreshNews()
    if (sessionAtSave !== newsFormSessionId) return

    if (res?.social) {
      showToast(
        res.social.success
          ? `✓ Nyhetsinlägget sparades! 📱 ${res.social.message || 'Delat!'}`
          : `⚠️ Inlägget sparades, men social delning misslyckades: ${res.social.message || 'Fel'}`,
      )
    } else {
      showToast('✓ Nyhetsinlägget sparades!')
    }
  } catch (err: unknown) {
    if (sessionAtSave !== newsFormSessionId) return
    const e = err as { statusCode?: number; status?: number; data?: { statusCode?: number; message?: string; data?: { code?: string } }; message?: string }
    const statusCode = e?.statusCode || e?.status || e?.data?.statusCode
    const msg = e?.data?.message || e?.message || 'Okänt fel'
    if (statusCode === 409 || e?.data?.data?.code === 'CONFLICT') {
      newsConflictMessage.value = msg
      showToast(`⚠️ ${msg}`)
    } else {
      newsSaveErrorMessage.value = `Kunde inte spara: ${msg}`
      showToast(`⚠️ Kunde inte spara: ${msg}`)
    }
  } finally {
    if (sessionAtSave === newsFormSessionId) {
      isSaving.value = false
    }
  }
}

const deleteNews = async (post: NewsPost) => {
  if (!confirm(`Vill du radera nyhetsinlägget "${post.titleSv}"?`)) return
  try {
    await $fetch(`/api/admin/news?id=${encodeURIComponent(post.id)}`, { method: 'DELETE' })
    await refreshNews()
    showToast('✓ Nyhetsinlägget raderades.')
  } catch (err: unknown) {
    const e = err as { data?: { message?: string }; message?: string }
    showToast(`⚠️ Kunde inte radera: ${e?.data?.message || e?.message || 'Fel'}`)
  }
}

const openShareNews = (post: NewsPost) => {
  selectedShareItem.value = {
    id: post.id,
    title: post.titleSv,
    notes: post.bodySv,
    imageUrl: post.coverImageUrl || undefined,
  }
  shareModalOpen.value = true
}

const onSocialPublished = (social: { message?: string }) => {
  showToast(`✓ ${social?.message || 'Inlägget publicerades!'}`)
}

const formatDate = (raw: Date | number | string | null | undefined) => {
  if (!raw) return 'Utkast (opublicerad)'
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) return 'Utkast'
  return d.toLocaleDateString('sv-SE', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}
</script>

<template>
  <div class="mx-auto max-w-7xl px-3 sm:px-6 pt-3 pb-12 lg:px-10 space-y-6 font-sans">
    <AdminNavBar :dirty="isFormDirty" @discard="discardForm" />

    <!-- Header -->
    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-primary/20 pb-4">
      <div>
        <div class="flex items-center gap-2">
          <h1 class="text-2xl sm:text-3xl font-heading font-bold text-primary">
            Nyheter &amp; Banduppdateringar
          </h1>
          <AdminHelpTooltip
            title="Nyheter & Svepbar Hero"
            summary="Publicera eller schemalägg nyhetsinlägg som visas i den svepbara Nyhets-heron på startsidan (senaste 5 inläggen) och på /news."
            section-id="sec-admin-news"
          />
        </div>
        <p class="text-xs sm:text-sm text-base-content/70 mt-1">
          De 5 senaste publicerade inläggen syns automatiskt i nyhetskarusellen på startsidan.
        </p>
      </div>

      <div class="flex items-center gap-2">
        <NuxtLink to="/news" target="_blank" class="btn btn-outline btn-sm rounded-xl font-bold">
          Visa /news ↗
        </NuxtLink>
        <button type="button" class="btn btn-primary btn-sm rounded-xl font-bold px-4 cursor-pointer" :disabled="isSaving" @click="openAddNews">
          + Nytt inlägg
        </button>
      </div>
    </div>

    <!-- Create / Edit Form -->
    <fieldset v-if="editingId !== null" :disabled="isSaving" class="stage-card min-w-0 p-5 sm:p-7 rounded-2xl border border-primary/35 shadow-xl space-y-5 bg-base-200/60">
      <div class="flex items-center justify-between border-b border-primary/15 pb-3">
        <h2 class="font-heading text-xl font-bold text-primary">
          {{ editingId === 'new' ? 'Skapa nytt nyhetsinlägg' : 'Redigera nyhetsinlägg' }}
        </h2>
        <button type="button" class="btn btn-ghost btn-xs" :disabled="isSaving" @click="cancelEdit">
          ✕ Avbryt
        </button>
      </div>

      <div
        v-if="newsConflictMessage"
        role="alert"
        class="p-3 rounded-xl bg-warning/15 border border-warning/40 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2"
      >
        <span class="font-semibold">⚠️ {{ newsConflictMessage }}</span>
        <button type="button" class="btn btn-xs btn-warning font-bold cursor-pointer shrink-0" @click="reloadConflictedNews">
          ↻ Ladda senaste versionen
        </button>
      </div>

      <div
        v-if="newsSaveErrorMessage"
        role="alert"
        class="p-3 rounded-xl bg-error/15 border border-error/40 text-xs text-error flex flex-col sm:flex-row sm:items-center justify-between gap-2"
      >
        <span class="font-semibold">⚠️ {{ newsSaveErrorMessage }}</span>
        <button type="button" class="btn btn-xs btn-outline btn-error font-bold cursor-pointer shrink-0" :disabled="isSaving || isPreparingCover || isGeneratingAi" @click="saveNews">
          ↻ Försök igen
        </button>
      </div>

      <div class="grid md:grid-cols-2 gap-4">
        <div>
          <label class="block text-xs font-bold uppercase tracking-wider text-secondary mb-1">Rubrik (Svenska) *</label>
          <input
            v-model="form.titleSv"
            type="text"
            placeholder="T.ex. Ny singel ute nu – lyssna i Jukeboxen!"
            class="input input-bordered input-sm w-full bg-base-100"
          >
        </div>
        <div>
          <div class="flex items-center justify-between mb-1">
            <label class="block text-xs font-bold uppercase tracking-wider text-secondary">Rubrik (Engelska)</label>
            <button
              type="button"
              class="btn btn-ghost btn-xs text-[11px] text-primary"
              :disabled="isFieldTranslating('newsTitleEn')"
              @click="translateField(form.titleSv, (val) => form.titleEn = val, 'newsTitleEn')"
            >
              {{ isFieldTranslating('newsTitleEn') ? '⏳ Översätter...' : '✨ Översätt (Sv → En)' }}
            </button>
          </div>
          <input
            v-model="form.titleEn"
            type="text"
            placeholder="Valfri engelsk översättning..."
            class="input input-bordered input-sm w-full bg-base-100"
          >
        </div>
      </div>

      <div class="grid md:grid-cols-2 gap-4">
        <div>
          <label class="block text-xs font-bold uppercase tracking-wider text-secondary mb-1">Brödtext (Svenska) *</label>
          <textarea
            v-model="form.bodySv"
            rows="5"
            placeholder="Skriv nyhetsinlägget här..."
            class="textarea textarea-bordered textarea-sm w-full bg-base-100 leading-relaxed"
          />
        </div>
        <div>
          <div class="flex items-center justify-between mb-1">
            <label class="block text-xs font-bold uppercase tracking-wider text-secondary">Brödtext (Engelska)</label>
            <button
              type="button"
              class="btn btn-ghost btn-xs text-[11px] text-primary"
              :disabled="isFieldTranslating('newsBodyEn')"
              @click="translateField(form.bodySv, (val) => form.bodyEn = val, 'newsBodyEn')"
            >
              {{ isFieldTranslating('newsBodyEn') ? '⏳ Översätter...' : '✨ Översätt (Sv → En)' }}
            </button>
          </div>
          <textarea
            v-model="form.bodyEn"
            rows="5"
            placeholder="Valfri engelsk brödtext..."
            class="textarea textarea-bordered textarea-sm w-full bg-base-100 leading-relaxed"
          />
        </div>
      </div>

      <!-- Cover image URL, direct upload, or quick gallery pick -->
      <div class="grid md:grid-cols-2 gap-4 items-end">
        <div>
          <div class="flex flex-wrap items-center justify-between gap-1.5 mb-1">
            <label class="block text-xs font-bold uppercase tracking-wider text-secondary">Omslagsbild (URL eller ladda upp)</label>
            <div class="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                class="btn btn-outline btn-primary btn-xs rounded-lg cursor-pointer"
                :disabled="isUploading || isSaving"
                @click="showLibraryPicker = true"
              >
                🗂️ Välj från mediebiblioteket
              </button>
              <label class="btn btn-outline btn-primary btn-xs rounded-lg cursor-pointer">
                <span>{{ isUploading ? `⏳ ${uploadProgress}%` : '📁 Ladda upp bild' }}</span>
                <input type="file" accept="image/*" class="hidden" :disabled="isUploading || isSaving" @change="uploadCoverImage">
              </label>
            </div>
          </div>
          <input
            v-model="form.coverImageUrl"
            :disabled="isSaving"
            type="text"
            placeholder="/media/... eller https://..."
            class="input input-bordered input-sm w-full bg-base-100"
            @input="onManualNewsCoverChange"
          >
        </div>
        <div>
          <label class="block text-xs font-bold uppercase tracking-wider text-secondary mb-1">Eller välj från Galleriet</label>
          <select
            :value="form.coverImageUrl"
            class="select select-bordered select-sm w-full bg-base-100"
            :disabled="isSaving"
            @change="onManualNewsCoverChange(); form.coverImageUrl = ($event.target as HTMLSelectElement).value"
          >
            <option value="">-- Välj galleribild (valfritt) --</option>
            <option
              v-for="gal in galleryData || []"
              :key="gal.id"
              :value="gal.mediaUrl"
            >
              {{ gal.captionSv || gal.mediaUrl }}
            </option>
          </select>
        </div>
      </div>

      <!-- AI News Image Generator + Preview -->
      <div class="p-3.5 rounded-xl bg-base-100/70 border border-primary/20 space-y-3">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div class="space-y-0.5">
            <span class="text-xs font-bold text-primary flex items-center gap-1.5">
              <span>🤖</span>
              <span>AI-bildgenerator utifrån nyhetstexten</span>
            </span>
            <p class="text-[11px] text-base-content/65">
              Skapar automatiskt en 70-tals blues/rock-bild anpassad efter din rubrik och text.
            </p>
          </div>
          <button
            type="button"
            class="btn btn-primary btn-xs sm:btn-sm rounded-full font-bold gap-1.5 cursor-pointer shrink-0"
            :disabled="isGeneratingAi || isSaving"
            @click="generateNewsAiImage"
          >
            <span v-if="isGeneratingAi" class="loading loading-spinner loading-xs" />
            <span v-else>✨</span>
            <span>{{ isGeneratingAi ? 'Genererar bild...' : 'Skapa AI-bild' }}</span>
          </button>
        </div>

        <div class="flex flex-col sm:flex-row sm:items-center gap-3">
          <label class="flex items-center gap-2 cursor-pointer text-xs text-base-content/85 shrink-0">
            <input v-model="includeBandInAi" type="checkbox" class="checkbox checkbox-primary checkbox-xs">
            <span>🎸 Inkludera bandet (4 medlemmar)</span>
          </label>
          <input
            v-model="aiCustomHint"
            type="text"
            placeholder="Valfri extra ledtråd (t.ex. 'regnig kväll utanför skivbutik')..."
            class="input input-bordered input-xs w-full bg-base-200/70"
          >
        </div>

        <div v-if="aiNewsError" role="alert" class="p-2.5 rounded-lg bg-error/15 border border-error/40 text-xs text-error flex items-center justify-between gap-2">
          <span>⚠️ {{ aiNewsError }}</span>
          <button type="button" class="btn btn-xs btn-outline btn-error cursor-pointer shrink-0" :disabled="isGeneratingAi || isSaving" @click="generateNewsAiImage">
            ↻ Försök igen
          </button>
        </div>

        <div v-if="isGeneratingAi" class="skeleton h-36 w-full rounded-xl" />
        <div v-else-if="displayedNewsCoverUrl" class="relative h-36 rounded-xl overflow-hidden border border-primary/25 bg-base-300/60">
          <img :src="displayedNewsCoverUrl" alt="Förhandsvisning av omslagsbild" class="w-full h-full object-cover">
          <span
            v-if="pendingNewsCoverDraft"
            class="badge badge-xs badge-warning font-bold absolute bottom-2 left-2 shadow"
          >
            ⏳ Förhandsvisning (sparas vid Spara inlägg)
          </span>
          <button
            type="button"
            class="btn btn-circle btn-xs bg-neutral/80 text-neutral-content border-0 absolute top-2 right-2 cursor-pointer"
            title="Rensa bild"
            :disabled="isSaving"
            @click="clearCoverImage"
          >
            ✕
          </button>
        </div>
      </div>

      <!-- Publish Settings -->
      <div class="grid sm:grid-cols-2 gap-4 pt-2 border-t border-primary/15">
        <label class="flex items-center gap-3 cursor-pointer p-3 rounded-xl bg-base-100/70 border border-primary/15">
          <input v-model="form.isPublished" type="checkbox" class="toggle toggle-primary toggle-sm">
          <div>
            <span class="font-bold text-sm block">Publicerad på hemsidan</span>
            <span class="text-[11px] text-base-content/65">Avmarkera för att spara som dolt utkast.</span>
          </div>
        </label>

        <div v-if="form.isPublished">
          <label class="block text-xs font-bold uppercase tracking-wider text-secondary mb-1">Publiceringsdatum &amp; tid (valfritt i framtiden)</label>
          <input
            v-model="form.publishedAtInput"
            type="datetime-local"
            class="input input-bordered input-sm w-full bg-base-100"
          >
          <p class="text-[11px] text-base-content/65 mt-1">
            {{ isScheduledForm ? '⏰ Schemalagd: visas automatiskt på startsidan & /news först vid vald tidpunkt.' : 'Välj ett framtida datum & klockslag för att schemalägga publiceringen.' }}
          </p>
        </div>
      </div>

      <!-- Social Cross-post -->
      <div v-if="form.isPublished" class="p-4 rounded-xl bg-base-100/70 border border-primary/15 space-y-3">
        <div v-if="isScheduledForm" class="text-xs text-warning font-semibold">
          ⏰ Inlägget är schemalagt i framtiden — autopostning till Facebook/Instagram körs inte i förväg. Använd <strong>Dela</strong>-knappen när inlägget har släppts!
        </div>
        <label v-else class="flex items-center gap-3 cursor-pointer">
          <input v-model="form.postToSocials" type="checkbox" class="toggle toggle-secondary toggle-sm">
          <span class="font-bold text-sm">📱 Posta även automatiskt till Facebook &amp; Instagram</span>
        </label>
        <div v-if="!isScheduledForm && form.postToSocials && availableNewsTags.length > 0" class="flex flex-wrap gap-1.5 pt-1">
          <button
            v-for="tag in availableNewsTags"
            :key="tag.id"
            type="button"
            class="badge badge-sm cursor-pointer font-mono transition-all"
            :class="selectedNewsTags.includes(tag.tag) ? 'badge-primary font-bold' : 'badge-ghost opacity-60'"
            @click="toggleTag(tag.tag)"
          >
            {{ tag.tag }}
          </button>
        </div>
      </div>

      <div class="flex justify-end gap-2 pt-2">
        <button type="button" class="btn btn-ghost btn-sm rounded-xl" @click="cancelEdit">
          Avbryt
        </button>
        <button
          type="button"
          class="btn btn-primary btn-sm rounded-xl font-bold px-6 cursor-pointer"
          :disabled="isSaving || isPreparingCover || isGeneratingAi"
          @click="saveNews"
        >
          {{ isSaving ? 'Sparar...' : 'Spara inlägg' }}
        </button>
      </div>
    </fieldset>

    <!-- Empty State -->
    <div v-if="(newsList || []).length === 0" class="stage-card p-10 rounded-2xl text-center border border-dashed border-primary/30 space-y-3">
      <span class="text-4xl block">📰</span>
      <h2 class="font-heading text-xl text-primary font-bold">Inga nyhetsinlägg ännu</h2>
      <p class="text-sm text-base-content/70 max-w-md mx-auto">
        Klicka på "+ Nytt inlägg" för att publicera bandets första nyhet till startsidans nyhetskarusell och /news.
      </p>
    </div>

    <!-- Posts List -->
    <div v-else class="grid md:grid-cols-2 gap-5">
      <div
        v-for="post in newsList"
        :key="post.id"
        class="stage-card p-5 rounded-2xl border flex flex-col justify-between gap-4"
        :class="post.publishedAt ? 'border-primary/25' : 'border-base-content/20 opacity-85'"
      >
        <div class="space-y-3">
          <div v-if="post.coverImageUrl" class="h-40 rounded-xl overflow-hidden bg-base-300/60 border border-primary/15">
            <NuxtImg
              :src="post.coverImageUrl"
              :provider="resolveNuxtImgProvider(post.coverImageUrl)"
              :alt="post.titleSv"
              width="600"
              height="320"
              loading="lazy"
              class="w-full h-full object-cover"
            />
          </div>

          <div class="flex items-center justify-between gap-2 text-xs font-mono">
            <span
              class="badge badge-xs font-bold"
              :class="!post.publishedAt ? 'badge-ghost' : isPostScheduled(post) ? 'badge-warning' : 'badge-success'"
            >
              {{ !post.publishedAt ? 'Utkast' : isPostScheduled(post) ? '⏰ Schemalagd' : 'Publicerad' }}
            </span>
            <span class="text-base-content/60">{{ formatDate(post.publishedAt) }}</span>
          </div>

          <h3 class="font-heading text-xl font-bold text-primary leading-snug">
            {{ post.titleSv }}
          </h3>
          <p class="text-xs sm:text-sm text-base-content/80 whitespace-pre-line line-clamp-4">
            {{ post.bodySv }}
          </p>
        </div>

        <div class="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-base-content/10">
          <button
            type="button"
            class="btn btn-xs btn-outline btn-secondary rounded-lg cursor-pointer"
            @click="openShareNews(post)"
          >
            Dela
          </button>
          <button
            type="button"
            class="btn btn-xs btn-outline btn-primary rounded-lg cursor-pointer"
            @click="openEditNews(post)"
          >
            Redigera
          </button>
          <button
            type="button"
            class="btn btn-xs btn-outline btn-error rounded-lg cursor-pointer"
            @click="deleteNews(post)"
          >
            Ta bort
          </button>
        </div>
      </div>
    </div>

    <AdminMediaLibraryPickerModal
      v-model="showLibraryPicker"
      :current-url="form.coverImageUrl"
      @select="onLibraryCoverSelected"
    />

    <AdminSocialShareModal
      v-model="shareModalOpen"
      type="news"
      :item="selectedShareItem"
      @published="onSocialPublished"
    />
  </div>
</template>
