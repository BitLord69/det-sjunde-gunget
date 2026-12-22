<script setup lang="ts">
import type { GigsApiResponse, VideoItem, YouTubeOEmbedData } from '~/types'
import type { AdminCategoryItem } from '~/components/admin/CategoryManagerPanel.vue'
import { formatYouTubeCount, hasAnyYouTubeStats } from '~/utils/youtubeStats'

definePageMeta({
  layout: 'admin',
  middleware: 'admin-auth',
})

useSeoMeta({
  title: 'Videohantering & YouTube | Det 7:e Gunget Admin',
})

const route = useRoute()
const router = useRouter()
const { showToast } = useAdminToast()
const { translateField, isFieldTranslating } = useTranslation()

// Fetch videos, categories, and settings
const { data: videosList, refresh: refreshVideos, pending: isLoadingVideos } = await useFetch<VideoItem[]>('/api/admin/videos', {
  default: () => [],
})
const { data: videoCategories, refresh: refreshVideoCategories } = await useFetch<AdminCategoryItem[]>('/api/admin/videos/categories', {
  default: () => [],
  headers: { 'Cache-Control': 'no-cache' },
})
const { data: gigsListData } = await useFetch<GigsApiResponse>('/api/gigs', {
  headers: { 'Cache-Control': 'no-cache' },
})
const allGigsList = computed(() => gigsListData.value?.all || [])

const onVideoGigLinksUpdated = async (payload: {
  entityId: string
  gigIds: string[]
  previousUpdatedAt: string | null
  updatedAt: string
}) => {
  await refreshVideos()
  if (editingVideo.value?.id !== payload.entityId) return
  const fresh = (videosList.value || []).find((v) => v.id === payload.entityId)
  if (fresh) {
    editingVideo.value = fresh
  }
  if (payload.previousUpdatedAt !== null && payload.previousUpdatedAt === version.value) {
    if (fresh) capture(fresh)
    else version.value = payload.updatedAt
  }
}
const VIDEO_SUGGESTED_PRESETS = [
  { slug: 'live', nameSv: 'Live', nameEn: 'Live' },
  { slug: 'musikvideor', nameSv: 'Musikvideor', nameEn: 'Music videos' },
  { slug: 'backstage', nameSv: 'Backstage', nameEn: 'Backstage' },
  { slug: 'repetitioner', nameSv: 'Repetitioner', nameEn: 'Rehearsals' },
  { slug: 'intervjuer', nameSv: 'Intervjuer', nameEn: 'Interviews' },
  { slug: 'ovrigt', nameSv: 'Övrigt', nameEn: 'Other' },
] as const

const categoryNameById = computed(() => {
  const map = new Map<string, string>()
  for (const cat of videoCategories.value || []) {
    map.set(cat.id, cat.nameSv)
  }
  return map
})

const onVideoCategoriesChanged = async () => {
  await Promise.all([refreshVideoCategories(), refreshVideos()])
  if (
    selectedCategoryFilter.value !== 'all'
    && selectedCategoryFilter.value !== 'uncategorized'
    && !(videoCategories.value || []).some((c) => c.id === selectedCategoryFilter.value)
  ) {
    selectedCategoryFilter.value = 'all'
  }
  if (form.categoryId && !(videoCategories.value || []).some((c) => c.id === form.categoryId)) {
    form.categoryId = ''
  }
}
const { data: adminSettings, refresh: refreshSettings } = await useFetch<{
  youtubeChannelId?: string
  youtubeLastSynced?: number | null
  youtubeAutoImport?: boolean
  youtubeAutoSocial?: boolean
}>('/api/admin/settings')

// Social Share Modal State
const isSocialModalOpen = ref(false)
const selectedVideoForShare = ref<VideoItem | null>(null)

const openSocialShare = (video: VideoItem) => {
  selectedVideoForShare.value = video
  isSocialModalOpen.value = true
}

