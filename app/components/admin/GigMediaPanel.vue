<script setup lang="ts">
import type { AdminCategoryItem } from '~/components/admin/CategoryManagerPanel.vue'
import type { GalleryItem, GigLinkedPhoto, GigLinkedVideo, VideoItem } from '~/types'

const props = defineProps<{
  gigId: string
  gigUpdatedAt: string | null
  gigVenue: string
  galleryCategories: AdminCategoryItem[]
  videoCategories: AdminCategoryItem[]
}>()

const emit = defineEmits<{
  updated: [payload: {
    gigId: string
    photoCount: number
    videoCount: number
    previousUpdatedAt: string | null
    updatedAt: string
  }]
}>()

const { showToast } = useAdminToast()

interface AdminGigMediaResponse {
  gigId: string
  gigUpdatedAt: string
  photos: GigLinkedPhoto[]
  videos: GigLinkedVideo[]
  suggestions: {
    photos: Omit<GigLinkedPhoto, 'sortOrder'>[]
    videos: Omit<GigLinkedVideo, 'sortOrder'>[]
  }
}

const isLoading = ref(false)
const isSaving = ref(false)
const loadError = ref<string | null>(null)
const conflictMessage = ref<string | null>(null)
const currentUpdatedAt = ref<string | null>(props.gigUpdatedAt)

const linkedPhotos = ref<GigLinkedPhoto[]>([])
const linkedVideos = ref<GigLinkedVideo[]>([])
const suggestedPhotos = ref<Omit<GigLinkedPhoto, 'sortOrder'>[]>([])
const suggestedVideos = ref<Omit<GigLinkedVideo, 'sortOrder'>[]>([])

const allPhotos = ref<GalleryItem[]>([])
const allVideos = ref<VideoItem[]>([])
const pickerTab = ref<'none' | 'photos' | 'videos'>('none')
const photoSearch = ref('')
const photoCategoryFilter = ref('all')
const selectedPhotoIdsToAdd = ref<Set<string>>(new Set())

const videoSearch = ref('')
const videoCategoryFilter = ref('all')
const selectedVideoIdsToAdd = ref<Set<string>>(new Set())

const isDirty = ref(false)
let loadSeq = 0
let draftMutationVersion = 0

const linkedPhotoIdSet = computed(() => new Set(linkedPhotos.value.map((p) => p.id)))
const linkedVideoIdSet = computed(() => new Set(linkedVideos.value.map((v) => v.id)))

const availablePhotos = computed(() => {
  const q = photoSearch.value.trim().toLowerCase()
  return allPhotos.value.filter((item) => {
    if (item.category !== 'photo') return false
    if (linkedPhotoIdSet.value.has(item.id)) return false
    if (photoCategoryFilter.value === 'uncategorized' && item.subcategoryId) return false
    if (photoCategoryFilter.value !== 'all' && photoCategoryFilter.value !== 'uncategorized' && item.subcategoryId !== photoCategoryFilter.value) {
      return false
    }
    if (q) {
      const text = `${item.captionSv || ''} ${item.captionEn || ''} ${item.altTextSv || ''}`.toLowerCase()
      if (!text.includes(q)) return false
    }
    return true
  })
})

const availableVideos = computed(() => {
  const q = videoSearch.value.trim().toLowerCase()
  return allVideos.value.filter((item) => {
    if (linkedVideoIdSet.value.has(item.id)) return false
    if (videoCategoryFilter.value === 'uncategorized' && item.categoryId) return false
    if (videoCategoryFilter.value !== 'all' && videoCategoryFilter.value !== 'uncategorized' && item.categoryId !== videoCategoryFilter.value) {
      return false
    }
    if (q) {
      const text = `${item.title || ''} ${item.description || ''}`.toLowerCase()
      if (!text.includes(q)) return false
    }
    return true
  })
})

const filteredSuggestedPhotos = computed(() =>
  suggestedPhotos.value.filter((p) => !linkedPhotoIdSet.value.has(p.id)),
)
const filteredSuggestedVideos = computed(() =>
  suggestedVideos.value.filter((v) => !linkedVideoIdSet.value.has(v.id)),
)

