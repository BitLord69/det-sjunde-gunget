<script setup lang="ts">
import type { AdminCategoryItem } from '~/components/admin/CategoryManagerPanel.vue'
import type { Gig, GigsApiResponse, SocialBroadcastOutcome, SocialHashtag, Song } from '~/types'

definePageMeta({
  layout: 'admin',
  middleware: 'admin-auth',
})

useSeoMeta({
  title: 'Gig & Spelningar | Det 7:e Gunget Admin',
})

const { showToast } = useAdminToast()

const { data: gigsData, refresh: refreshGigs } = await useFetch<GigsApiResponse>('/api/gigs', {
  headers: { 'Cache-Control': 'no-cache' },
})
const { data: songsData } = await useFetch<Song[]>('/api/songs', {
  default: () => [],
  headers: { 'Cache-Control': 'no-cache' },
})
const { data: hashtagsData } = await useFetch<SocialHashtag[]>('/api/admin/hashtags', { default: () => [] })
const { data: galleryCategoriesData } = await useFetch<AdminCategoryItem[]>('/api/admin/gallery/categories', { default: () => [] })
const { data: videoCategoriesData } = await useFetch<AdminCategoryItem[]>('/api/admin/videos/categories', { default: () => [] })

const onGigMediaUpdated = async (payload: {
  gigId: string
  photoCount: number
  videoCount: number
  previousUpdatedAt: string | null
  updatedAt: string
}) => {
  // Only advance the gig content form's concurrency token when the media save
  // originated from the exact same gig AND the exact same pre-save revision.
  // Otherwise an independently refreshed media token would silently bless a stale content draft.
  if (
    editingGig.value === payload.gigId
    && gigForm.id === payload.gigId
    && payload.previousUpdatedAt !== null
    && payload.previousUpdatedAt === editingGigExpectedUpdatedAt.value
  ) {
    editingGigExpectedUpdatedAt.value = payload.updatedAt
  }
  await refreshGigs()
}

const { translateField, isFieldTranslating } = useTranslation()

// ---------------- GIGS CRUD ----------------
const editingGig = ref<string | null>(null)
const editingGigExpectedUpdatedAt = ref<string | null>(null)
const gigConflictMessage = ref<string | null>(null)
const gigForm = reactive({
  id: '',
  venue: '',
  city: 'Ängelholm',
  date: '',
  time: '20:00',
  ticketUrl: '',
  status: 'upcoming',
  isFree: false,
  notesSv: '',
  notesEn: '',
  postToSocials: false,
  setlistTracks: [] as { title: string; artist?: string; isOriginal?: boolean; notes?: string; setName?: string }[],
})

const addGigSetlistTrack = (
  songOrTitle?: string | { title: string; originalArtist?: string | null; isOriginal?: boolean },
  targetSet?: string,
) => {
  const sName = targetSet || 'Set 1'
  if (typeof songOrTitle === 'object' && songOrTitle?.title) {
    gigForm.setlistTracks.push({
      title: songOrTitle.title,
      artist: songOrTitle.originalArtist || 'Det 7:e Gunget',
      isOriginal: !!songOrTitle.isOriginal,
      notes: '',
      setName: sName,
    })
  } else {
    gigForm.setlistTracks.push({
      title: typeof songOrTitle === 'string' ? songOrTitle : '',
      artist: '',
      isOriginal: false,
      notes: '',
      setName: sName,
    })
  }
}

const removeGigSetlistTrack = (index: number) => {
  gigForm.setlistTracks.splice(index, 1)
}

// ---------------- POST-LEVEL HASHTAG SELECTION ----------------
const allHashtags = computed<SocialHashtag[]>(() => (Array.isArray(hashtagsData.value) ? hashtagsData.value : []))

const tagHasCategory = (tag: SocialHashtag, cat: string) => {
  if (!tag || !tag.category) return false
  if (tag.category === 'all') return true
  return tag.category.split(',').map((s: string) => s.trim()).includes(cat)
}

const selectedGigTags = ref<string[]>([])

const availableGigTags = computed(() => {
  return allHashtags.value.filter((t) => t.isActive && tagHasCategory(t, 'gig'))
})

const toggleGigTag = (tag: string) => {
  if (selectedGigTags.value.includes(tag)) {
    selectedGigTags.value = selectedGigTags.value.filter((t) => t !== tag)
  } else {
    selectedGigTags.value.push(tag)
  }
}

const { isDirty: isGigDirty, markClean: markGigClean } = useFormDirty(
  () => gigForm,
  computed(() => editingGig.value !== null),
)

