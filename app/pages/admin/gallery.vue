<script setup lang="ts">
import type { EpkDocument, GalleryItem, GigsApiResponse, SocialBroadcastOutcome, SocialHashtag } from '~/types'
import type { AdminCategoryItem } from '~/components/admin/CategoryManagerPanel.vue'
import { createLatestSelectionGuard } from '~/utils/async-selection-guard'

definePageMeta({
  layout: 'admin',
  middleware: 'admin-auth',
})

useSeoMeta({
  title: 'Galleri & Fan Central | Det 7:e Gunget Admin',
})

const { showToast } = useAdminToast()

const { data: galleryItems, refresh: refreshGallery } = await useFetch<GalleryItem[]>('/api/gallery', {
  default: () => [],
  deep: true,
  headers: { 'Cache-Control': 'no-cache' },
})
const { data: galleryCategories, refresh: refreshGalleryCategories } = await useFetch<AdminCategoryItem[]>('/api/admin/gallery/categories', {
  default: () => [],
  headers: { 'Cache-Control': 'no-cache' },
})
const { data: hashtagsData } = await useFetch<SocialHashtag[]>('/api/admin/hashtags', { default: () => [] })
const { data: gigsListData } = await useFetch<GigsApiResponse>('/api/gigs', {
  headers: { 'Cache-Control': 'no-cache' },
})
const allGigsList = computed(() => gigsListData.value?.all || [])

const editingGalleryItemRecord = computed(() =>
  editingGal.value && editingGal.value !== 'new'
    ? (galleryItems.value || []).find((i) => i.id === editingGal.value) || null
    : null,
)

const onGalleryItemGigLinksUpdated = async (payload: {
  entityId: string
  gigIds: string[]
  previousUpdatedAt: string | null
  updatedAt: string
}) => {
  await refreshGallery()
  if (editingGal.value !== payload.entityId) return
  if (payload.previousUpdatedAt !== null && payload.previousUpdatedAt === version.value) {
    const fresh = (galleryItems.value || []).find((i) => i.id === payload.entityId)
    if (fresh) capture(fresh)
    else version.value = payload.updatedAt
  }
}

// ---------------- SAFE BULK GIG ASSOCIATION ----------------
const bulkSelectedPhotoIds = ref<Set<string>>(new Set())
const bulkTargetGigId = ref('')
const isBulkLinking = ref(false)