const loadGigMedia = async () => {
  const targetGigId = props.gigId
  if (!targetGigId || targetGigId === 'new') return
  const seq = ++loadSeq
  isLoading.value = true
  loadError.value = null
  conflictMessage.value = null
  try {
    const [mediaRes, galleryRes, videosRes] = await Promise.all([
      $fetch<AdminGigMediaResponse>(`/api/admin/gigs/${encodeURIComponent(targetGigId)}/media`, {
        headers: { 'Cache-Control': 'no-cache' },
      }),
      $fetch<GalleryItem[]>('/api/gallery?category=photo', {
        headers: { 'Cache-Control': 'no-cache' },
      }),
      $fetch<VideoItem[]>('/api/admin/videos', {
        headers: { 'Cache-Control': 'no-cache' },
      }),
    ])
    if (seq !== loadSeq || props.gigId !== targetGigId) return
    linkedPhotos.value = mediaRes.photos || []
    linkedVideos.value = mediaRes.videos || []
    suggestedPhotos.value = mediaRes.suggestions?.photos || []
    suggestedVideos.value = mediaRes.suggestions?.videos || []
    currentUpdatedAt.value = mediaRes.gigUpdatedAt || props.gigUpdatedAt
    allPhotos.value = galleryRes || []
    allVideos.value = videosRes || []
    selectedPhotoIdsToAdd.value = new Set()
    selectedVideoIdsToAdd.value = new Set()
    draftMutationVersion++
    isDirty.value = false
  } catch (err) {
    if (seq !== loadSeq || props.gigId !== targetGigId) return
    loadError.value = getErrorMessage(err, 'Kunde inte hämta mediakopplingar för spelningen.')
  } finally {
    if (seq === loadSeq) {
      isLoading.value = false
    }
  }
}

watch(
  () => props.gigId,
  () => {
    pickerTab.value = 'none'
    loadGigMedia()
  },
  { immediate: true },
)

watch(
  () => props.gigUpdatedAt,
  (val) => {
    if (val) currentUpdatedAt.value = val
  },
)

const markDraftMutated = () => {
  draftMutationVersion++
  isDirty.value = true
}

const movePhoto = (index: number, delta: -1 | 1) => {
  if (isSaving.value) return
  const target = index + delta
  if (target < 0 || target >= linkedPhotos.value.length) return
  const next = [...linkedPhotos.value]
  const [moved] = next.splice(index, 1)
  if (!moved) return
  next.splice(target, 0, moved)
  linkedPhotos.value = next
  markDraftMutated()
}

const removePhotoLink = (photoId: string) => {
  if (isSaving.value) return
  linkedPhotos.value = linkedPhotos.value.filter((p) => p.id !== photoId)
  markDraftMutated()
}

const moveVideo = (index: number, delta: -1 | 1) => {
  if (isSaving.value) return
  const target = index + delta
  if (target < 0 || target >= linkedVideos.value.length) return
  const next = [...linkedVideos.value]
  const [moved] = next.splice(index, 1)
  if (!moved) return
  next.splice(target, 0, moved)
  linkedVideos.value = next
  markDraftMutated()
}

const removeVideoLink = (videoId: string) => {
  if (isSaving.value) return
  linkedVideos.value = linkedVideos.value.filter((v) => v.id !== videoId)
  markDraftMutated()
}