// Syncing State
const isSyncing = ref(false)
const syncYouTube = async () => {
  isSyncing.value = true
  try {
    const res = await $fetch<{ success: boolean; addedCount: number; totalFound: number; skipped?: boolean }>('/api/admin/youtube/sync', {
      method: 'POST',
    })
    await Promise.all([refreshVideos(), refreshSettings()])
    if (res.addedCount > 0) {
      showToast(`🎬 ${res.addedCount} nya videor har importerats från YouTube!`)
    } else {
      showToast(`✓ YouTube är redan uppdaterad (${res.totalFound || 0} videor hittades på kanalen).`)
    }
  } catch (err: unknown) {
    const msg = getErrorMessage(err, 'Ett fel uppstod vid YouTube-synk')
    showToast(`⚠️ ${msg}`)
  } finally {
    isSyncing.value = false
  }
}

// Modal State: Create / Edit
const isModalOpen = ref(false)
const isSaving = ref(false)
const isFetchingOEmbed = ref(false)
const editingVideo = ref<VideoItem | null>(null)

const form = reactive({
  id: '',
  categoryId: '',
  url: '',
  youtubeId: '',
  title: '',
  description: '',
  descriptionEn: '',
  thumbnailUrl: '',
  publishedAt: '',
  isActive: true,
  sortOrder: 0,
  postToSocials: false,
})

const isFormDirty = computed(() => {
  if (!isModalOpen.value) return false
  if (!editingVideo.value) {
    return Boolean(form.url.trim() || form.title.trim() || form.description.trim() || form.descriptionEn.trim() || form.categoryId)
  }
  const orig = editingVideo.value
  return (
    form.title !== orig.title ||
    form.categoryId !== (orig.categoryId || '') ||
    form.description !== (orig.description || '') ||
    form.descriptionEn !== (orig.descriptionEn || '') ||
    form.url !== orig.url ||
    form.isActive !== orig.isActive ||
    form.sortOrder !== orig.sortOrder
  )
})

const openAddModal = () => {
  editingVideo.value = null
  capture()
  form.id = ''
  form.categoryId =
    selectedCategoryFilter.value !== 'all' && selectedCategoryFilter.value !== 'uncategorized'
      ? selectedCategoryFilter.value
      : ''
  form.url = ''
  form.youtubeId = ''
  form.title = ''
  form.description = ''
  form.descriptionEn = ''
  form.thumbnailUrl = ''
  form.publishedAt = new Date().toISOString()
  form.isActive = true
  form.sortOrder = 0
  form.postToSocials = false
  isModalOpen.value = true
}

const { version, conflict, pending, latest, handleConflict, capture, review, refreshConflict } = useMediaEditVersion<VideoItem>(
  form, '/api/admin/videos', 'thumbnailUrl', item => openEditModal(item),
)

const openEditModal = (video: VideoItem) => {
  editingVideo.value = video
  form.id = video.id
  form.categoryId = video.categoryId || ''
  form.url = video.url
  form.youtubeId = video.youtubeId
  form.title = video.title
  form.description = video.description || ''
  form.descriptionEn = video.descriptionEn || ''
  form.thumbnailUrl = video.thumbnailUrl || ''
  form.publishedAt = video.publishedAt ? new Date(video.publishedAt).toISOString() : new Date().toISOString()
  form.isActive = Boolean(video.isActive)
  form.sortOrder = video.sortOrder || 0
  form.postToSocials = false
  isModalOpen.value = true
  capture(video)
}

const closeModal = () => {
  isModalOpen.value = false
  editingVideo.value = null
  if (route.query.edit) {
    const nextQuery = { ...route.query }
    delete nextQuery.edit
    router.replace({ query: nextQuery })
  }
}

watch(
  [() => route.query.edit, videosList],
  ([editId, list]) => {
    if (typeof editId !== 'string' || !editId || !list?.length) return
    if (isModalOpen.value && editingVideo.value?.id === editId) return
    const target = list.find((v) => v.id === editId)
    if (target) {
      openEditModal(target)
    }
  },
  { immediate: true },
)

const formatAdminStat = (val: number | null | undefined) => formatYouTubeCount(val, 'sv') ?? '–'

const formatAdminSyncedAt = (ts: string | number | Date | null | undefined) => {
  if (!ts) return 'Inte synkad ännu'
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return 'Inte synkad ännu'
  return d.toLocaleString('sv-SE', { dateStyle: 'short', timeStyle: 'short' })
}