const openAddGig = () => {
  if (isGigDirty.value) {
    const ok = confirm('⚠️ Du har osparade ändringar i gigformuläret.\n\nVill du avbryta och skapa ett nytt gig istället?')
    if (!ok) return
  }
  editingGigExpectedUpdatedAt.value = null
  gigConflictMessage.value = null
  gigForm.id = ''
  gigForm.venue = ''
  gigForm.city = 'Ängelholm'
  gigForm.date = new Date().toISOString().split('T')[0] || ''
  gigForm.time = '20:00'
  gigForm.ticketUrl = ''
  gigForm.status = 'upcoming'
  gigForm.isFree = false
  gigForm.notesSv = ''
  gigForm.notesEn = ''
  gigForm.postToSocials = false
  gigForm.setlistTracks = []
  selectedGigTags.value = availableGigTags.value.map((t) => t.tag)
  markGigClean()
  editingGig.value = 'new'
  nextTick(() => {
    if (import.meta.client) {
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  })
}

const openEditGig = (gig: Gig) => {
  if (isGigDirty.value && editingGig.value !== gig.id) {
    const ok = confirm('⚠️ Du har osparade ändringar i gigformuläret.\n\nVill du avbryta och redigera detta gig istället?')
    if (!ok) return
  }
  editingGigExpectedUpdatedAt.value = gig.updatedAt ? new Date(gig.updatedAt).toISOString() : null
  gigConflictMessage.value = null
  const d = new Date(gig.date)
  gigForm.id = gig.id
  gigForm.venue = gig.venue
  gigForm.city = gig.city
  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  gigForm.date = `${year}-${month}-${day}`
  const hours = String(d.getHours()).padStart(2, '0')
  const minutes = String(d.getMinutes()).padStart(2, '0')
  gigForm.time = `${hours}:${minutes}`
  gigForm.ticketUrl = gig.ticketUrl || ''
  gigForm.isFree = Boolean(gig.isFree || gig.status === 'free')
  gigForm.status = gig.status === 'free'
    ? (new Date(gig.date).getTime() < Date.now() - 24 * 60 * 60 * 1000 ? 'completed' : 'upcoming')
    : (gig.status || 'upcoming')
  gigForm.notesSv = gig.notesSv || ''
  gigForm.notesEn = gig.notesEn || ''
  gigForm.postToSocials = false
  try {
    gigForm.setlistTracks = gig.setlist ? (typeof gig.setlist === 'string' ? JSON.parse(gig.setlist) : gig.setlist) : []
  } catch {
    gigForm.setlistTracks = []
  }
  selectedGigTags.value = availableGigTags.value.map((t) => t.tag)
  markGigClean()
  editingGig.value = gig.id
  nextTick(() => {
    if (import.meta.client) {
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  })
}

const { formatGigSocialPost } = useSocialSharePost()

const gigSocialPreview = computed(() => {
  return formatGigSocialPost({
    venue: gigForm.venue,
    city: gigForm.city,
    date: gigForm.date,
    notes: gigForm.notesSv,
    ticketUrl: gigForm.ticketUrl,
    tags: selectedGigTags.value,
  })
})

const isSavingGig = ref(false)

const reloadConflictedGig = async () => {
  const currentId = gigForm.id
  await refreshGigs()
  const latest = (gigsData.value?.all || []).find((g: Gig) => g.id === currentId)
  if (latest) {
    gigConflictMessage.value = null
    openEditGig(latest)
    showToast('✓ Senaste versionen av spelningen har laddats in.')
  }
}

const saveGig = async () => {
  if (isSavingGig.value) return
  if (!gigForm.venue || !gigForm.city || !gigForm.date) {
    showToast('⚠️ Vänligen fyll i spelplats, stad och datum!')
    return
  }

  gigConflictMessage.value = null
  isSavingGig.value = true
  try {
    // Robust tidsvalidering som hanterar punkter, kolon och mellanslag
    const rawTime = (gigForm.time || '20:00').trim().replace('.', ':')
    const timeMatch = rawTime.match(/^(\d{1,2}):(\d{1,2})/)
    const cleanTime = (timeMatch && timeMatch[1] && timeMatch[2])
      ? `${timeMatch[1].padStart(2, '0')}:${timeMatch[2].padStart(2, '0')}`
      : '20:00'

    const dateParts = gigForm.date.split('-').map(Number)
    const y = dateParts[0] ?? new Date().getFullYear()
    const m = dateParts[1] ?? (new Date().getMonth() + 1)
    const d = dateParts[2] ?? new Date().getDate()

    const timeParts = cleanTime.split(':').map(Number)
    const hh = timeParts[0] ?? 20
    const mm = timeParts[1] ?? 0
    const targetDate = new Date(y, m - 1, d, hh, mm, 0)

    const res = await $fetch<{ success: boolean; social?: SocialBroadcastOutcome & { error?: string } }>('/api/admin/gigs', {
      method: 'POST',
      body: {
        id: gigForm.id || undefined,
        expectedUpdatedAt: gigForm.id ? editingGigExpectedUpdatedAt.value : undefined,
        venue: gigForm.venue.trim(),
        city: gigForm.city.trim(),
        date: targetDate.toISOString(),
        ticketUrl: gigForm.ticketUrl?.trim() || null,
        status: gigForm.status,
        isFree: gigForm.isFree,
        notesSv: gigForm.notesSv?.trim() || null,
        notesEn: gigForm.notesEn?.trim() || null,
        setlist: gigForm.setlistTracks.length > 0 ? JSON.stringify(gigForm.setlistTracks) : null,
        postToSocials: gigForm.postToSocials,
        hashtags: selectedGigTags.value,
      },
    })

    editingGig.value = null
    await refreshGigs()
    if (res.social) {
      if (res.social.success) {
        showToast(`✓ Giget sparades! 📱 ${res.social.message}`)
      } else {
        showToast(`⚠️ Giget sparades, men social publicering misslyckades: ${res.social.message || res.social.error || 'Kontrollera FB-token'}`)
      }
    } else {
      showToast('✓ Giget har sparats!')
    }
  } catch (err: unknown) {
    console.error('Error saving gig:', err)
    const errObj = err as { statusCode?: number; status?: number; data?: { statusCode?: number; message?: string }; message?: string }
    const statusCode = errObj?.statusCode || errObj?.status || errObj?.data?.statusCode
    const msg = errObj?.data?.message || errObj?.message || 'Kunde inte spara gig'
    if (statusCode === 409) {
      gigConflictMessage.value = msg
    }
    showToast(`⚠️ ${msg}`)
  } finally {
    isSavingGig.value = false
  }
}

// ---------------- SOCIAL SHARE MODAL ----------------
const shareModalOpen = ref(false)
const selectedShareGig = ref<Gig | null>(null)

const openShareGig = (gig: Gig) => {
  selectedShareGig.value = gig
  shareModalOpen.value = true
}

const onSocialPublished = (social: SocialBroadcastOutcome) => {
  showToast(`✓ ${social.message || 'Inlägget har publicerats på Facebook!'}`)
}

// ---------------- POSTER MODAL STATE ----------------
const posterModalOpen = ref(false)
const selectedPosterGig = ref<Gig | null>(null)

const openPosterModal = (gig: Gig) => {
  selectedPosterGig.value = gig
  posterModalOpen.value = true
}

const onPosterSaved = async (gigId: string, posterUrl: string, updatedAt?: string) => {
  await refreshGigs()
  if (selectedPosterGig.value && selectedPosterGig.value.id === gigId) {
    const fresh = (gigsData.value?.all || []).find((g) => g.id === gigId)
    selectedPosterGig.value = fresh || {
      ...selectedPosterGig.value,
      posterUrl,
      ...(updatedAt ? { updatedAt: new Date(updatedAt) } : {}),
    }
  }
  showToast('✓ Officiell affisch har sparats för giget!')
}

const onReloadPosterGig = (fresh: Gig) => {
  if (selectedPosterGig.value?.id === fresh.id) {
    selectedPosterGig.value = fresh
  }
}

const deleteGig = async (id: string) => {
  if (!confirm('Är du säker på att du vill ta bort detta gig?')) return
  await $fetch('/api/admin/gigs', {
    method: 'DELETE',
    body: { id },
  })
  await refreshGigs()
  showToast('✓ Giget raderades.')
}

// Gig Sorting
const gigSortKey = ref<'date' | 'venue' | 'city' | 'status'>('date')
const gigSortDir = ref<'asc' | 'desc'>('desc')

const toggleGigSort = (key: 'date' | 'venue' | 'city' | 'status') => {
  if (gigSortKey.value === key) {
    gigSortDir.value = gigSortDir.value === 'asc' ? 'desc' : 'asc'
  } else {
    gigSortKey.value = key
    gigSortDir.value = key === 'date' ? 'desc' : 'asc'
  }
}

const sortedGigs = computed(() => {
  const list = [...(gigsData.value?.all || [])]
  const dir = gigSortDir.value === 'asc' ? 1 : -1

  return list.sort((a, b) => {
    if (gigSortKey.value === 'date') {
      const timeA = new Date(a.date).getTime()
      const timeB = new Date(b.date).getTime()
      return (timeA - timeB) * dir
    }
    if (gigSortKey.value === 'venue') {
      return (a.venue || '').localeCompare(b.venue || '', 'sv') * dir
    }
    if (gigSortKey.value === 'city') {
      return (a.city || '').localeCompare(b.city || '', 'sv') * dir
    }
    if (gigSortKey.value === 'status') {
      return (a.status || '').localeCompare(b.status || '', 'sv') * dir
    }
    return 0
  })
})

const getGigStatusLabel = (status: string | null | undefined) => {
  switch (status) {
    case 'free':
      return 'Fri entré'
    case 'sold_out':
      return 'Utsålt'
    case 'completed':
      return 'Avklarat'
    case 'cancelled':
      return 'Inställt'
    case 'upcoming':
    default:
      return 'Kommande'
  }
}

const getGigStatusBadgeClass = (status: string | null | undefined) => {
  switch (status) {
    case 'free':
      return 'badge-accent font-bold'
    case 'sold_out':
      return 'badge-error font-bold text-white'
    case 'completed':
      return 'badge-ghost border border-base-content/25 text-base-content/75 font-bold'
    case 'cancelled':
      return 'badge-warning font-bold text-black'
    case 'upcoming':
    default:
      return 'badge-primary font-bold'
  }
}
</script>

<template>
  <div class="mx-auto max-w-7xl px-3 sm:px-6 pt-3 pb-10 lg:px-10 space-y-6 font-sans">

    <!-- CMS Tab Navigation -->
    <AdminNavBar :dirty="isGigDirty" @discard="editingGig = null" />

    <!-- GIGS MANAGER -->
    <div class="space-y-6">
      <div class="flex items-center justify-between">
        <div>
          <h2 class="font-heading text-xl sm:text-2xl text-primary font-bold">Hantera gig & spelningar <AdminHelpTooltip topic="gigs-poster-studio" class="ml-1 -translate-y-0.5" /></h2>
          <p class="text-xs text-base-content/70">Lägg till turnédatum, skapa spellista, uppdatera biljettlänkar och markera status.</p>
        </div>
        <button
          type="button"
          class="btn btn-primary btn-sm rounded-full font-bold px-5 cursor-pointer"
          title="Lägg till ett nytt gig med spelplats, datum, låtlista och biljettlänk"
          @click="openAddGig"
        >
          + Nytt gig
        </button>
      </div>

      <!-- Add/Edit Modal Form -->
      <div v-if="editingGig" class="stage-card p-6 sm:p-8 rounded-2xl border border-primary/40 space-y-4 shadow-2xl">
        <div class="flex items-center justify-between border-b border-primary/20 pb-3">
          <h3 class="font-heading text-xl text-primary font-bold">
            {{ editingGig === 'new' ? 'Lägg till nytt gig' : 'Redigera gig' }}
          </h3>
          <span v-if="isGigDirty" class="badge badge-warning badge-sm font-bold animate-pulse">
            ⚠️ Osparade ändringar
          </span>
        </div>

        <div
          v-if="gigConflictMessage"
          role="alert"
          class="p-3 rounded-xl bg-warning/15 border border-warning/40 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2"
        >
          <span class="font-semibold">⚠️ {{ gigConflictMessage }}</span>
          <button type="button" class="btn btn-xs btn-warning font-bold cursor-pointer shrink-0" @click="reloadConflictedGig">
            ↻ Ladda senaste versionen
          </button>
        </div>

        <div class="grid sm:grid-cols-2 gap-4 text-sm">
          <div>
            <label class="block text-xs font-bold text-secondary mb-1">Spelplats / lokal *</label>
            <input v-model="gigForm.venue" type="text" placeholder="T.ex. Kulturhuset Svängen" class="input input-bordered w-full bg-base-200 input-sm" >
          </div>
          <div>
            <label class="block text-xs font-bold text-secondary mb-1">Stad *</label>
            <input v-model="gigForm.city" type="text" placeholder="T.ex. Ängelholm" class="input input-bordered w-full bg-base-200 input-sm" >
          </div>
          <div>
            <label class="block text-xs font-bold text-secondary mb-1">Datum *</label>
            <input v-model="gigForm.date" type="date" class="input input-bordered w-full bg-base-200 input-sm" >
          </div>
          <div>
            <label class="block text-xs font-bold text-secondary mb-1">Tid</label>
            <input v-model="gigForm.time" type="time" class="input input-bordered w-full bg-base-200 input-sm" >
          </div>
          <div>
            <label class="block text-xs font-bold text-secondary mb-1">Biljettlänk (valfritt)</label>
            <input v-model="gigForm.ticketUrl" type="url" placeholder="https://billetto.se/..." class="input input-bordered w-full bg-base-200 input-sm" >
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="block text-xs font-bold text-secondary mb-1">Status</label>
              <select v-model="gigForm.status" class="select select-bordered w-full bg-base-200 select-sm">
                <option value="upcoming">Kommande</option>
                <option value="sold_out">Utsålt</option>
                <option value="completed">Avklarat</option>
                <option value="cancelled">Inställt</option>
              </select>
            </div>
            <div class="flex flex-col justify-end">
              <label class="flex items-center gap-2.5 p-2 rounded-lg bg-base-200 border border-primary/20 cursor-pointer h-8">
                <input v-model="gigForm.isFree" type="checkbox" class="toggle toggle-accent toggle-xs">
                <span class="text-xs font-bold text-accent">🎟️ Fri entré</span>
              </label>
            </div>
          </div>
          <div>
            <label class="block text-xs font-bold text-secondary mb-1">Anteckningar / mellansnack (svenska)</label>
            <textarea v-model="gigForm.notesSv" rows="2" placeholder="Dörrarna öppnar 18:30..." class="textarea textarea-bordered w-full bg-base-200 text-sm" />
          </div>
          <div>
            <div class="flex items-center justify-between mb-1">
              <label class="block text-xs font-bold text-secondary">Notes / promo info (English)</label>
              <button
                type="button"
                class="btn btn-ghost btn-xs text-primary hover:bg-primary/20 p-1 h-auto text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                :disabled="isFieldTranslating('gigNotesEn') || !gigForm.notesSv"
                title="Översätt anteckningar från svenska med AI"
                @click="translateField(gigForm.notesSv, (res) => gigForm.notesEn = res, 'gigNotesEn')"
              >
                <span v-if="isFieldTranslating('gigNotesEn')" class="loading loading-spinner loading-xs" />
                <span v-else>✨</span>
                <span>Översätt från svenska</span>
              </button>
            </div>
            <textarea v-model="gigForm.notesEn" rows="2" placeholder="Doors open 18:30..." class="textarea textarea-bordered w-full bg-base-200 text-sm" />
          </div>

          <!-- Per-Gig Setlist / Song List Manager -->
          <AdminGigSetlistEditor
            :tracks="gigForm.setlistTracks"
            :songs="songsData || []"
            @add-track="addGigSetlistTrack"
            @remove-track="removeGigSetlistTrack"
          />

          <!-- Per-Gig Connected Photos & Videos -->
          <AdminGigMediaPanel
            v-if="editingGig && editingGig !== 'new' && gigForm.id"
            :key="gigForm.id"
            :gig-id="gigForm.id"
            :gig-updated-at="editingGigExpectedUpdatedAt"
            :gig-venue="gigForm.venue || 'Spelning'"
            :gallery-categories="galleryCategoriesData || []"
            :video-categories="videoCategoriesData || []"
            @updated="onGigMediaUpdated"
          />
          <div
            v-else
            class="sm:col-span-2 p-3 rounded-xl bg-base-200/60 border border-primary/15 text-xs text-base-content/65"
          >
            🖼️ <strong>Bilder och videor:</strong> Spara spelningen först för att koppla galleribilder och YouTube-videor till den.
          </div>

          <!-- Social Sharing & Hashtags Toggle -->
          <div class="sm:col-span-2 p-4 bg-base-200/80 rounded-xl border border-primary/20 space-y-3">
            <div class="flex items-center justify-between">
              <div>
                <span class="font-bold text-xs text-primary flex items-center gap-1">
                  <span>📱</span> <span>Publicera automatiskt på Facebook & Instagram</span> <AdminHelpTooltip topic="gigs-social-share" />
                </span>
                <p class="text-[11px] text-base-content/60">
                  Skapar ett färdigt socialt inlägg i kön när du sparar giget.
                </p>
              </div>
              <input v-model="gigForm.postToSocials" type="checkbox" class="toggle toggle-primary toggle-sm" >
            </div>

            <!-- Hashtag Selector for this Gig Post -->
            <div v-if="gigForm.postToSocials" class="pt-2 border-t border-primary/10 space-y-2">
              <label class="block text-[11px] font-bold text-secondary">
                Välj hashtags för detta inlägg:
              </label>
              <div class="flex flex-wrap gap-1.5">
                <button
                  v-for="t in availableGigTags"
                  :key="t.id"
                  type="button"
                  class="btn btn-xs rounded-full cursor-pointer font-mono"
                  :class="selectedGigTags.includes(t.tag) ? 'btn-primary font-bold' : 'btn-ghost border border-base-content/20 text-base-content/70'"
                  @click="toggleGigTag(t.tag)"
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
                  {{ gigSocialPreview }}
                </p>
              </div>
            </div>
          </div>
        </div>

        <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 sm:gap-3 pt-3">
          <button
            type="button"
            class="btn btn-primary btn-sm rounded-full font-bold px-6 cursor-pointer w-full sm:w-auto"
            :disabled="isSavingGig"
            @click="saveGig"
          >
            <span v-if="isSavingGig" class="loading loading-spinner loading-xs mr-1" />
            <span>{{ isSavingGig ? 'Sparar...' : 'Spara gig' }}</span>
          </button>
          <button
            type="button"
            class="btn btn-ghost btn-sm rounded-full cursor-pointer w-full sm:w-auto"
            :disabled="isSavingGig"
            @click="editingGig = null"
          >
            Avbryt
          </button>
        </div>
      </div>

      <!-- Gigs Mobile Cards View (md:hidden: inga avklippta kolumner eller horisontell scroll) -->
      <div class="block md:hidden space-y-3">
        <!-- Mobile Sort & Count Bar -->
        <div class="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl bg-base-200/90 border border-primary/20 text-xs font-semibold">
          <div class="flex items-center gap-1.5 text-primary">
            <span>🗓️</span>
            <span class="font-bold">{{ sortedGigs.length }} gig</span>
          </div>

          <div class="flex items-center gap-1.5">
            <span class="text-[10px] uppercase font-mono text-secondary font-bold">Sortera:</span>
            <select
              :value="gigSortKey"
              class="select select-bordered select-xs bg-base-100 text-xs font-semibold rounded-lg"
              @change="toggleGigSort(($event.target as HTMLSelectElement).value as any)"
            >
              <option value="date">Datum</option>
              <option value="venue">Spelplats</option>
              <option value="city">Stad</option>
              <option value="status">Status</option>
            </select>
            <button
              type="button"
              class="btn btn-ghost btn-xs btn-square font-mono text-xs border border-primary/20"
              :title="gigSortDir === 'desc' ? 'Senaste först' : 'Äldsta först'"
              @click="gigSortDir = gigSortDir === 'desc' ? 'asc' : 'desc'"
            >
              {{ gigSortDir === 'desc' ? '↓' : '↑' }}
            </button>
          </div>
        </div>

        <!-- Gig Mobile Cards -->
        <div
          v-for="gig in sortedGigs"
          :key="gig.id"
          class="stage-card p-4 rounded-2xl border border-primary/25 space-y-3 shadow-xs bg-base-100"
          :class="editingGig === gig.id ? 'border-primary ring-2 ring-primary/40' : ''"
        >
          <!-- Top Row: Venue + Status Badge -->
          <div class="flex items-start justify-between gap-2">
            <div>
              <h3 class="font-heading text-base font-bold text-primary leading-tight">
                {{ gig.venue }}
              </h3>
              <p class="text-xs text-base-content/70 mt-0.5">
                📍 {{ gig.city }}
              </p>
            </div>
            <div class="flex flex-wrap items-center justify-end gap-1 shrink-0">
              <span
                class="badge badge-sm uppercase text-[9px]"
                :class="getGigStatusBadgeClass(gig.status)"
              >
                {{ getGigStatusLabel(gig.status) }}
              </span>
              <span
                v-if="gig.isFree || gig.status === 'free'"
                class="badge badge-sm badge-accent font-bold uppercase text-[9px]"
              >
                Fri entré
              </span>
            </div>
          </div>

          <!-- Date & Time Row -->
          <div class="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-base-content/80 pt-1 border-t border-primary/10">
            <div class="flex items-center gap-2">
              <span>🗓️</span>
              <span>{{ new Date(gig.date).toLocaleDateString('sv-SE', { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }) }}</span>
              <span class="text-base-content/60">kl {{ new Date(gig.date).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' }) }}</span>
            </div>
            <div v-if="(gig.photoCount || 0) > 0 || (gig.videoCount || 0) > 0" class="flex items-center gap-1.5 text-[10px]">
              <span v-if="(gig.photoCount || 0) > 0" class="badge badge-xs badge-primary/20 text-primary">📷 {{ gig.photoCount }}</span>
              <span v-if="(gig.videoCount || 0) > 0" class="badge badge-xs badge-secondary/20 text-secondary">🎬 {{ gig.videoCount }}</span>
            </div>
          </div>

          <!-- Actions Row -->
          <div class="grid grid-cols-4 gap-1.5 pt-1 border-t border-primary/10">
            <button
              type="button"
              class="btn btn-xs btn-outline btn-secondary rounded-xl font-bold flex items-center justify-center gap-1 py-1.5 h-auto cursor-pointer"
              title="Dela giget till Facebook & Sociala medier"
              @click="openShareGig(gig)"
            >
              <span>📱</span>
              <span>Dela</span>
            </button>
            <button
              type="button"
              class="btn btn-xs btn-outline btn-accent rounded-xl font-bold flex items-center justify-center gap-1 py-1.5 h-auto cursor-pointer"
              title="Skapa vintage konsertaffisch"
              @click="openPosterModal(gig)"
            >
              <span>🎨</span>
              <span>Affisch</span>
            </button>
            <button
              type="button"
              class="btn btn-xs btn-outline btn-primary rounded-xl font-bold flex items-center justify-center gap-1 py-1.5 h-auto cursor-pointer"
              @click="openEditGig(gig)"
            >
              <span>✏️</span>
              <span>Redigera</span>
            </button>
            <button
              type="button"
              class="btn btn-xs btn-outline btn-error rounded-xl font-bold flex items-center justify-center gap-1 py-1.5 h-auto cursor-pointer"
              @click="deleteGig(gig.id)"
            >
              <span>🗑️</span>
              <span>Ta bort</span>
            </button>
          </div>
        </div>
      </div>

      <!-- Gigs List Table with Interactive Sorting (Desktop & Tablet: hidden md:block) -->
      <div class="hidden md:block overflow-x-auto rounded-2xl border border-primary/20 stage-card">
        <table class="table table-zebra w-full text-xs">
          <thead>
            <tr class="text-secondary font-bold uppercase text-[10px] tracking-wider border-b border-primary/20">
              <!-- DATUM -->
              <th>
                <button
                  type="button"
                  class="group inline-flex items-center gap-1.5 font-bold uppercase text-[10px] tracking-wider transition-all cursor-pointer py-1 px-1.5 rounded"
                  :class="gigSortKey === 'date' ? 'text-primary font-black bg-primary/10 border-b-2 border-primary' : 'text-secondary hover:text-primary hover:bg-base-300/60'"
                  @click="toggleGigSort('date')"
                >
                  <span>Datum</span>
                  <span
                    class="tooltip tooltip-bottom inline-flex items-center"
                    :data-tip="gigSortKey === 'date' ? (gigSortDir === 'desc' ? 'Senaste datum först (Klicka för äldsta)' : 'Äldsta datum först (Klicka för senaste)') : 'Klicka för att sortera efter datum'"
                  >
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      xmlns="http://www.w3.org/2000/svg"
                      class="transition-transform duration-300"
                      :class="[
                        gigSortKey === 'date'
                          ? (gigSortDir === 'desc' ? 'rotate-180 text-primary drop-shadow-[0_0_5px_rgba(226,189,114,0.8)] opacity-100' : 'rotate-0 text-primary drop-shadow-[0_0_5px_rgba(226,189,114,0.8)] opacity-100')
                          : 'opacity-30 group-hover:opacity-80 rotate-0 text-base-content'
                      ]"
                    >
                      <path d="M12 2C6.5 2 3 5.5 3 10C3 16 10 21.5 12 22.5C14 21.5 21 16 21 10C21 5.5 17.5 2 12 2Z" fill="currentColor" />
                    </svg>
                  </span>
                </button>
              </th>

              <!-- SPELPLATS -->
              <th>
                <button
                  type="button"
                  class="group inline-flex items-center gap-1.5 font-bold uppercase text-[10px] tracking-wider transition-all cursor-pointer py-1 px-1.5 rounded"
                  :class="gigSortKey === 'venue' ? 'text-primary font-black bg-primary/10 border-b-2 border-primary' : 'text-secondary hover:text-primary hover:bg-base-300/60'"
                  @click="toggleGigSort('venue')"
                >
                  <span>Spelplats</span>
                  <span
                    class="tooltip tooltip-bottom inline-flex items-center"
                    :data-tip="gigSortKey === 'venue' ? (gigSortDir === 'asc' ? 'Sorterat A till Ö' : 'Sorterat Ö till A') : 'Klicka för att sortera efter spelplats'"
                  >
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      xmlns="http://www.w3.org/2000/svg"
                      class="transition-transform duration-300"
                      :class="[
                        gigSortKey === 'venue'
                          ? (gigSortDir === 'asc' ? 'rotate-0 text-primary drop-shadow-[0_0_5px_rgba(226,189,114,0.8)] opacity-100' : 'rotate-180 text-primary drop-shadow-[0_0_5px_rgba(226,189,114,0.8)] opacity-100')
                          : 'opacity-30 group-hover:opacity-80 rotate-0 text-base-content'
                      ]"
                    >
                      <path d="M12 2C6.5 2 3 5.5 3 10C3 16 10 21.5 12 22.5C14 21.5 21 16 21 10C21 5.5 17.5 2 12 2Z" fill="currentColor" />
                    </svg>
                  </span>
                </button>
              </th>

              <!-- STAD -->
              <th>
                <button
                  type="button"
                  class="group inline-flex items-center gap-1.5 font-bold uppercase text-[10px] tracking-wider transition-all cursor-pointer py-1 px-1.5 rounded"
                  :class="gigSortKey === 'city' ? 'text-primary font-black bg-primary/10 border-b-2 border-primary' : 'text-secondary hover:text-primary hover:bg-base-300/60'"
                  @click="toggleGigSort('city')"
                >
                  <span>Stad</span>
                  <span
                    class="tooltip tooltip-bottom inline-flex items-center"
                    :data-tip="gigSortKey === 'city' ? (gigSortDir === 'asc' ? 'Sorterat A till Ö' : 'Sorterat Ö till A') : 'Klicka för att sortera efter stad'"
                  >
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      xmlns="http://www.w3.org/2000/svg"
                      class="transition-transform duration-300"
                      :class="[
                        gigSortKey === 'city'
                          ? (gigSortDir === 'asc' ? 'rotate-0 text-primary drop-shadow-[0_0_5px_rgba(226,189,114,0.8)] opacity-100' : 'rotate-180 text-primary drop-shadow-[0_0_5px_rgba(226,189,114,0.8)] opacity-100')
                          : 'opacity-30 group-hover:opacity-80 rotate-0 text-base-content'
                      ]"
                    >
                      <path d="M12 2C6.5 2 3 5.5 3 10C3 16 10 21.5 12 22.5C14 21.5 21 16 21 10C21 5.5 17.5 2 12 2Z" fill="currentColor" />
                    </svg>
                  </span>
                </button>
              </th>

              <!-- STATUS -->
              <th>
                <button
                  type="button"
                  class="group inline-flex items-center gap-1.5 font-bold uppercase text-[10px] tracking-wider transition-all cursor-pointer py-1 px-1.5 rounded"
                  :class="gigSortKey === 'status' ? 'text-primary font-black bg-primary/10 border-b-2 border-primary' : 'text-secondary hover:text-primary hover:bg-base-300/60'"
                  @click="toggleGigSort('status')"
                >
                  <span>Status</span>
                  <span
                    class="tooltip tooltip-bottom inline-flex items-center"
                    :data-tip="gigSortKey === 'status' ? (gigSortDir === 'asc' ? 'Sorterat A till Ö' : 'Sorterat Ö till A') : 'Klicka för att sortera efter status'"
                  >
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      xmlns="http://www.w3.org/2000/svg"
                      class="transition-transform duration-300"
                      :class="[
                        gigSortKey === 'status'
                          ? (gigSortDir === 'asc' ? 'rotate-0 text-primary drop-shadow-[0_0_5px_rgba(226,189,114,0.8)] opacity-100' : 'rotate-180 text-primary drop-shadow-[0_0_5px_rgba(226,189,114,0.8)] opacity-100')
                          : 'opacity-30 group-hover:opacity-80 rotate-0 text-base-content'
                      ]"
                    >
                      <path d="M12 2C6.5 2 3 5.5 3 10C3 16 10 21.5 12 22.5C14 21.5 21 16 21 10C21 5.5 17.5 2 12 2Z" fill="currentColor" />
                    </svg>
                  </span>
                </button>
              </th>

              <th>Biljettlänk</th>
              <th class="text-right">Åtgärder</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="gig in sortedGigs" :key="gig.id" :class="editingGig === gig.id ? 'bg-primary/10 border-l-4 border-primary' : ''">
              <td class="font-mono text-[11px] whitespace-nowrap">
                {{ new Date(gig.date).toLocaleDateString('sv-SE', { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }) }}
                <span class="text-base-content/60 ml-1">kl {{ new Date(gig.date).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' }) }}</span>
              </td>
              <td class="font-bold text-primary">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span>{{ gig.venue }}</span>
                  <span
                    v-if="gig.posterUrl"
                    class="badge badge-xs bg-amber-500/15 border border-amber-500/40 text-amber-500 font-mono text-[9px] font-bold"
                    title="Officiell affisch finns sparad"
                  >
                    🖼️ Affisch
                  </span>
                </div>
              </td>
              <td>{{ gig.city }}</td>
              <td>
                <div class="flex flex-wrap items-center gap-1">
                  <span
                    class="badge badge-xs uppercase text-[9px]"
                    :class="getGigStatusBadgeClass(gig.status)"
                  >
                    {{ getGigStatusLabel(gig.status) }}
                  </span>
                  <span
                    v-if="gig.isFree || gig.status === 'free'"
                    class="badge badge-xs badge-accent font-bold uppercase text-[9px]"
                  >
                    Fri entré
                  </span>
                </div>
              </td>
              <td class="text-right whitespace-nowrap">
                <div class="inline-flex items-center justify-end gap-2">
                  <button
                    type="button"
                    class="btn btn-xs btn-outline btn-secondary rounded cursor-pointer inline-flex items-center justify-center gap-1.5 font-sans"
                    title="Dela giget till Facebook & Sociala medier"
                    @click="openShareGig(gig)"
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
                    class="btn btn-xs btn-outline btn-accent rounded cursor-pointer inline-flex items-center justify-center gap-1 font-sans"
                    title="Skapa vintage konsertaffisch för utskrift & sociala medier"
                    @click="openPosterModal(gig)"
                  >
                    <span>🎨</span>
                    <span>Affisch</span>
                  </button>
                  <button
                    type="button"
                    class="btn btn-xs btn-outline btn-primary rounded cursor-pointer inline-flex items-center justify-center font-sans"
                    @click="openEditGig(gig)"
                  >
                    Redigera
                  </button>
                  <button
                    type="button"
                    class="btn btn-xs btn-outline btn-error rounded cursor-pointer inline-flex items-center justify-center font-sans"
                    @click="deleteGig(gig.id)"
                  >
                    Ta bort
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- SOCIAL SHARE MODAL -->
    <AdminSocialShareModal
      v-model="shareModalOpen"
      type="gig"
      :item="selectedShareGig"
      @published="onSocialPublished"
    />

    <!-- VINTAGE GIG POSTER MODAL -->
    <GigPosterModal
      v-model="posterModalOpen"
      :gig="selectedPosterGig"
      @poster-saved="onPosterSaved"
      @reload-gig="onReloadPosterGig"
    />
  </div>
</template>