const toggleSelectPhotoToAdd = (id: string) => {
  const next = new Set(selectedPhotoIdsToAdd.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selectedPhotoIdsToAdd.value = next
}

const commitSelectedPhotos = () => {
  if (selectedPhotoIdsToAdd.value.size === 0) return
  const byId = new Map(allPhotos.value.map((p) => [p.id, p]))
  const toAdd: GigLinkedPhoto[] = []
  for (const id of selectedPhotoIdsToAdd.value) {
    if (linkedPhotoIdSet.value.has(id)) continue
    const item = byId.get(id)
    if (item) {
      toAdd.push({
        id: item.id,
        mediaUrl: item.mediaUrl,
        captionSv: item.captionSv,
        captionEn: item.captionEn,
        altTextSv: item.altTextSv,
        altTextEn: item.altTextEn,
        takenAt: item.takenAt,
        subcategoryId: item.subcategoryId,
        sortOrder: linkedPhotos.value.length + toAdd.length,
      })
    }
  }
  if (toAdd.length > 0) {
    linkedPhotos.value = [...linkedPhotos.value, ...toAdd]
    markDraftMutated()
  }
  selectedPhotoIdsToAdd.value = new Set()
  pickerTab.value = 'none'
}

const toggleSelectVideoToAdd = (id: string) => {
  const next = new Set(selectedVideoIdsToAdd.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selectedVideoIdsToAdd.value = next
}

const commitSelectedVideos = () => {
  if (selectedVideoIdsToAdd.value.size === 0) return
  const byId = new Map(allVideos.value.map((v) => [v.id, v]))
  const toAdd: GigLinkedVideo[] = []
  for (const id of selectedVideoIdsToAdd.value) {
    if (linkedVideoIdSet.value.has(id)) continue
    const item = byId.get(id)
    if (item) {
      toAdd.push({
        id: item.id,
        youtubeId: item.youtubeId,
        title: item.title,
        description: item.description,
        descriptionEn: item.descriptionEn,
        url: item.url,
        thumbnailUrl: item.thumbnailUrl,
        publishedAt: item.publishedAt,
        categoryId: item.categoryId,
        isActive: item.isActive,
        youtubeViewCount: item.youtubeViewCount,
        youtubeLikeCount: item.youtubeLikeCount,
        youtubeCommentCount: item.youtubeCommentCount,
        youtubeStatsSyncedAt: item.youtubeStatsSyncedAt,
        sortOrder: linkedVideos.value.length + toAdd.length,
      })
    }
  }
  if (toAdd.length > 0) {
    linkedVideos.value = [...linkedVideos.value, ...toAdd]
    markDraftMutated()
  }
  selectedVideoIdsToAdd.value = new Set()
  pickerTab.value = 'none'
}

const addSuggestedPhoto = (photo: Omit<GigLinkedPhoto, 'sortOrder'>) => {
  if (isSaving.value || linkedPhotoIdSet.value.has(photo.id)) return
  linkedPhotos.value = [...linkedPhotos.value, { ...photo, sortOrder: linkedPhotos.value.length }]
  markDraftMutated()
}

const addSuggestedVideo = (video: Omit<GigLinkedVideo, 'sortOrder'>) => {
  if (isSaving.value || linkedVideoIdSet.value.has(video.id)) return
  linkedVideos.value = [...linkedVideos.value, { ...video, sortOrder: linkedVideos.value.length }]
  markDraftMutated()
}

const saveMediaLinks = async () => {
  if (isSaving.value) return
  const targetGigId = props.gigId
  const targetVenue = props.gigVenue
  const submittedUpdatedAt = currentUpdatedAt.value
  const submittedDraftVersion = draftMutationVersion
  isSaving.value = true
  conflictMessage.value = null
  try {
    const res = await $fetch<{ success: boolean; photoCount: number; videoCount: number; updatedAt: string }>(
      `/api/admin/gigs/${encodeURIComponent(targetGigId)}/media`,
      {
        method: 'PUT',
        body: {
          galleryItemIds: linkedPhotos.value.map((p) => p.id),
          videoIds: linkedVideos.value.map((v) => v.id),
          expectedUpdatedAt: submittedUpdatedAt,
        },
      },
    )
    if (props.gigId === targetGigId) {
      currentUpdatedAt.value = res.updatedAt
      if (draftMutationVersion === submittedDraftVersion) {
        isDirty.value = false
      }
    }
    emit('updated', {
      gigId: targetGigId,
      photoCount: res.photoCount,
      videoCount: res.videoCount,
      previousUpdatedAt: submittedUpdatedAt,
      updatedAt: res.updatedAt,
    })
    showToast(`✓ Sparade ${res.photoCount} bilder och ${res.videoCount} videor för ${targetVenue}!`)
  } catch (err: unknown) {
    if (props.gigId !== targetGigId) return
    const status = (err as { statusCode?: number; status?: number })?.statusCode ?? (err as { status?: number })?.status
    if (status === 409) {
      conflictMessage.value = 'Spelningen har ändrats av en annan administratör. Ladda om mediakopplingarna innan du sparar.'
      return
    }
    showToast(`⚠️ Kunde inte spara mediakopplingar: ${getErrorMessage(err, 'Fel vid sparning')}`)
  } finally {
    isSaving.value = false
  }
}
</script>

<template>
  <div class="sm:col-span-2 p-4 bg-base-200/80 rounded-xl border border-primary/25 space-y-4" data-testid="admin-gig-media-panel">
    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
      <div>
        <h3 class="font-bold text-sm text-primary flex items-center gap-2">
          <span>🖼️</span>
          <span>Bilder och videor</span>
          <span class="badge badge-xs badge-primary font-mono">{{ linkedPhotos.length }} bilder</span>
          <span class="badge badge-xs badge-secondary font-mono">{{ linkedVideos.length }} videor</span>
        </h3>
        <p class="text-[11px] text-base-content/65 mt-0.5">
          Koppla befintliga galleribilder och YouTube-videor till denna spelning. Inga filer dupliceras, och borttagen koppling raderar aldrig originalet.
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2 shrink-0">
        <button
          type="button"
          class="btn btn-xs btn-outline btn-primary rounded-full cursor-pointer"
          @click="pickerTab = pickerTab === 'photos' ? 'none' : 'photos'"
        >
          {{ pickerTab === 'photos' ? '✕ Stäng bildväljare' : '+ Koppla bilder' }}
        </button>
        <button
          type="button"
          class="btn btn-xs btn-outline btn-secondary rounded-full cursor-pointer"
          @click="pickerTab = pickerTab === 'videos' ? 'none' : 'videos'"
        >
          {{ pickerTab === 'videos' ? '✕ Stäng videoväljare' : '+ Koppla videor' }}
        </button>
      </div>
    </div>

    <div v-if="isLoading" class="flex items-center gap-2 text-xs text-base-content/70 py-2">
      <span class="loading loading-spinner loading-xs" />
      <span>Hämtar kopplade bilder och videor...</span>
    </div>

    <div v-else-if="loadError" class="alert alert-warning text-xs py-2">
      <span>{{ loadError }}</span>
      <button type="button" class="btn btn-xs btn-ghost" @click="loadGigMedia">Försök igen</button>
    </div>

    <template v-else>
      <div v-if="conflictMessage" class="alert alert-warning text-xs py-2.5 flex items-center justify-between gap-2">
        <span>⚠️ {{ conflictMessage }}</span>
        <button type="button" class="btn btn-xs btn-primary rounded-full" @click="loadGigMedia">
          Ladda om
        </button>
      </div>

      <!-- Optional Date-based Suggestions (explicit admin confirmation only) -->
      <div
        v-if="filteredSuggestedPhotos.length > 0 || filteredSuggestedVideos.length > 0"
        class="p-3 rounded-lg bg-primary/10 border border-primary/25 space-y-2"
      >
        <div class="text-[11px] font-mono font-bold uppercase text-primary">
          💡 Förslag utifrån spelningsdatum (klicka för att bekräfta)
        </div>
        <div v-if="filteredSuggestedPhotos.length > 0" class="flex flex-wrap gap-2">
          <button
            v-for="p in filteredSuggestedPhotos"
            :key="p.id"
            type="button"
            class="flex items-center gap-2 p-1 pr-2.5 rounded-lg bg-base-100 border border-primary/30 hover:border-primary text-xs cursor-pointer"
            @click="addSuggestedPhoto(p)"
          >
            <img :src="p.mediaUrl" :alt="p.altTextSv || ''" class="w-8 h-8 rounded object-cover">
            <span class="max-w-36 truncate">{{ p.captionSv || p.altTextSv }}</span>
            <span class="text-primary font-bold">+</span>
          </button>
        </div>
        <div v-if="filteredSuggestedVideos.length > 0" class="flex flex-wrap gap-2">
          <button
            v-for="v in filteredSuggestedVideos"
            :key="v.id"
            type="button"
            class="flex items-center gap-2 p-1 pr-2.5 rounded-lg bg-base-100 border border-secondary/30 hover:border-secondary text-xs cursor-pointer"
            @click="addSuggestedVideo(v)"
          >
            <span>🎬</span>
            <span class="max-w-44 truncate">{{ v.title }}</span>
            <span class="text-secondary font-bold">+</span>
          </button>
        </div>
      </div>

      <!-- PHOTO PICKER -->
      <div v-if="pickerTab === 'photos'" class="p-3 rounded-xl bg-base-100 border border-primary/30 space-y-3">
        <div class="flex flex-col sm:flex-row gap-2">
          <input
            v-model="photoSearch"
            type="search"
            placeholder="Sök bildtext eller alt-text..."
            class="input input-bordered input-xs bg-base-200 flex-1"
          >
          <select v-model="photoCategoryFilter" class="select select-bordered select-xs bg-base-200">
            <option value="all">Alla kategorier</option>
            <option value="uncategorized">Okategoriserade</option>
            <option v-for="cat in galleryCategories" :key="cat.id" :value="cat.id">{{ cat.nameSv }}</option>
          </select>
        </div>

        <div v-if="availablePhotos.length === 0" class="text-xs text-base-content/60 py-2 text-center">
          Inga fler galleribilder matchar filtret.
        </div>
        <div v-else class="grid grid-cols-2 sm:grid-cols-4 gap-2 max-h-60 overflow-y-auto pr-1">
          <label
            v-for="photo in availablePhotos"
            :key="photo.id"
            class="relative rounded-lg overflow-hidden border-2 cursor-pointer transition-colors"
            :class="selectedPhotoIdsToAdd.has(photo.id) ? 'border-primary ring-2 ring-primary/40' : 'border-base-300 hover:border-primary/40'"
          >
            <input
              type="checkbox"
              class="checkbox checkbox-xs checkbox-primary absolute top-1.5 left-1.5 z-10 bg-base-100"
              :checked="selectedPhotoIdsToAdd.has(photo.id)"
              @change="toggleSelectPhotoToAdd(photo.id)"
            >
            <img :src="photo.mediaUrl" :alt="photo.altTextSv" class="w-full aspect-4/3 object-cover" loading="lazy" >
            <div class="p-1.5 bg-base-200 text-[10px] truncate">
              {{ photo.captionSv || photo.altTextSv }}
            </div>
          </label>
        </div>

        <div class="flex items-center justify-end gap-2">
          <button type="button" class="btn btn-xs btn-ghost" @click="pickerTab = 'none'">Avbryt</button>
          <button
            type="button"
            class="btn btn-xs btn-primary rounded-full"
            :disabled="selectedPhotoIdsToAdd.size === 0"
            @click="commitSelectedPhotos"
          >
            Lägg till valda ({{ selectedPhotoIdsToAdd.size }})
          </button>
        </div>
      </div>

      <!-- VIDEO PICKER -->
      <div v-if="pickerTab === 'videos'" class="p-3 rounded-xl bg-base-100 border border-secondary/30 space-y-3">
        <div class="flex flex-col sm:flex-row gap-2">
          <input
            v-model="videoSearch"
            type="search"
            placeholder="Sök videotitel..."
            class="input input-bordered input-xs bg-base-200 flex-1"
          >
          <select v-model="videoCategoryFilter" class="select select-bordered select-xs bg-base-200">
            <option value="all">Alla kategorier</option>
            <option value="uncategorized">Okategoriserade</option>
            <option v-for="cat in videoCategories" :key="cat.id" :value="cat.id">{{ cat.nameSv }}</option>
          </select>
        </div>

        <div v-if="availableVideos.length === 0" class="text-xs text-base-content/60 py-2 text-center">
          Inga fler videor matchar filtret.
        </div>
        <div v-else class="space-y-1.5 max-h-56 overflow-y-auto pr-1">
          <label
            v-for="vid in availableVideos"
            :key="vid.id"
            class="flex items-center gap-2.5 p-2 rounded-lg border cursor-pointer transition-colors"
            :class="selectedVideoIdsToAdd.has(vid.id) ? 'border-secondary bg-secondary/10' : 'border-base-300 bg-base-200/50 hover:border-secondary/40'"
          >
            <input
              type="checkbox"
              class="checkbox checkbox-xs checkbox-secondary"
              :checked="selectedVideoIdsToAdd.has(vid.id)"
              @change="toggleSelectVideoToAdd(vid.id)"
            >
            <img
              v-if="vid.thumbnailUrl"
              :src="vid.thumbnailUrl"
              :alt="vid.title"
              class="w-14 aspect-video rounded object-cover shrink-0"
              loading="lazy"
            >
            <div class="min-w-0 flex-1">
              <div class="text-xs font-semibold truncate">{{ vid.title }}</div>
              <div v-if="!vid.isActive" class="text-[10px] text-warning">Avpublicerad (visas ej publikt)</div>
            </div>
          </label>
        </div>

        <div class="flex items-center justify-end gap-2">
          <button type="button" class="btn btn-xs btn-ghost" @click="pickerTab = 'none'">Avbryt</button>
          <button
            type="button"
            class="btn btn-xs btn-secondary rounded-full"
            :disabled="selectedVideoIdsToAdd.size === 0"
            @click="commitSelectedVideos"
          >
            Lägg till valda ({{ selectedVideoIdsToAdd.size }})
          </button>
        </div>
      </div>

      <!-- CONNECTED PHOTOS -->
      <div class="space-y-2">
        <div class="text-xs font-bold text-base-content/80">Kopplade bilder ({{ linkedPhotos.length }})</div>
        <div v-if="linkedPhotos.length === 0" class="text-xs text-base-content/55 italic">
          Inga bilder kopplade till denna spelning ännu.
        </div>
        <div v-else class="space-y-1.5">
          <div
            v-for="(photo, idx) in linkedPhotos"
            :key="photo.id"
            class="flex items-center gap-2.5 p-2 rounded-lg bg-base-100 border border-primary/15"
          >
            <span class="text-[10px] font-mono text-base-content/50 w-5 text-center">{{ idx + 1 }}</span>
            <img :src="photo.mediaUrl" :alt="photo.altTextSv || ''" class="w-12 h-9 rounded object-cover shrink-0" >
            <div class="min-w-0 flex-1">
              <div class="text-xs font-medium truncate">{{ photo.captionSv || photo.altTextSv }}</div>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <button
                type="button"
                class="btn btn-ghost btn-xs btn-square"
                :disabled="idx === 0"
                aria-label="Flytta upp"
                @click="movePhoto(idx, -1)"
              >
                ↑
              </button>
              <button
                type="button"
                class="btn btn-ghost btn-xs btn-square"
                :disabled="idx === linkedPhotos.length - 1"
                aria-label="Flytta ner"
                @click="movePhoto(idx, 1)"
              >
                ↓
              </button>
              <button
                type="button"
                class="btn btn-ghost btn-xs text-error"
                title="Ta bort koppling (raderar ej originalbilden)"
                @click="removePhotoLink(photo.id)"
              >
                ✕
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- CONNECTED VIDEOS -->
      <div class="space-y-2">
        <div class="text-xs font-bold text-base-content/80">Kopplade videor ({{ linkedVideos.length }})</div>
        <div v-if="linkedVideos.length === 0" class="text-xs text-base-content/55 italic">
          Inga videor kopplade till denna spelning ännu.
        </div>
        <div v-else class="space-y-1.5">
          <div
            v-for="(vid, idx) in linkedVideos"
            :key="vid.id"
            class="flex items-center gap-2.5 p-2 rounded-lg bg-base-100 border border-secondary/15"
          >
            <span class="text-[10px] font-mono text-base-content/50 w-5 text-center">{{ idx + 1 }}</span>
            <img
              v-if="vid.thumbnailUrl"
              :src="vid.thumbnailUrl"
              :alt="vid.title"
              class="w-14 aspect-video rounded object-cover shrink-0"
            >
            <div class="min-w-0 flex-1">
              <div class="text-xs font-medium truncate">{{ vid.title }}</div>
              <div v-if="vid.isActive === false" class="text-[10px] text-warning">
                Avpublicerad — visas inte publikt förrän videon aktiveras igen
              </div>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <button
                type="button"
                class="btn btn-ghost btn-xs btn-square"
                :disabled="idx === 0"
                aria-label="Flytta upp"
                @click="moveVideo(idx, -1)"
              >
                ↑
              </button>
              <button
                type="button"
                class="btn btn-ghost btn-xs btn-square"
                :disabled="idx === linkedVideos.length - 1"
                aria-label="Flytta ner"
                @click="moveVideo(idx, 1)"
              >
                ↓
              </button>
              <button
                type="button"
                class="btn btn-ghost btn-xs text-error"
                title="Ta bort koppling (raderar ej originalvideon)"
                @click="removeVideoLink(vid.id)"
              >
                ✕
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- SAVE MEDIA LINKS BAR -->
      <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-primary/15">
        <span class="text-[11px] font-mono" :class="isDirty ? 'text-warning font-bold' : 'text-base-content/55'">
          {{ isDirty ? '● Osparade mediakopplingar' : '✓ Mediakopplingar är synkade' }}
        </span>
        <button
          type="button"
          class="btn btn-xs btn-primary rounded-full font-bold px-4 cursor-pointer"
          :disabled="isSaving || !isDirty"
          @click="saveMediaLinks"
        >
          <span v-if="isSaving" class="loading loading-spinner loading-xs mr-1" />
          <span>{{ isSaving ? 'Sparar...' : '💾 Spara mediakopplingar' }}</span>
        </button>
      </div>
    </template>
  </div>
</template>