// Auto-fetch oEmbed from YouTube when URL is pasted
const handleUrlChange = async () => {
  const url = form.url.trim()
  if (!url || !url.includes('youtu')) return

  isFetchingOEmbed.value = true
  try {
    const res = await $fetch<{ success: boolean; data: YouTubeOEmbedData }>(`/api/admin/youtube/oembed?url=${encodeURIComponent(url)}`)
    if (res.data) {
      if (!form.title) form.title = res.data.title
      form.youtubeId = res.data.videoId
      if (!form.thumbnailUrl) form.thumbnailUrl = res.data.thumbnailUrl
      showToast('✓ Videoinformation hämtad från YouTube!')
    }
  } catch (err: unknown) {
    console.warn('oEmbed lookup error:', err)
  } finally {
    isFetchingOEmbed.value = false
  }
}

// Toggle Video Active Status
const toggleActive = async (video: VideoItem) => {
  try {
    await $fetch('/api/admin/videos', {
      method: 'POST',
      body: {
        id: video.id,
        expectedUpdatedAt: video.updatedAt,
        title: video.title,
        description: video.description,
        descriptionEn: video.descriptionEn,
        url: video.url,
        youtubeId: video.youtubeId,
        thumbnailUrl: video.thumbnailUrl,
        publishedAt: video.publishedAt,
        sortOrder: video.sortOrder,
        isActive: !video.isActive,
      },
    })
    await refreshVideos()
    showToast(video.isActive ? '👁️ Video dold från hemsidan' : '✓ Video aktiverad på hemsidan!')
  } catch (err: unknown) {
    if ((err as { statusCode?: number })?.statusCode === 409) {
      await refreshVideos()
      showToast('Videon har ändrats. Kontrollera den aktuella versionen.')
      return
    }
    showToast('⚠️ Kunde inte ändra status.')
  }
}

// Save Video (Create or Update)
const saveVideo = async () => {
  if (conflict.value) return
  const expectedUpdatedAt = version.value
  if (!form.title.trim() || !form.url.trim()) {
    showToast('⚠️ Vänligen fyll i både titel och YouTube-URL.')
    return
  }

  isSaving.value = true
  try {
    await $fetch('/api/admin/videos', {
      method: 'POST',
      body: {
        ...form,
        categoryId: form.categoryId || null,
        expectedUpdatedAt,
      },
    })
    await Promise.all([refreshVideos(), refreshVideoCategories()])
    closeModal()
    showToast(editingVideo.value ? '✓ Videon har uppdaterats!' : '🎬 Ny YouTube-video sparad!')
  } catch (err: unknown) {
    if (await handleConflict(err, expectedUpdatedAt)) return
    showToast(`⚠️ Kunde inte spara: ${getErrorMessage(err, 'Fel')}`)
  } finally {
    isSaving.value = false
  }
}

// Delete Video
const isDeletingId = ref<string | null>(null)
const deleteVideo = async (video: VideoItem) => {
  if (!confirm(`Är du säker på att du vill ta bort "${video.title}" från hemsidans videolista?`)) {
    return
  }

  isDeletingId.value = video.id
  try {
    await $fetch('/api/admin/videos', {
      method: 'DELETE',
      body: { id: video.id },
    })
    await refreshVideos()
    showToast('🗑️ Videon togs bort.')
  } catch {
    showToast('⚠️ Kunde inte ta bort videon.')
  } finally {
    isDeletingId.value = null
  }
}

// Search and filter
const searchQuery = ref('')
const selectedCategoryFilter = ref<string>('all')
const filteredVideos = computed(() => {
  let list = videosList.value || []
  if (selectedCategoryFilter.value === 'uncategorized') {
    list = list.filter((v) => !v.categoryId)
  } else if (selectedCategoryFilter.value !== 'all') {
    list = list.filter((v) => v.categoryId === selectedCategoryFilter.value)
  }
  const query = searchQuery.value.trim().toLowerCase()
  if (!query) return list
  return list.filter(
    (v) =>
      v.title.toLowerCase().includes(query) ||
      (v.description && v.description.toLowerCase().includes(query)) ||
      (v.descriptionEn && v.descriptionEn.toLowerCase().includes(query)) ||
      v.youtubeId.toLowerCase().includes(query),
  )
})
</script>