const toggleBulkSelectPhoto = (id: string) => {
  const next = new Set(bulkSelectedPhotoIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  bulkSelectedPhotoIds.value = next
}

const clearBulkSelection = () => {
  bulkSelectedPhotoIds.value = new Set()
  bulkTargetGigId.value = ''
}

const runBulkAssociateToGig = async () => {
  if (bulkSelectedPhotoIds.value.size === 0 || !bulkTargetGigId.value || isBulkLinking.value) return
  isBulkLinking.value = true
  try {
    const res = await $fetch<{ success: boolean; addedCount: number; skippedCount: number }>('/api/admin/gallery/bulk-gigs', {
      method: 'POST',
      body: {
        gigId: bulkTargetGigId.value,
        galleryItemIds: Array.from(bulkSelectedPhotoIds.value),
      },
    })
    await refreshGallery()
    const targetGig = allGigsList.value.find((g) => g.id === bulkTargetGigId.value)
    const gigLabel = targetGig ? `${targetGig.venue} (${formatCalendarIsoDate(targetGig.date)})` : 'vald spelning'
    showToast(
      res.skippedCount > 0
        ? `✓ Kopplade ${res.addedCount} nya bilder till ${gigLabel} (${res.skippedCount} var redan kopplade).`
        : `✓ Kopplade ${res.addedCount} bilder till ${gigLabel}!`,
    )
    clearBulkSelection()
  } catch (err) {
    showToast(`⚠️ Kunde inte masskoppla bilder: ${getErrorMessage(err, 'Fel')}`)
  } finally {
    isBulkLinking.value = false
  }
}

const GALLERY_SUGGESTED_PRESETS = [
  { slug: 'live', nameSv: 'Live', nameEn: 'Live' },
  { slug: 'backstage', nameSv: 'Backstage', nameEn: 'Backstage' },
  { slug: 'repetitioner', nameSv: 'Repetitioner', nameEn: 'Rehearsals' },
  { slug: 'studio', nameSv: 'Studio', nameEn: 'Studio' },
  { slug: 'ovrigt', nameSv: 'Övrigt', nameEn: 'Other' },
] as const

const categoryNameById = computed(() => {
  const map = new Map<string, string>()
  for (const cat of galleryCategories.value || []) {
    map.set(cat.id, cat.nameSv)
  }
  return map
})

const onCategoriesChanged = async () => {
  await Promise.all([refreshGalleryCategories(), refreshGallery()])
  if (
    selectedSubcategoryFilter.value !== 'all'
    && selectedSubcategoryFilter.value !== 'uncategorized'
    && !(galleryCategories.value || []).some((c) => c.id === selectedSubcategoryFilter.value)
  ) {
    selectedSubcategoryFilter.value = 'all'
  }
  if (galForm.subcategoryId && !(galleryCategories.value || []).some((c) => c.id === galForm.subcategoryId)) {
    galForm.subcategoryId = ''
  }
}

const allHashtags = computed<SocialHashtag[]>(() => (Array.isArray(hashtagsData.value) ? hashtagsData.value : []))

const tagHasCategory = (tag: SocialHashtag, cat: string) => {
  if (!tag || !tag.category) return false
  if (tag.category === 'all') return true
  return tag.category.split(',').map((s: string) => s.trim()).includes(cat)
}

// ---------------- GALLERY CRUD STATE ----------------
const editingGal = ref<string | null>(null)
const galForm = reactive({
  id: '',
  category: 'photo',
  subcategoryId: '',
  mediaUrl: '',
  frameStyle: 'polaroid',
  rotation: 0,
  captionSv: '',
  captionEn: '',
  altTextSv: '',
  altTextEn: '',
  takenAt: '',
  isEpk: false,
  epkTitleSv: '',
  epkTitleEn: '',
  epkResolution: '',
  showOnBandPage: false,
  postToSocials: false,
})

const selectedGalTags = ref<string[]>([])
const availableGalTags = computed(() => {
  return allHashtags.value.filter((t) => t.isActive && (tagHasCategory(t, 'photo') || tagHasCategory(t, 'gig') || tagHasCategory(t, 'song')))
})

const toggleGalTag = (tag: string) => {
  if (selectedGalTags.value.includes(tag)) {
    selectedGalTags.value = selectedGalTags.value.filter((t) => t !== tag)
  } else {
    selectedGalTags.value.push(tag)
  }
}

const galSocialPreview = computed(() => {
  const caption = galForm.captionSv.trim() || 'Nytt foto från replokalen & scenen med Det 7:e Gunget!'
  const tags = selectedGalTags.value.join(' ')
  return `📷 NYTT I GALLERIET!\n\n"${caption}"\n\nKolla in fler bilder och ögonblick på vår webbplats! 🎸✨\n\nhttps://www.sjundegunget.se/gallery\n\n${tags}`
})

const isAnalyzingResolution = ref(false)

const autoDetectResolution = async () => {
  if (!galForm.mediaUrl) {
    showToast('⚠️ Ange eller ladda upp en bild först!')
    return
  }
  isAnalyzingResolution.value = true
  try {
    const res = await inspectImageResolution(galForm.mediaUrl)
    if (res) {
      galForm.epkResolution = res
      showToast(`✓ Analyserade bild: ${res}`)
    } else {
      showToast('⚠️ Kunde inte läsa bildens mått.')
    }
  } finally {
    isAnalyzingResolution.value = false
  }
}

const { isUploading, uploadAdminFile, resetUploadOperation } = useAdminUpload('admin-gallery')
const { translateField, isFieldTranslating } = useTranslation()
const galleryUploadGuard = createLatestSelectionGuard()
const galleryResolutionGuard = createLatestSelectionGuard()
const showLibraryPicker = ref(false)

const onLibraryPhotoSelected = async (image: { url: string; name: string }) => {
  galleryUploadGuard.invalidate()
  resetUploadOperation()
  galForm.mediaUrl = image.url
  const resToken = galleryResolutionGuard.begin()
  const res = await inspectImageResolution(image.url)
  if (!resToken.isCurrent() || galForm.mediaUrl !== image.url) return
  if (res) {
    galForm.epkResolution = res
    showToast(`✓ Bild vald från mediebiblioteket (${image.name}, ${res}). Spara för att verkställa.`)
  } else {
    showToast(`✓ Bild vald från mediebiblioteket (${image.name}). Spara för att verkställa.`)
  }
}

watch(editingGal, () => {
  galleryUploadGuard.invalidate()
  galleryResolutionGuard.invalidate()
})

onBeforeUnmount(() => {
  galleryUploadGuard.dispose()
  galleryResolutionGuard.dispose()
  resetUploadOperation()
})

const uploadFile = async (event: Event, targetCallback: (url: string) => void) => {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return

  const editingTargetAtStart = editingGal.value

  // Om det är en bild: analysera upplösningen automatiskt direkt från filen (latest-wins)!
  if (file.type.startsWith('image/')) {
    const resToken = galleryResolutionGuard.begin()
    inspectImageResolution(file).then((detected) => {
      if (!resToken.isCurrent() || editingGal.value !== editingTargetAtStart) return
      if (detected && (!galForm.epkResolution || editingGal.value === 'new')) {
        galForm.epkResolution = detected
      }
    })
  } else {
    galleryResolutionGuard.invalidate()
  }

  await galleryUploadGuard.runLatest(
    async () => {
      showToast(`⏳ Laddar upp ${file.name}...`)
      return await uploadAdminFile(file, {
        contextKey: `admin-gallery-${editingTargetAtStart || 'new'}`,
      })
    },
    {
      onCommit: (url) => {
        if (editingGal.value !== editingTargetAtStart) return
        targetCallback(url)
        showToast('✓ Bilden har laddats upp!')
      },
      onError: (err) => {
        if (editingGal.value !== editingTargetAtStart) return
        if (isUploadCancelledError(err)) {
          showToast('Uppladdningen avbröts.')
          return
        }
        showToast(`⚠️ Uppladdning misslyckades: ${getErrorMessage(err, 'Fel vid uppladdning')}`)
      },
    },
  )
}

// ---------------- BATCH UPLOAD STATE ----------------
const isBatchModalOpen = ref(false)

const openBatchModal = () => {
  isBatchModalOpen.value = true
}

const onBatchUploaded = async (count: number) => {
  await refreshGallery()
  const { fetchBandPhotos } = useBandPhotos()
  await fetchBandPhotos(true)
  showToast(`🎉 ${count} bilder har laddats upp och sparats!`)
}

// ---------------- GALLERY FILTER & EPK ----------------
const activeFilter = ref<'all' | 'epk' | 'band' | 'documents'>('all')
const selectedSubcategoryFilter = ref<string>('all')

// ---------------- EPK DOCUMENTS (PDF & PROMOTER ASSETS) ----------------
const { data: epkDocs, refresh: refreshDocs } = await useFetch<EpkDocument[]>('/api/admin/epk/documents', { deep: true })
const epkDocsManagerRef = ref<{ openAddDoc: (count?: number) => void } | null>(null)

const openAddDoc = () => {
  epkDocsManagerRef.value?.openAddDoc((epkDocs.value || []).length)
}

const filteredGalleryItems = computed(() => {
  let items = galleryItems.value || []
  if (activeFilter.value === 'epk') {
    items = items.filter((item) => item.isEpk)
  } else if (activeFilter.value === 'band') {
    items = items.filter((item) => item.showOnBandPage)
  }

  if (selectedSubcategoryFilter.value === 'uncategorized') {
    items = items.filter((item) => item.category !== 'fan_central' && !item.subcategoryId)
  } else if (selectedSubcategoryFilter.value !== 'all') {
    items = items.filter((item) => item.subcategoryId === selectedSubcategoryFilter.value)
  }

  return items
})

const epkCount = computed(() => {
  return (galleryItems.value || []).filter((item) => item.isEpk).length
})

const bandPageCount = computed(() => {
  return (galleryItems.value || []).filter((item) => item.showOnBandPage).length
})

const toggleEpk = async (item: GalleryItem) => {
  try {
    let resolutionToSend = item.epkResolution
    if (!item.isEpk && !resolutionToSend && item.mediaUrl) {
      const detected = await inspectImageResolution(item.mediaUrl)
      if (detected) {
        resolutionToSend = detected
      }
    }

    const res = await $fetch<{ success: boolean; updatedAt: Date; isEpk: boolean; epkResolution?: string }>('/api/admin/gallery/toggle-epk', {
      method: 'POST',
      body: { id: item.id, expectedUpdatedAt: item.updatedAt, resolution: resolutionToSend },
    })
    if (res.success) {
      const nextResolution = res.epkResolution || item.epkResolution
      galleryItems.value = (galleryItems.value || []).map((g) =>
        g.id === item.id
          ? { ...g, updatedAt: res.updatedAt, isEpk: res.isEpk, ...(nextResolution ? { epkResolution: nextResolution } : {}) }
          : g
      )
      showToast(res.isEpk ? `✓ Bilden har lagts till i Presskit! (📐 ${nextResolution || 'EPK'})` : '✓ Bilden togs bort från Presskit.')
    }
  } catch (err: unknown) {
    if ((err as { statusCode?: number })?.statusCode === 409) await refreshGallery()
    showToast(`⚠️ Kunde inte uppdatera EPK-status: ${getErrorMessage(err)}`)
  }
}

const toggleBandPage = async (item: GalleryItem) => {
  try {
    const res = await $fetch<{ success: boolean; updatedAt: Date; showOnBandPage: boolean }>('/api/admin/gallery/toggle-band-page', {
      method: 'POST',
      body: { id: item.id, expectedUpdatedAt: item.updatedAt },
    })
    if (res.success) {
      galleryItems.value = (galleryItems.value || []).map((g) =>
        g.id === item.id ? { ...g, updatedAt: res.updatedAt, showOnBandPage: res.showOnBandPage } : g
      )
      const { fetchBandPhotos } = useBandPhotos()
      await fetchBandPhotos(true)
      showToast(res.showOnBandPage ? '✓ Bilden är nu markerad för Bandsidan!' : '✓ Bilden togs bort från Bandsidan.')
    }
  } catch (err: unknown) {
    if ((err as { statusCode?: number })?.statusCode === 409) await refreshGallery()
    showToast(`⚠️ Kunde inte uppdatera Bandsidan-status: ${getErrorMessage(err)}`)
  }
}

watch(() => galForm.isEpk, async (isEpk) => {
  if (isEpk && !galForm.epkResolution && galForm.mediaUrl) {
    const res = await inspectImageResolution(galForm.mediaUrl)
    if (res) galForm.epkResolution = res
  }
})

// ---------------- GALLERY CRUD ACTIONS ----------------
const { isDirty: isGalDirty, markClean: markGalClean } = useFormDirty(
  () => galForm,
  computed(() => editingGal.value !== null),
)

const openAddGal = () => {
  if (isGalDirty.value) {
    const ok = confirm('⚠️ Du har osparade ändringar i galleriformuläret.\n\nVill du avbryta och ladda upp en ny bild istället?')
    if (!ok) return
  }
  capture()
  galForm.id = ''
  galForm.category = 'photo'
  galForm.subcategoryId =
    selectedSubcategoryFilter.value !== 'all' && selectedSubcategoryFilter.value !== 'uncategorized'
      ? selectedSubcategoryFilter.value
      : ''
  galForm.mediaUrl = ''
  galForm.frameStyle = 'polaroid'
  galForm.rotation = 0
  galForm.captionSv = ''
  galForm.captionEn = ''
  galForm.altTextSv = ''
  galForm.altTextEn = ''
  galForm.takenAt = ''
  galForm.isEpk = activeFilter.value === 'epk'
  galForm.epkTitleSv = ''
  galForm.epkTitleEn = ''
  galForm.epkResolution = ''
  galForm.showOnBandPage = activeFilter.value === 'band'
  galForm.postToSocials = false
  selectedGalTags.value = availableGalTags.value.map((t) => t.tag)
  markGalClean()
  editingGal.value = 'new'
  nextTick(() => {
    if (import.meta.client) {
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  })
}

const { version, conflict, pending, latest, handleConflict, capture, review, refreshConflict } = useMediaEditVersion<GalleryItem>(
  galForm, '/api/gallery', 'mediaUrl', item => openEditGal(item),
)

const openEditGal = (g: GalleryItem) => {
  if (isGalDirty.value && editingGal.value !== g.id) {
    const ok = confirm('⚠️ Du har osparade ändringar i galleriformuläret.\n\nVill du avbryta och redigera denna bild istället?')
    if (!ok) return
  }
  galForm.id = g.id
  galForm.category = g.category || 'photo'
  galForm.subcategoryId = g.subcategoryId || ''
  galForm.mediaUrl = g.mediaUrl || ''
  galForm.frameStyle = g.frameStyle || 'polaroid'
  galForm.rotation = g.rotation || 0
  galForm.captionSv = g.captionSv || ''
  galForm.captionEn = g.captionEn || ''
  galForm.altTextSv = g.altTextSv || ''
  galForm.altTextEn = g.altTextEn || ''
  galForm.takenAt = formatCalendarIsoDate(g.takenAt)
  galForm.isEpk = Boolean(g.isEpk)
  galForm.epkTitleSv = g.epkTitleSv || ''
  galForm.epkTitleEn = g.epkTitleEn || ''
  galForm.epkResolution = g.epkResolution || ''
  galForm.showOnBandPage = Boolean(g.showOnBandPage)
  galForm.postToSocials = false
  selectedGalTags.value = availableGalTags.value.map((t) => t.tag)
  markGalClean()
  editingGal.value = g.id
  nextTick(() => {
    if (import.meta.client) {
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  })
  capture(g)
}

const saveGalleryItem = async () => {
  if (conflict.value) return
  const expectedUpdatedAt = version.value
  if (!galForm.mediaUrl) {
    showToast('⚠️ Ange sökväg/URL till bilden!')
    return
  }
  try {
    const res = await $fetch<{ success: boolean; social?: SocialBroadcastOutcome }>('/api/admin/gallery', {
      method: 'POST',
      body: {
        ...galForm,
        subcategoryId: galForm.category === 'fan_central' ? null : (galForm.subcategoryId || null),
        takenAt: galForm.takenAt || null,
        expectedUpdatedAt,
        hashtags: selectedGalTags.value,
      },
    })
    editingGal.value = null
    await Promise.all([refreshGallery(), refreshGalleryCategories()])
    const { fetchBandPhotos } = useBandPhotos()
    await fetchBandPhotos(true)
    if (res?.social) {
      if (res.social.success) {
        showToast(`✓ Bilden sparades! 📱 ${res.social.message}`)
      } else {
        showToast(`⚠️ Bilden sparades lokalt, men social publicering misslyckades: ${res.social.message}`)
      }
    } else {
      showToast('✓ Bilden har sparats!')
    }
  } catch (err: unknown) {
    if (await handleConflict(err, expectedUpdatedAt)) return
    showToast(getErrorMessage(err, 'Kunde inte spara bilden.'))
  }
}

// ---------------- SOCIAL SHARE MODAL ----------------
const shareModalOpen = ref(false)
const selectedShareItem = ref<GalleryItem | null>(null)

const openShareGal = (item: GalleryItem) => {
  selectedShareItem.value = item
  shareModalOpen.value = true
}

const onSocialPublished = (social: SocialBroadcastOutcome) => {
  showToast(`✓ ${social.message || 'Bilden har publicerats på Facebook!'}`)
}

const FRAME_STYLES = ['polaroid', 'black', 'taped', 'grunge', 'wood', 'pinned', 'random'] as const
type GalleryFrameStyle = (typeof FRAME_STYLES)[number]

const isGalleryFrameStyle = (val: string): val is GalleryFrameStyle =>
  (FRAME_STYLES as readonly string[]).includes(val)

const quickChangeFrameStyle = async (item: GalleryItem, newStyle: string) => {
  if (!isGalleryFrameStyle(newStyle)) return
  try {
    await $fetch('/api/admin/gallery', {
      method: 'POST',
      body: {
        ...item,
        expectedUpdatedAt: item.updatedAt,
        frameStyle: newStyle,
      },
    })
    item.frameStyle = newStyle
    await refreshGallery()
    const labelMap: Record<string, string> = {
      random: '🎲 Slumpad',
      pinned: '📌 Nålat',
      polaroid: '📷 Polaroid',
      taped: '🏷️ Tejpat',
      grunge: '🎞️ Grunge',
      wood: '🖼️ Träram',
    }
    showToast(`✓ Fastsättning ändrad till ${labelMap[newStyle] || newStyle}!`)
  } catch (err: unknown) {
    if ((err as { statusCode?: number })?.statusCode === 409) await refreshGallery()
    showToast('⚠️ Kunde inte uppdatera fastsättning: ' + getErrorMessage(err, ''))
  }
}

const deleteGalleryItem = async (id: string) => {
  if (!confirm('Vill du ta bort bilden?')) return
  await $fetch('/api/admin/gallery', {
    method: 'DELETE',
    body: { id },
  })
  await refreshGallery()
  showToast('✓ Bilden raderades.')
}
</script>

<template>
  <div class="mx-auto max-w-7xl px-3 sm:px-6 pt-3 pb-10 lg:px-10 space-y-6 font-sans">

    <!-- CMS Tab Navigation -->
    <AdminNavBar :dirty="isGalDirty" @discard="editingGal = null" />

    <!-- GALLERY & FAN CENTRAL MANAGER -->
    <div class="space-y-6">
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 class="font-heading text-xl sm:text-2xl text-primary font-bold">Galleri, Presskit & Arrangörsresurser <AdminHelpTooltip topic="gallery-epk" class="ml-1 -translate-y-0.5" /></h2>
          <p class="text-xs text-base-content/70">Hantera foton, ramstilar, pressbilder och arrangörsdokument (PDF/affischer) för EPK.</p>
        </div>
        <button
          v-if="activeFilter === 'documents'"
          type="button"
          class="btn btn-warning btn-sm rounded-full font-bold px-5 cursor-pointer self-start sm:self-auto text-warning-content shadow"
          @click="openAddDoc"
        >
          + Nytt dokument / PDF
        </button>
        <div v-else class="flex items-center gap-2.5 flex-wrap">
          <button
            type="button"
            class="btn btn-secondary btn-sm rounded-full font-bold px-4 cursor-pointer shadow-sm hover:shadow-secondary/20 flex items-center gap-1.5"
            @click="openBatchModal"
          >
            <span>📁</span>
            <span>Batch-uppladdning</span>
          </button>
          <button
            type="button"
            class="btn btn-primary btn-sm rounded-full font-bold px-5 cursor-pointer shadow-md shadow-primary/20"
            @click="openAddGal"
          >
            + Ny bild
          </button>
        </div>
      </div>

      <!-- Filter Tabs: Alla vs Presskit / Foton vs Arrangörsdokument -->
      <div class="flex items-center gap-2 border-b border-primary/20 pb-3 overflow-x-auto">
        <button
          type="button"
          class="btn btn-sm rounded-xl cursor-pointer whitespace-nowrap"
          :class="activeFilter === 'all' ? 'btn-primary font-bold shadow-md' : 'btn-ghost text-base-content/70'"
          @click="activeFilter = 'all'"
        >
          🖼️ Alla bilder ({{ (galleryItems || []).length }})
        </button>
        <button
          type="button"
          class="btn btn-sm rounded-xl cursor-pointer whitespace-nowrap"
          :class="activeFilter === 'epk' ? 'btn-warning font-bold text-warning-content shadow-md' : 'btn-ghost text-base-content/70'"
          @click="activeFilter = 'epk'"
        >
          ⭐ Presskit / Foton ({{ epkCount }})
        </button>
        <button
          type="button"
          class="btn btn-sm rounded-xl cursor-pointer whitespace-nowrap"
          :class="activeFilter === 'band' ? 'btn-accent font-bold text-accent-content shadow-md' : 'btn-ghost text-base-content/70'"
          @click="activeFilter = 'band'"
        >
          🎸 Bandsidan ({{ bandPageCount }})
        </button>
        <button
          type="button"
          class="btn btn-sm rounded-xl cursor-pointer whitespace-nowrap"
          :class="activeFilter === 'documents' ? 'btn-secondary font-bold text-secondary-content shadow-md' : 'btn-ghost text-base-content/70'"
          @click="activeFilter = 'documents'"
        >
          📄 Arrangörsdokument / PDF ({{ (epkDocs || []).length }})
        </button>
      </div>

      <!-- ============================================================= -->
      <!-- PHOTO GALLERY & FAN CENTRAL VIEW -->
      <!-- ============================================================= -->
      <div v-if="activeFilter !== 'documents'" class="space-y-6">
        <!-- Collapsible Subcategory Manager -->
        <AdminCategoryManagerPanel
          title="Underkategorier för galleriet"
          description="Skapa, döp om, ordna eller ta bort kategorier (t.ex. Live, Backstage, Studio). Borttagning raderar aldrig foton."
          api-base="/api/admin/gallery/categories"
          item-noun-plural="bilder"
          :categories="galleryCategories || []"
          :suggested-presets="GALLERY_SUGGESTED_PRESETS"
          @changed="onCategoriesChanged"
        />

        <!-- Admin Subcategory Filter Row -->
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex flex-wrap items-center gap-2">
            <label for="admin-gallery-subcat-filter" class="text-xs font-bold text-secondary">
              Filtrera underkategori:
            </label>
            <select
              id="admin-gallery-subcat-filter"
              v-model="selectedSubcategoryFilter"
              class="select select-bordered select-xs bg-base-200 font-sans text-xs min-w-44"
            >
              <option value="all">Alla underkategorier</option>
              <option value="uncategorized">Okategoriserade</option>
              <option v-for="cat in galleryCategories" :key="cat.id" :value="cat.id">
                {{ cat.nameSv }} ({{ cat.itemCount ?? 0 }})
              </option>
            </select>
            <button
              v-if="selectedSubcategoryFilter !== 'all'"
              type="button"
              class="btn btn-ghost btn-xs text-primary font-mono cursor-pointer"
              @click="selectedSubcategoryFilter = 'all'"
            >
              ✕ Rensa
            </button>
          </div>
          <span class="text-xs font-mono text-base-content/60">
            Visar {{ filteredGalleryItems.length }} av {{ (galleryItems || []).length }} bilder
          </span>
        </div>

        <!-- Add/Edit Gallery Modal Form -->
        <div v-if="editingGal" class="stage-card p-6 sm:p-8 rounded-2xl border border-primary/40 space-y-5 shadow-2xl">
        <div class="flex items-center justify-between border-b border-primary/20 pb-3">
          <h3 class="font-heading text-xl text-primary font-bold">
            {{ editingGal === 'new' ? 'Lägg till ny bild' : 'Redigera bild' }}
          </h3>
          <span v-if="isGalDirty" class="badge badge-warning badge-sm font-bold animate-pulse">
            ⚠️ Osparade ändringar
          </span>
        </div>

        <div class="grid sm:grid-cols-2 gap-4 text-sm">
          <!-- Image File Uploader & URL Input -->
          <div class="sm:col-span-2 flex flex-col sm:flex-row items-center gap-6 p-4 bg-base-200/60 rounded-xl border border-primary/20">
            <div
              v-if="galForm.mediaUrl"
              class="w-32 shrink-0"
            >
              <FramedPhoto
                :media-url="galForm.mediaUrl"
                :caption-sv="galForm.captionSv"
                :caption-en="galForm.captionEn"
                :frame-style="galForm.frameStyle || 'random'"
                :rotation="galForm.rotation || 0"
                pin-color="gold"
              />
            </div>
            <div class="grow space-y-2 w-full">
              <label class="block text-xs font-bold text-secondary">Bildfil / Media URL *</label>
              <div class="flex flex-wrap items-center gap-2">
                <input v-model="galForm.mediaUrl" type="text" placeholder="/media/band/bild.jpg" class="input input-bordered grow bg-base-200 input-sm font-mono text-xs min-w-0" >
                <button
                  type="button"
                  class="btn btn-outline btn-primary btn-sm rounded-lg cursor-pointer whitespace-nowrap"
                  :disabled="isUploading"
                  @click="showLibraryPicker = true"
                >
                  🗂️ Välj från mediebiblioteket
                </button>
                <label class="btn btn-outline btn-primary btn-sm rounded-lg cursor-pointer whitespace-nowrap" :class="isUploading ? 'loading' : ''">
                  <span>📁 Ladda upp</span>
                  <input type="file" accept="image/*" class="hidden" @change="uploadFile($event, url => galForm.mediaUrl = url)" >
                </label>
              </div>
              <p class="text-[10px] text-base-content/60">Välj en bildfil från datorn eller klistra in en bildlänk.</p>
            </div>
          </div>

          <div>
            <label class="block text-xs font-bold text-secondary mb-1">Kategori</label>
            <select v-model="galForm.category" class="select select-bordered w-full bg-base-200 select-sm">
              <option value="photo">Vanligt galleri (live & rep)</option>
              <option value="fan_central">Fan Central (publik & bordsfläktar)</option>
            </select>
          </div>
          <div v-if="galForm.category !== 'fan_central'">
            <label class="block text-xs font-bold text-secondary mb-1">Underkategori (valfri)</label>
            <select v-model="galForm.subcategoryId" class="select select-bordered w-full bg-base-200 select-sm">
              <option value="">Ingen underkategori</option>
              <option v-for="cat in galleryCategories" :key="cat.id" :value="cat.id">
                {{ cat.nameSv }} ({{ cat.nameEn }})
              </option>
            </select>
          </div>
          <div>
            <label class="block text-xs font-bold text-secondary mb-1">Fotodatum (valfritt — för tidslinjen)</label>
            <div class="flex items-center gap-1.5">
              <input v-model="galForm.takenAt" type="date" class="input input-bordered w-full bg-base-200 input-sm font-mono text-xs" >
              <button
                v-if="galForm.takenAt"
                type="button"
                class="btn btn-ghost btn-xs text-base-content/70 cursor-pointer shrink-0"
                title="Rensa fotodatum"
                @click="galForm.takenAt = ''"
              >
                ✕
              </button>
            </div>
          </div>
          <div>
            <label class="block text-xs font-bold text-secondary mb-1">Ramstil (visual frame)</label>
            <select v-model="galForm.frameStyle" class="select select-bordered w-full bg-base-200 select-sm">
              <option value="random">🎲 Slumpad ramstil (Auto-variation)</option>
              <option value="pinned">📌 Nålat (3D Kartnål / Pushpin)</option>
              <option value="polaroid">📷 Vintage Polaroid (med tejp)</option>
              <option value="black">🖤 Stilren svart ram</option>
              <option value="taped">🏷️ Scenprint (mörk med tejpade hörn)</option>
              <option value="grunge">🎞️ Sliten mörkrumskant (grunge)</option>
              <option value="wood">🖼️ Klassisk trä- & mässingsram</option>
            </select>
          </div>
          <div>
            <label class="block text-xs font-bold text-secondary mb-1">Lutning / rotation (-3° till 3°)</label>
            <input v-model.number="galForm.rotation" type="number" min="-5" max="5" class="input input-bordered w-full bg-base-200 input-sm font-mono" >
          </div>
          <div>
            <label class="block text-xs font-bold text-secondary mb-1">Bildtext (svenska)</label>
            <input v-model="galForm.captionSv" type="text" placeholder="Hela gänget samlat inför sommarsäsongen..." class="input input-bordered w-full bg-base-200 input-sm" >
          </div>
          <div>
            <div class="flex items-center justify-between mb-1">
              <label class="block text-xs font-bold text-secondary">Bildtext (engelska / English)</label>
              <button
                type="button"
                class="btn btn-ghost btn-xs text-primary hover:bg-primary/20 p-1 h-auto text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                :disabled="isFieldTranslating('captionEn') || !galForm.captionSv"
                title="Översätt från svenska bildtexten med AI"
                @click="translateField(galForm.captionSv, (res) => galForm.captionEn = res, 'captionEn')"
              >
                <span v-if="isFieldTranslating('captionEn')" class="loading loading-spinner loading-xs" />
                <span v-else>✨</span>
                <span>Översätt från svenska</span>
              </button>
            </div>
            <input v-model="galForm.captionEn" type="text" placeholder="The whole band gathered before the summer season..." class="input input-bordered w-full bg-base-200 input-sm" >
          </div>
          <div>
            <label class="block text-xs font-bold text-secondary mb-1">Alt-text (svenska / tillgänglighet)</label>
            <input v-model="galForm.altTextSv" type="text" placeholder="Det 7:e Gunget live på scen" class="input input-bordered w-full bg-base-200 input-sm" >
          </div>
          <div>
            <div class="flex items-center justify-between mb-1">
              <label class="block text-xs font-bold text-secondary">Alt-text (engelska / accessibility)</label>
              <button
                type="button"
                class="btn btn-ghost btn-xs text-primary hover:bg-primary/20 p-1 h-auto text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                :disabled="isFieldTranslating('altTextEn') || !galForm.altTextSv"
                title="Översätt från svenska alt-texten med AI"
                @click="translateField(galForm.altTextSv, (res) => galForm.altTextEn = res, 'altTextEn')"
              >
                <span v-if="isFieldTranslating('altTextEn')" class="loading loading-spinner loading-xs" />
                <span v-else>✨</span>
                <span>Översätt från svenska</span>
              </button>
            </div>
            <input v-model="galForm.altTextEn" type="text" placeholder="Det 7:e Gunget performing live on stage" class="input input-bordered w-full bg-base-200 input-sm" >
          </div>

          <!-- EPK / Presskit Toggle & Metadata -->
          <div class="sm:col-span-2 p-4 bg-warning/10 rounded-xl border border-warning/30 space-y-3">
            <div class="flex items-center justify-between">
              <div>
                <span class="font-bold text-xs text-warning flex items-center gap-1.5">
                  <span>⭐</span> Visa i officiellt Presskit (EPK) & arrangörsmaterial
                </span>
                <p class="text-[11px] text-base-content/70">
                  När detta är aktiverat görs bilden nedladdningsbar i full upplösning för arrangörer och press på <code>/epk</code>.
                </p>
              </div>
              <input v-model="galForm.isEpk" type="checkbox" class="toggle toggle-warning toggle-sm" >
            </div>
            <div v-if="galForm.isEpk" class="grid sm:grid-cols-3 gap-3 pt-2 border-t border-warning/20">
              <div>
                <label class="block text-[11px] font-bold text-warning mb-1">EPK-titel (svenska)</label>
                <input v-model="galForm.epkTitleSv" type="text" placeholder="T.ex. Bandfoto (Liggande)" class="input input-bordered w-full bg-base-200 input-sm" >
              </div>
              <div>
                <div class="flex items-center justify-between mb-1">
                  <label class="block text-[11px] font-bold text-warning">EPK-titel (engelska)</label>
                  <button
                    type="button"
                    class="btn btn-ghost btn-xs text-warning hover:bg-warning/20 p-0.5 h-auto text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                    :disabled="isFieldTranslating('epkTitleEn') || !galForm.epkTitleSv"
                    title="Översätt EPK-titel från svenska"
                    @click="translateField(galForm.epkTitleSv, (res) => galForm.epkTitleEn = res, 'epkTitleEn')"
                  >
                    <span v-if="isFieldTranslating('epkTitleEn')" class="loading loading-spinner loading-xs" />
                    <span v-else>✨</span>
                    <span>Översätt</span>
                  </button>
                </div>
                <input v-model="galForm.epkTitleEn" type="text" placeholder="E.g. Band Portrait (Landscape)" class="input input-bordered w-full bg-base-200 input-sm" >
              </div>
              <div>
                <div class="flex items-center justify-between mb-1">
                  <label class="block text-[11px] font-bold text-warning">Upplösning / Format</label>
                  <button
                    v-if="galForm.mediaUrl"
                    type="button"
                    class="btn btn-xs btn-ghost text-warning hover:bg-warning/20 p-0 h-auto font-mono text-[10px] underline flex items-center gap-1 cursor-pointer"
                    :class="isAnalyzingResolution ? 'loading' : ''"
                    title="Analysera bildens faktiska dimensioner och filstorlek"
                    @click="autoDetectResolution"
                  >
                    <span>⚡ Hämta från bild</span>
                  </button>
                </div>
                <div class="relative">
                  <input
                    v-model="galForm.epkResolution"
                    type="text"
                    placeholder="T.ex. 6000 × 4000 px • 4.3 MB • 300 DPI"
                    class="input input-bordered w-full bg-base-200 input-sm font-mono text-xs pr-8"
                  >
                  <button
                    v-if="galForm.mediaUrl"
                    type="button"
                    class="absolute right-2 top-1/2 -translate-y-1/2 text-warning/70 hover:text-warning text-xs cursor-pointer"
                    title="Klicka för att analysera bilden automatiskt"
                    @click="autoDetectResolution"
                  >
                    🔍
                  </button>
                </div>
              </div>
            </div>
          </div>

          <!-- Bandsidan Slumpgenerator Toggle -->
          <div class="sm:col-span-2 p-4 bg-accent/10 rounded-xl border border-accent/30 space-y-2">
            <div class="flex items-center justify-between">
              <div>
                <span class="font-bold text-xs text-accent flex items-center gap-1.5">
                  <span>🎸</span> Visa på Bandsidan (/about)
                </span>
                <p class="text-[11px] text-base-content/70">
                  Markerade bilder ingår i bandets bildpool och slumpas automatiskt som huvudbild när besökare besöker om-oss-sidan.
                </p>
              </div>
              <input v-model="galForm.showOnBandPage" type="checkbox" class="toggle toggle-accent toggle-sm" >
            </div>
          </div>

          <!-- Kopplade spelningar (redigeringsläge) -->
          <div v-if="editingGalleryItemRecord && galForm.category === 'photo'" class="sm:col-span-2">
            <AdminMediaGigLinker
              :key="editingGalleryItemRecord.id"
              entity-type="gallery"
              :entity-id="editingGalleryItemRecord.id"
              :entity-updated-at="editingGalleryItemRecord.updatedAt"
              :initial-linked-gigs="editingGalleryItemRecord.linkedGigs || []"
              :all-gigs="allGigsList"
              @updated="onGalleryItemGigLinksUpdated"
            />
          </div>

          <!-- Social Sharing & Hashtags Toggle -->
          <div class="sm:col-span-2 p-4 bg-base-200/80 rounded-xl border border-primary/20 space-y-3">
            <div class="flex items-center justify-between">
              <div>
                <span class="font-bold text-xs text-primary flex items-center gap-1">
                  <span>📱</span> Publicera automatiskt på Facebook & Instagram
                </span>
                <p class="text-[11px] text-base-content/60">
                  Skapar ett färdigt foto-inlägg med bild och text när du sparar bilden.
                </p>
              </div>
              <input v-model="galForm.postToSocials" type="checkbox" class="toggle toggle-primary toggle-sm" >
            </div>

            <!-- Hashtag Selector for this Photo Post -->
            <div v-if="galForm.postToSocials" class="pt-2 border-t border-primary/10 space-y-2">
              <label class="block text-[11px] font-bold text-secondary">
                Välj hashtags för detta inlägg:
              </label>
              <div class="flex flex-wrap gap-1.5">
                <button
                  v-for="t in availableGalTags"
                  :key="t.id"
                  type="button"
                  class="btn btn-xs rounded-full cursor-pointer font-mono"
                  :class="selectedGalTags.includes(t.tag) ? 'btn-primary font-bold' : 'btn-ghost border border-base-content/20 text-base-content/70'"
                  @click="toggleGalTag(t.tag)"
                >
                  {{ t.tag }}
                </button>
              </div>

              <!-- Live Preview of Social Post -->
              <div class="mt-3 p-3 bg-base-300/80 rounded-lg text-xs space-y-1">
                <span class="text-[10px] font-mono uppercase text-secondary font-bold block">
                  Förhandsgranskning av inlägg:
                </span>
                <p class="text-base-content/90 font-mono text-[11px] whitespace-pre-wrap leading-relaxed">
                  {{ galSocialPreview }}
                </p>
              </div>
            </div>
          </div>
        </div>

        <AdminMediaEditConflict
          v-if="conflict" :image="latest?.mediaUrl" :ready="!!latest" :pending="pending"
          @refresh="refreshConflict" @review="review"
        />
        <div class="flex items-center gap-3 pt-3">
          <button type="button" class="btn btn-primary btn-sm rounded-full font-bold px-6 cursor-pointer" :disabled="conflict" @click="saveGalleryItem">
            Spara bild
          </button>
          <button type="button" class="btn btn-ghost btn-sm rounded-full cursor-pointer" @click="editingGal = null">
            Avbryt
          </button>
        </div>
      </div>

      <!-- Safe Bulk Gig Association Bar (for photos from the same concert) -->
      <div
        v-if="allGigsList.length > 0 && filteredGalleryItems.some((i) => i.category === 'photo')"
        class="p-3.5 rounded-2xl bg-base-200/80 border border-primary/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        data-testid="admin-gallery-bulk-gig-bar"
      >
        <div class="text-xs text-base-content/80">
          <span class="font-bold text-primary">🎸 Masskoppla konsertbilder:</span>
          <span v-if="bulkSelectedPhotoIds.size === 0" class="text-base-content/65 ml-1">
            Kryssa i bilder nedan för att koppla flera samtidigt till en spelning utan att duplicera filer.
          </span>
          <span v-else class="font-mono font-bold text-secondary ml-1">
            {{ bulkSelectedPhotoIds.size }} valda
          </span>
        </div>
        <div v-if="bulkSelectedPhotoIds.size > 0" class="flex flex-wrap items-center gap-2">
          <select
            v-model="bulkTargetGigId"
            class="select select-bordered select-xs bg-base-100 max-w-64"
            aria-label="Välj spelning för masskoppling"
          >
            <option value="">Välj spelning...</option>
            <option
              v-for="g in [...allGigsList].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())"
              :key="g.id"
              :value="g.id"
            >
              {{ formatCalendarIsoDate(g.date) }} — {{ g.venue }} ({{ g.city }})
            </option>
          </select>
          <button
            type="button"
            class="btn btn-xs btn-primary rounded-full font-bold cursor-pointer"
            :disabled="!bulkTargetGigId || isBulkLinking"
            @click="runBulkAssociateToGig"
          >
            <span v-if="isBulkLinking" class="loading loading-spinner loading-xs" />
            <span>Koppla till spelning</span>
          </button>
          <button type="button" class="btn btn-xs btn-ghost rounded-full cursor-pointer" @click="clearBulkSelection">
            Rensa urval
          </button>
        </div>
      </div>

      <!-- Gallery Grid Preview in Admin -->
      <div v-if="filteredGalleryItems.length === 0" class="text-center py-12 border border-dashed border-base-content/20 rounded-2xl text-base-content/60">
        <p class="text-sm">Inga bilder hittades för valt filter.</p>
      </div>
      <div v-else class="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
        <div
          v-for="item in filteredGalleryItems"
          :key="item.id"
          class="stage-card p-4 rounded-2xl border flex flex-col justify-between relative"
          :class="[
            item.isEpk ? 'border-warning/50 bg-warning/5' : 'border-primary/20',
            bulkSelectedPhotoIds.has(item.id) ? 'ring-2 ring-primary' : '',
          ]"
        >
          <div>
            <div v-if="item.category === 'photo'" class="flex items-center justify-between mb-1">
              <label class="inline-flex items-center gap-1.5 text-[11px] font-mono text-base-content/70 cursor-pointer">
                <input
                  type="checkbox"
                  class="checkbox checkbox-xs checkbox-primary"
                  :checked="bulkSelectedPhotoIds.has(item.id)"
                  @change="toggleBulkSelectPhoto(item.id)"
                >
                <span>Välj för spelning</span>
              </label>
              <span
                v-if="item.linkedGigs && item.linkedGigs.length > 0"
                class="badge badge-xs badge-secondary/20 text-secondary font-mono text-[9px]"
                :title="item.linkedGigs.map((g) => `${g.venue} (${formatCalendarIsoDate(g.date)})`).join(', ')"
              >
                🎸 {{ item.linkedGigs.length }} {{ item.linkedGigs.length === 1 ? 'spelning' : 'spelningar' }}
              </span>
            </div>
            <div class="pt-2 pb-1">
              <FramedPhoto
                :media-url="item.mediaUrl"
                :caption-sv="item.captionSv"
                :caption-en="item.captionEn"
                :frame-style="item.frameStyle || 'random'"
                :rotation="item.rotation || 0"
                pin-color="random"
                class="mb-3"
              />
            </div>
            <div class="flex items-center justify-between gap-2 mb-2">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="badge badge-xs font-mono font-bold uppercase text-[9px]">
                  {{ item.category }}
                </span>
                <span
                  v-if="item.subcategoryId && categoryNameById.get(item.subcategoryId)"
                  class="badge badge-primary badge-outline badge-xs font-mono font-bold text-[9px]"
                >
                  🏷️ {{ categoryNameById.get(item.subcategoryId) }}
                </span>
                <span v-if="item.isEpk" class="badge badge-warning badge-xs font-mono font-bold text-[9px]">
                  ⭐ EPK
                </span>
                <span v-if="item.showOnBandPage" class="badge badge-accent badge-xs font-mono font-bold text-[9px]">
                  🎸 Bandsidan
                </span>
              </div>
              <span class="text-[10px] font-mono text-secondary">
                Ram: {{ item.frameStyle || 'random' }}
              </span>
            </div>
            <p class="text-xs text-base-content/80 italic line-clamp-2">
              {{ item.isEpk && item.epkTitleSv ? `[EPK: ${item.epkTitleSv}] ` : '' }}{{ item.captionSv || 'Ingen bildtext' }}
            </p>
            <p v-if="item.isEpk && item.epkResolution" class="text-[10px] font-mono text-warning/80 mt-1">
              📐 {{ item.epkResolution }}
            </p>
          </div>

          <div class="pt-3 border-t border-base-content/10 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 mt-4">
            <!-- Quick Frame Style Selector Dropdown (Left side) -->
            <div class="flex items-center gap-1.5 w-full sm:w-auto sm:max-w-35">
              <select
                :value="item.frameStyle || 'random'"
                class="select border select-xs w-full bg-base-200 text-[11px] font-sans border-primary/40 focus:border-primary rounded-lg cursor-pointer font-bold"
                title="Ändra fastsättning / ramstil direkt"
                @change="quickChangeFrameStyle(item, ($event.target as HTMLSelectElement).value)"
              >
                <option value="random">🎲 Slumpad</option>
                <option value="pinned">📌 Nålat</option>
                <option value="polaroid">📷 Polaroid</option>
                <option value="black">🖤 Svart</option>
                <option value="taped">🏷️ Tejpat</option>
                <option value="grunge">🎞️ Grunge</option>
                <option value="wood">🖼️ Träram</option>
              </select>
            </div>

            <!-- Action buttons (Right side) -->
            <div class="flex flex-wrap items-center gap-1.5 justify-end">
              <button
                type="button"
                class="btn btn-xs rounded cursor-pointer inline-flex items-center gap-1 font-sans whitespace-nowrap"
                :class="item.showOnBandPage ? 'btn-accent font-bold text-accent-content' : 'btn-ghost border border-base-content/20 text-base-content/70'"
                :title="item.showOnBandPage ? 'Ta bort från bandsidan' : 'Visa på bandsidan'"
                @click="toggleBandPage(item)"
              >
                <span>🎸</span>
                <span>{{ item.showOnBandPage ? 'Bandsidan' : '+ Bandsidan' }}</span>
              </button>
              <button
                type="button"
                class="btn btn-xs rounded cursor-pointer inline-flex items-center gap-1 font-sans whitespace-nowrap"
                :class="item.isEpk ? 'btn-warning font-bold' : 'btn-ghost border border-base-content/20 text-base-content/70'"
                :title="item.isEpk ? 'Ta bort från presskit' : 'Lägg till i presskit'"
                @click="toggleEpk(item)"
              >
                <span>{{ item.isEpk ? '⭐ EPK' : '☆ EPK' }}</span>
              </button>
              <button
                type="button"
                class="btn btn-xs btn-outline btn-secondary rounded cursor-pointer inline-flex items-center justify-center gap-1 font-sans whitespace-nowrap"
                title="Dela bilden till Facebook & Sociala medier"
                @click="openShareGal(item)"
              >
                <svg xmlns="http://www.w3.org/2000/svg" class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" fill="none" stroke-linecap="round" stroke-linejoin="round">
                  <path stroke="none" d="M0 0h24v24H0z" fill="none"/>
                  <circle cx="6" cy="12" r="3" />
                  <circle cx="18" cy="6" r="3" />
                  <circle cx="18" cy="18" r="3" />
                  <line x1="8.7" y1="10.7" x2="15.3" y2="7.3" />
                  <line x1="8.7" y1="13.3" x2="15.3" y2="16.7" />
                </svg>
                <span>Dela</span>
              </button>
              <button
                type="button"
                class="btn btn-xs btn-outline btn-primary rounded cursor-pointer inline-flex items-center justify-center font-sans whitespace-nowrap"
                @click="openEditGal(item)"
              >
                Redigera
              </button>
              <button
                type="button"
                class="btn btn-xs btn-outline btn-error rounded cursor-pointer inline-flex items-center justify-center font-sans whitespace-nowrap"
                @click="deleteGalleryItem(item.id)"
              >
                Ta bort
              </button>
            </div>
          </div>
      </div>
      </div>
    </div>

      <!-- ============================================================= -->
      <!-- ORGANIZER DOCUMENTS (PDF & EPK ASSETS) VIEW -->
      <!-- ============================================================= -->
      <AdminEpkDocumentsManager
        v-else-if="activeFilter === 'documents'"
        ref="epkDocsManagerRef"
        :documents="epkDocs || []"
        @refresh="refreshDocs"
        @toast="showToast"
      />
    </div>

    <!-- MODULAR BATCH UPLOAD MODAL -->
    <AdminBatchUploadModal
      v-model="isBatchModalOpen"
      @uploaded="onBatchUploaded"
    />

    <AdminMediaLibraryPickerModal
      v-model="showLibraryPicker"
      :current-url="galForm.mediaUrl"
      @select="onLibraryPhotoSelected"
    />

    <!-- SOCIAL SHARE MODAL -->
    <AdminSocialShareModal
      v-model="shareModalOpen"
      type="gallery"
      :item="selectedShareItem"
      @published="onSocialPublished"
    />
  </div>
</template>