<template>
  <div class="mx-auto max-w-7xl px-3 sm:px-6 pt-3 pb-12 lg:px-10 space-y-6 font-sans">
    <!-- Toast Feedback -->

    <!-- Admin Navigation Bar -->
    <AdminNavBar :dirty="isFormDirty" @discard="closeModal" />

    <!-- Header Section -->
    <div class="flex flex-col md:flex-row md:items-center justify-between gap-4">
      <div>
        <div class="flex items-center gap-3">
          <h1 class="font-heading text-2xl sm:text-3xl text-primary font-bold flex items-center gap-2">
            <span>🎬</span> Videor & YouTube
          </h1>
          <span class="badge badge-primary badge-sm font-mono font-bold">
            {{ videosList?.length || 0 }} st
          </span>
        </div>
        <p class="text-xs text-base-content/70 mt-1">
          Hantera bandets videoklipp, liveupptagningar och musikvideor. Synkas automatiskt från YouTube.
        </p>
      </div>

      <div class="flex items-center gap-2.5 flex-wrap">
        <button
          type="button"
          class="btn btn-outline btn-primary btn-sm rounded-xl font-bold flex items-center gap-2 cursor-pointer shadow-sm hover:shadow-primary/20"
          :disabled="isSyncing"
          @click="syncYouTube"
        >
          <span v-if="isSyncing" class="loading loading-spinner loading-xs"/>
          <span v-else>⚡</span>
          <span>{{ isSyncing ? 'Synkar YouTube...' : 'Synka från YouTube' }}</span>
        </button>

        <button
          type="button"
          class="btn btn-primary btn-sm rounded-xl font-bold flex items-center gap-2 cursor-pointer shadow-md shadow-primary/25"
          @click="openAddModal"
        >
          <span>➕</span>
          <span>Lägg till video</span>
        </button>
      </div>
    </div>

    <!-- YouTube Sync Status Banner -->
    <div class="p-4 rounded-2xl bg-base-200/80 border border-primary/20 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs">
      <div class="flex items-center gap-3">
        <span class="text-xl">📺</span>
        <div>
          <span class="font-bold text-base-content">
            YouTube-kanal: <code class="font-mono text-secondary font-bold">{{ adminSettings?.youtubeChannelId || '@det7egunget' }}</code>
          </span>
          <p class="text-[11px] text-base-content/60">
            Auto-import:
            <span :class="adminSettings?.youtubeAutoImport !== false ? 'text-success font-bold' : 'text-base-content/50'">
              {{ adminSettings?.youtubeAutoImport !== false ? 'Aktiv (1 ggr/dygn via Cron)' : 'Inaktiverad' }}
            </span>
            • Senast synkad:
            <span class="font-mono">
              {{
                adminSettings?.youtubeLastSynced
                  ? new Date(adminSettings.youtubeLastSynced).toLocaleString('sv-SE', { dateStyle: 'short', timeStyle: 'short' })
                  : 'Inte synkad ännu'
              }}
            </span>
          </p>
        </div>
      </div>
      <NuxtLink to="/admin/settings" class="btn btn-ghost btn-xs text-primary font-bold hover:bg-primary/10">
        ⚙️ Justera inställningar →
      </NuxtLink>
    </div>

    <!-- Collapsible Video Category Manager -->
    <AdminCategoryManagerPanel
      title="Videokategorier"
      description="Skapa, döp om, ordna eller ta bort kategorier (t.ex. Live, Musikvideor, Intervjuer). Borttagning raderar aldrig videor."
      api-base="/api/admin/videos/categories"
      item-noun-plural="videor"
      :categories="videoCategories || []"
      :suggested-presets="VIDEO_SUGGESTED_PRESETS"
      @changed="onVideoCategoriesChanged"
    />

    <!-- Search & Category Filter Bar -->
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex flex-wrap items-center gap-2.5 grow">
        <div class="relative grow max-w-md min-w-48">
          <input
            v-model="searchQuery"
            type="text"
            placeholder="Sök bland videor (titel, beskrivning, ID)..."
            class="input input-bordered input-sm w-full bg-base-200/90 pl-9 text-xs"
          >
          <span class="absolute left-3 top-2 text-xs opacity-50">🔍</span>
        </div>
        <select
          v-model="selectedCategoryFilter"
          aria-label="Filtrera videor efter kategori"
          class="select select-bordered select-sm bg-base-200/90 text-xs min-w-44"
        >
          <option value="all">Alla kategorier</option>
          <option value="uncategorized">Okategoriserade</option>
          <option v-for="cat in videoCategories" :key="cat.id" :value="cat.id">
            {{ cat.nameSv }} ({{ cat.itemCount ?? 0 }})
          </option>
        </select>
        <button
          v-if="selectedCategoryFilter !== 'all' || searchQuery.trim()"
          type="button"
          class="btn btn-ghost btn-xs text-primary font-mono cursor-pointer"
          @click="selectedCategoryFilter = 'all'; searchQuery = ''"
        >
          ✕ Rensa
        </button>
      </div>
      <div class="text-xs text-base-content/60 font-mono">
        Visar {{ filteredVideos.length }} av {{ videosList?.length || 0 }} videor
      </div>
    </div>

    <!-- Video Grid -->
    <div v-if="filteredVideos.length > 0" class="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
      <div
        v-for="video in filteredVideos"
        :key="video.id"
        class="stage-card rounded-2xl border border-primary/20 overflow-hidden flex flex-col bg-base-100/95 hover:border-primary/50 transition-all shadow-md group"
      >
        <!-- Video Thumbnail with Preview Overlay -->
        <div class="relative aspect-video bg-neutral overflow-hidden group-hover:scale-[1.01] transition-transform">
          <img
            :src="video.thumbnailUrl || `https://i.ytimg.com/vi/${video.youtubeId}/hqdefault.jpg`"
            :alt="video.title"
            class="w-full h-full object-cover"
            loading="lazy"
          >
          <!-- Play Badge / Open link -->
          <a
            :href="video.url"
            target="_blank"
            rel="noopener noreferrer"
            class="absolute inset-0 bg-black/40 hover:bg-black/20 flex items-center justify-center transition-all opacity-90 group-hover:opacity-100"
            title="Öppna på YouTube"
          >
            <div class="w-12 h-12 rounded-full bg-red-600/90 text-white flex items-center justify-center shadow-lg transform group-hover:scale-110 transition-transform">
              <span class="text-xl ml-0.5">▶</span>
            </div>
          </a>

          <!-- Active status badge -->
          <div class="absolute top-2 left-2">
            <button
              type="button"
              class="badge badge-sm font-bold cursor-pointer transition-all shadow-md"
              :class="video.isActive ? 'badge-success text-success-content' : 'badge-ghost text-base-content/60'"
              :title="video.isActive ? 'Klicka för att dölja på sajten' : 'Klicka för att aktivera på sajten'"
              @click.stop="toggleActive(video)"
            >
              {{ video.isActive ? '🟢 Visas' : '⚪ Dold' }}
            </button>
          </div>

          <!-- YouTube ID Pill -->
          <div class="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-black/70 font-mono text-[10px] text-white/90">
            {{ video.youtubeId }}
          </div>
        </div>

        <!-- Video Card Body -->
        <div class="p-4 flex flex-col grow justify-between space-y-3">
          <div>
            <h3 class="font-heading text-base font-bold text-primary line-clamp-2 leading-snug" :title="video.title">
              {{ video.title }}
            </h3>
            <p v-if="video.description" class="text-xs text-base-content/70 line-clamp-2 mt-1">
              {{ video.description }}
            </p>
            <div class="flex items-center gap-2 flex-wrap mt-2 text-[11px] text-base-content/50 font-mono">
              <span
                v-if="video.categoryId && categoryNameById.get(video.categoryId)"
                class="badge badge-primary badge-outline badge-xs font-mono font-bold text-[10px]"
              >
                🏷️ {{ categoryNameById.get(video.categoryId) }}
              </span>
              <span
                v-if="video.linkedGigs && video.linkedGigs.length > 0"
                class="badge badge-secondary/20 text-secondary badge-xs font-mono font-bold text-[10px]"
                :title="video.linkedGigs.map((g) => `${g.venue} (${formatCalendarIsoDate(g.date)})`).join(', ')"
              >
                🎸 {{ video.linkedGigs.length }} {{ video.linkedGigs.length === 1 ? 'spelning' : 'spelningar' }}
              </span>
              <span v-if="video.publishedAt">
                📅 {{ new Date(video.publishedAt).toLocaleDateString('sv-SE') }}
              </span>
              <span v-if="video.sortOrder !== 0">• Sortering: {{ video.sortOrder }}</span>
            </div>
            <div v-if="hasAnyYouTubeStats(video)" class="mt-2 pt-2 border-t border-primary/10">
              <VideoStatsRow
                :view-count="video.youtubeViewCount"
                :like-count="video.youtubeLikeCount"
                :comment-count="video.youtubeCommentCount"
              />
            </div>
          </div>

          <!-- Action Buttons Footer -->
          <div class="pt-3 border-t border-primary/10 flex items-center justify-between gap-2">
            <!-- Share to Social Media -->
            <button
              type="button"
              class="btn btn-outline btn-secondary btn-xs rounded-lg font-bold flex items-center gap-1 cursor-pointer"
              title="Dela videon till Facebook & Instagram"
              @click="openSocialShare(video)"
            >
              <span>📢</span>
              <span>Dela</span>
            </button>

            <div class="flex items-center gap-1.5">
              <button
                type="button"
                class="btn btn-ghost btn-xs text-base-content/80 hover:text-primary rounded-lg font-bold"
                @click="openEditModal(video)"
              >
                ✏️ Ändra
              </button>

              <button
                type="button"
                class="btn btn-ghost btn-xs text-error hover:bg-error/10 rounded-lg font-bold"
                :disabled="isDeletingId === video.id"
                title="Ta bort video"
                @click="deleteVideo(video)"
              >
                🗑️
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Empty State -->
    <div
      v-else-if="!isLoadingVideos"
      class="p-12 text-center rounded-3xl bg-base-200/50 border border-dashed border-primary/30 space-y-4"
    >
      <span class="text-5xl block">🎬</span>
      <h3 class="font-heading text-lg font-bold text-primary">Inga videor hittades</h3>
      <p class="text-xs text-base-content/70 max-w-md mx-auto">
        Klicka på <strong>"Synka från YouTube"</strong> för att automatiskt hämta in bandets klipp från YouTube-kanalen, eller lägg till ett manuellt via länk.
      </p>
      <div class="flex items-center justify-center gap-3 pt-2">
        <button
          type="button"
          class="btn btn-primary btn-sm rounded-xl font-bold cursor-pointer"
          :disabled="isSyncing"
          @click="syncYouTube"
        >
          ⚡ Synka från YouTube nu
        </button>
        <button
          type="button"
          class="btn btn-outline btn-primary btn-sm rounded-xl font-bold cursor-pointer"
          @click="openAddModal"
        >
          ➕ Lägg till manuellt
        </button>
      </div>
    </div>

    <!-- Loading Skeleton -->
    <div v-else class="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
      <div v-for="i in 3" :key="i" class="stage-card p-4 rounded-2xl animate-pulse space-y-3">
        <div class="aspect-video bg-base-300 rounded-xl" />
        <div class="h-4 bg-base-300 rounded w-3/4" />
        <div class="h-3 bg-base-300 rounded w-1/2" />
      </div>
    </div>

    <!-- ADD / EDIT VIDEO MODAL -->
    <div
      v-if="isModalOpen"
      class="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
      @click.self="closeModal"
    >
      <div class="stage-card p-6 sm:p-8 rounded-3xl border border-primary/40 shadow-2xl max-w-2xl w-full bg-base-100 space-y-5 my-8">
        <div class="flex items-center justify-between border-b border-primary/20 pb-3">
          <h2 class="font-heading text-lg text-primary font-bold flex items-center gap-2">
            <span>{{ editingVideo ? '✏️ Redigera YouTube-video' : '➕ Lägg till YouTube-video' }}</span>
          </h2>
          <button type="button" class="btn btn-ghost btn-xs btn-circle text-lg" @click="closeModal">✕</button>
        </div>

        <form class="space-y-4 text-xs" @submit.prevent="saveVideo">
          <!-- YouTube URL -->
          <div class="space-y-1">
            <label class="block font-bold text-secondary">
              YouTube-länk / URL *
            </label>
            <div class="flex items-center gap-2">
              <input
                v-model="form.url"
                type="url"
                placeholder="https://www.youtube.com/watch?v=... eller https://youtu.be/..."
                class="input input-bordered input-sm grow bg-base-200 font-mono text-xs"
                required
                @blur="handleUrlChange"
              >
              <button
                type="button"
                class="btn btn-outline btn-primary btn-sm rounded-lg font-bold shrink-0"
                :disabled="isFetchingOEmbed || !form.url.trim()"
                title="Hämta titel och tumnagel automatiskt"
                @click="handleUrlChange"
              >
                <span v-if="isFetchingOEmbed" class="loading loading-spinner loading-xs"/>
                <span v-else>🔍 Hämta</span>
              </button>
            </div>
            <p class="text-[10px] text-base-content/60">
              Klistra in länken så hämtas titel och miniatyrbild automagiskt från YouTube.
            </p>
          </div>

          <!-- Video Thumbnail Preview -->
          <div v-if="form.thumbnailUrl || form.youtubeId" class="p-2.5 rounded-xl bg-base-200/70 border border-primary/20 flex items-center gap-3">
            <img
              :src="form.thumbnailUrl || `https://i.ytimg.com/vi/${form.youtubeId}/hqdefault.jpg`"
              alt="Förhandsgranskning"
              class="w-24 aspect-video object-cover rounded-lg border border-primary/30"
            >
            <div class="min-w-0 grow">
              <span class="text-[10px] text-secondary font-bold block uppercase tracking-wider">Förhandsgranskning</span>
              <p class="font-bold text-base-content truncate">{{ form.title || 'Namnlös video' }}</p>
              <span class="text-[10px] font-mono text-base-content/60">ID: {{ form.youtubeId || 'Ej spikat' }}</span>
            </div>
          </div>

          <!-- Title -->
          <div class="space-y-1">
            <label class="block font-bold text-secondary">
              Videotitel *
            </label>
            <input
              v-model="form.title"
              type="text"
              placeholder="Titel på videon"
              class="input input-bordered input-sm w-full bg-base-200 text-xs"
              required
            >
          </div>

          <!-- Category (optional) -->
          <div class="space-y-1">
            <label class="block font-bold text-secondary">
              Videokategori (valfritt)
            </label>
            <select
              v-model="form.categoryId"
              class="select select-bordered select-sm w-full bg-base-200 text-xs"
            >
              <option value="">Ingen kategori</option>
              <option v-for="cat in videoCategories" :key="cat.id" :value="cat.id">
                {{ cat.nameSv }} ({{ cat.nameEn }})
              </option>
            </select>
          </div>

          <!-- Description (SV & EN) -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <div class="h-7 flex items-center mb-1">
                <label class="block font-bold text-secondary">
                  Beskrivning (Svenska, valfritt)
                </label>
              </div>
              <textarea
                v-model="form.description"
                rows="3"
                placeholder="Kort beskrivning som visas på videokortet..."
                class="textarea textarea-bordered text-xs w-full bg-base-200"
              />
            </div>
            <div>
              <div class="h-7 flex items-center justify-between gap-2 mb-1">
                <label class="block font-bold text-secondary">
                  Description (English)
                </label>
                <button
                  type="button"
                  class="btn btn-ghost btn-xs text-primary hover:bg-primary/20 px-2 h-6 min-h-0 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                  :disabled="isFieldTranslating('descriptionEn') || !form.description.trim()"
                  @click="translateField(form.description, (res) => form.descriptionEn = res, 'descriptionEn')"
                >
                  <span v-if="isFieldTranslating('descriptionEn')" class="loading loading-spinner loading-xs" />
                  <span v-else>✨</span>
                  <span>Översätt</span>
                </button>
              </div>
              <textarea
                v-model="form.descriptionEn"
                rows="3"
                placeholder="Short English description shown on /en/videos..."
                class="textarea textarea-bordered text-xs w-full bg-base-200"
              />
            </div>
          </div>

          <!-- Sort Order & Visibility Grid -->
          <div class="grid grid-cols-2 gap-4 pt-1">
            <div class="space-y-1">
              <label class="block font-bold text-secondary">Sorteringsordning</label>
              <input
                v-model.number="form.sortOrder"
                type="number"
                class="input input-bordered input-sm w-full bg-base-200 font-mono text-xs"
              >
              <span class="text-[10px] text-base-content/50">0 = standard</span>
            </div>

            <div class="space-y-1">
              <label class="block font-bold text-secondary">Synlighet</label>
              <label class="flex items-center gap-2 p-2 rounded-lg bg-base-200 cursor-pointer">
                <input
                  v-model="form.isActive"
                  type="checkbox"
                  class="toggle toggle-primary toggle-sm"
                >
                <span class="font-bold">{{ form.isActive ? 'Aktiv (visas)' : 'Dold' }}</span>
              </label>
            </div>
          </div>

          <!-- Linked Gigs (when editing an existing video) -->
          <AdminMediaGigLinker
            v-if="editingVideo"
            :key="editingVideo.id"
            entity-type="video"
            :entity-id="editingVideo.id"
            :entity-updated-at="editingVideo.updatedAt"
            :initial-linked-gigs="editingVideo.linkedGigs || []"
            :all-gigs="allGigsList"
            @updated="onVideoGigLinksUpdated"
          />

          <!-- Read-only Cached YouTube Statistics (when editing an existing video) -->
          <div
            v-if="editingVideo"
            class="p-3.5 rounded-xl bg-base-200/75 border border-primary/20 space-y-2"
            data-testid="admin-video-readonly-stats"
          >
            <div class="flex items-center justify-between gap-2">
              <span class="text-[11px] font-mono font-bold uppercase tracking-wider text-primary">
                YouTube-statistik (skrivskyddad)
              </span>
              <span class="text-[10px] font-mono text-base-content/60">
                Uppdaterad: {{ formatAdminSyncedAt(editingVideo.youtubeStatsSyncedAt) }}
              </span>
            </div>
            <div class="grid grid-cols-3 gap-2 text-center font-mono tabular-nums">
              <div class="p-2 rounded-lg bg-base-100/80 border border-primary/10">
                <div class="text-[10px] text-base-content/60">Visningar</div>
                <div class="font-bold text-primary text-sm">{{ formatAdminStat(editingVideo.youtubeViewCount) }}</div>
              </div>
              <div class="p-2 rounded-lg bg-base-100/80 border border-primary/10">
                <div class="text-[10px] text-base-content/60">Gilla</div>
                <div class="font-bold text-sm">{{ formatAdminStat(editingVideo.youtubeLikeCount) }}</div>
              </div>
              <div class="p-2 rounded-lg bg-base-100/80 border border-primary/10">
                <div class="text-[10px] text-base-content/60">Kommentarer</div>
                <div class="font-bold text-sm">{{ formatAdminStat(editingVideo.youtubeCommentCount) }}</div>
              </div>
            </div>
            <p class="text-[10px] text-base-content/60">
              Siffrorna hämtas automatiskt från YouTube och kan inte redigeras manuellt. Om du byter YouTube-länk/ID nollställs sparad statistik tills nästa synk.
            </p>
          </div>

          <!-- Post to Socials Checkbox (only for new videos) -->
          <div v-if="!editingVideo" class="p-3 rounded-xl bg-secondary/10 border border-secondary/30 space-y-1">
            <label class="flex items-start gap-3 cursor-pointer">
              <input
                v-model="form.postToSocials"
                type="checkbox"
                class="checkbox checkbox-secondary checkbox-sm mt-0.5"
              >
              <div>
                <span class="font-bold text-secondary block">Dela direkt till sociala medier</span>
                <span class="text-[11px] text-base-content/75">
                  Publicerar automatiskt ett snyggt videoinlägg till Facebook & Instagram när du sparar.
                </span>
              </div>
            </label>
          </div>

          <AdminMediaEditConflict
            v-if="conflict" :image="latest?.thumbnailUrl" :ready="!!latest" :pending="pending"
            @refresh="refreshConflict" @review="review"
          />
          <!-- Action Buttons -->
          <div class="pt-4 border-t border-primary/20 flex items-center justify-end gap-3">
            <button
              type="button"
              class="btn btn-ghost btn-sm rounded-xl font-bold"
              @click="closeModal"
            >
              Avbryt
            </button>
            <button
              type="submit"
              class="btn btn-primary btn-sm rounded-xl font-bold px-6 shadow-md shadow-primary/30"
              :disabled="isSaving || conflict"
            >
              <span v-if="isSaving" class="loading loading-spinner loading-xs"/>
              <span>{{ isSaving ? 'Sparar...' : editingVideo ? 'Uppdatera video' : 'Spara video' }}</span>
            </button>
          </div>
        </form>
      </div>
    </div>

    <!-- Social Share Modal -->
    <AdminSocialShareModal
      v-model="isSocialModalOpen"
      type="video"
      :item="selectedVideoForShare"
      @published="showToast('✓ Videon har delats till sociala medier!')"
    />
  </div>
</template>
