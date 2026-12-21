<script setup lang="ts">
import type { Song } from '~/types'
import { createLatestSelectionGuard } from '~/utils/async-selection-guard'
import {
  isTemporaryPreviewUrl,
  revokePendingMediaDraft,
  type PendingMediaDraft,
} from '~/utils/pending-media'

definePageMeta({
  layout: 'admin',
  middleware: 'admin-auth',
})

useSeoMeta({
  title: 'Låtskatt & Jukebox | Det 7:e Gunget Admin',
})

const { showToast } = useAdminToast()

interface AdminHashtag {
  id: string
  tag: string
  category?: string | null
  isActive?: boolean | number | null
}

interface SongStatEntry {
  songId?: string | null
  title?: string | null
  count?: number
  gigs?: Array<{ id: string; venue: string; city: string; date: string | number }>
}

const { data: songsData, refresh: refreshSongs } = await useFetch<Song[]>('/api/songs', {
  default: () => [],
  headers: { 'Cache-Control': 'no-cache' },
})
const { data: hashtagsData } = await useFetch<AdminHashtag[]>('/api/admin/hashtags', { default: () => [] })
const { data: songsStatsData } = await useFetch<{ stats: SongStatEntry[]; lookupById: Record<string, number>; lookupByTitle: Record<string, number> }>('/api/admin/songs/stats')
const { data: galleryItemsData } = await useFetch<Array<{ id: string; mediaUrl: string; captionSv?: string; category?: string; epkTitleSv?: string }>>('/api/gallery', {
  default: () => [],
})
const availableGalleryPhotos = computed(() => {
  return (galleryItemsData.value || []).filter((item) => (item.category === 'photo' || !item.category) && item.mediaUrl)
})

const { isUploading, uploadProgress, uploadAdminFile, resetUploadOperation } = useAdminUpload('admin-songs')
const { translateField, isFieldTranslating } = useTranslation()
const audioUploadGuard = createLatestSelectionGuard()

const uploadFile = async (event: Event, targetCallback: (url: string) => void) => {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || isSavingSong.value) return

  const sessionAtStart = activeFormSessionId
  await audioUploadGuard.runLatest(
    async (token) => {
      showToast(`⏳ Laddar upp ${file.name}...`)
      return await uploadAdminFile(file, {
        contextKey: `admin-song-audio-${songForm.id || 'new'}`,
        onProgress: (p) => {
          if (token.isCurrent() && sessionAtStart === activeFormSessionId && p > 0 && p < 100) {
            showToast(`⏳ Laddar upp ${file.name} (${p}%)...`)
          }
        },
      })
    },
    {
      onCommit: (url) => {
        if (sessionAtStart !== activeFormSessionId || editingSong.value === null) return
        targetCallback(url)
        showToast('✓ Filen har laddats upp!')
      },
      onError: (err) => {
        if (sessionAtStart !== activeFormSessionId || editingSong.value === null) return
        console.error('[Upload Failed]:', err)
        const msg = err instanceof Error ? err.message : 'Kunde inte ladda upp filen'
        showToast(`⚠️ Uppladdning misslyckades: ${msg}`)
      },
    },
  )
}

// ---------------- HASHTAG SELECTION FOR SONGS ----------------
const allHashtags = computed<AdminHashtag[]>(() => (Array.isArray(hashtagsData.value) ? hashtagsData.value : []))

const tagHasCategory = (tag: AdminHashtag, cat: string) => {
  if (!tag || !tag.category) return false
  if (tag.category === 'all') return true
  return tag.category.split(',').map((s: string) => s.trim()).includes(cat)
}

const selectedSongTags = ref<string[]>([])
const availableSongTags = computed(() => {
  return allHashtags.value.filter((t) => t.isActive && tagHasCategory(t, 'song'))
})

const toggleSongTag = (tag: string) => {
  if (selectedSongTags.value.includes(tag)) {
    selectedSongTags.value = selectedSongTags.value.filter((t) => t !== tag)
  } else {
    selectedSongTags.value.push(tag)
  }
}

const songSocialPreview = computed(() => {
  const title = songForm.title.trim() || 'Ny låt'
  const isOriginal = songForm.isOriginal
  const artist = isOriginal ? 'Originalkomposition av Det 7:e Gunget' : `Cover av ${songForm.originalArtist || 'Klassiker'}`
  const tags = selectedSongTags.value.join(' ')
  return `🎵 NY LÅT I JUKEBOXEN!\n\n"${title}" (${artist})\n\nLyssna direkt i retro-jukeboxen på webbplatsen! 🎸✨\n\nhttps://www.det7egunget.se/music\n\n${tags}`
})

// ---------------- SONGS CRUD ----------------
const editingSong = ref<string | null>(null)
const editingSongExpectedUpdatedAt = ref<string | null>(null)
const isSavingSong = ref(false)
const saveConflictMessage = ref<string | null>(null)
const saveErrorMessage = ref<string | null>(null)
const pendingCoverDraft = ref<PendingMediaDraft | null>(null)
const showLibraryPicker = ref(false)

const onLibraryCoverSelected = (image: { url: string; name: string }) => {
  clearPendingCoverDraft()
  resetUploadOperation('song-cover')
  songForm.coverImage = image.url
  showToast(`✓ Bild vald från mediebiblioteket (${image.name}). Spara låten för att verkställa.`)
}
const initialCoverLocalFile = ref<File | null>(null)
let activeFormSessionId = 0

const songForm = reactive({
  id: '',
  title: '',
  isOriginal: false,
  originalArtist: '',
  lyricsBy: '',
  musicBy: '',
  embedProvider: 'spotify',
  embedUrl: '',
  audioUrl: '',
  coverImage: '',
  duration: '',
  lyrics: '',
  lyricsEn: '',
  chords: '',
  releasedAt: '',
  postToSocials: false,
})

const stockholmToday = useStockholmToday()
const formReleaseStatus = computed(() =>
  getNewReleaseStatus({ releasedAt: songForm.releasedAt || null }, stockholmToday.value),
)

const clearPendingCoverDraft = () => {
  if (pendingCoverDraft.value) {
    revokePendingMediaDraft(pendingCoverDraft.value)
    pendingCoverDraft.value = null
  }
  initialCoverLocalFile.value = null
  saveConflictMessage.value = null
  saveErrorMessage.value = null
}

const displayedCoverPreviewUrl = computed(() => {
  return pendingCoverDraft.value?.objectUrl || songForm.coverImage
})

const { isDirty: isSongDirty, markClean: markSongClean } = useFormDirty(
  () => ({
    ...songForm,
    pendingCoverDraftId: pendingCoverDraft.value?.draftId || '',
  }),
  computed(() => editingSong.value !== null),
)

onBeforeUnmount(() => {
  audioUploadGuard.dispose()
  resetUploadOperation()
  clearPendingCoverDraft()
})

const cancelEditSong = () => {
  if (isSavingSong.value) return
  audioUploadGuard.invalidate()
  resetUploadOperation()
  clearPendingCoverDraft()
  activeFormSessionId += 1
  editingSongExpectedUpdatedAt.value = null
  editingSong.value = null
}

const openAddSong = () => {
  if (isSavingSong.value) return
  if (isSongDirty.value) {
    const ok = confirm('⚠️ Du har osparade ändringar i låtformuläret.\n\nVill du avbryta och skapa en ny låt istället?')
    if (!ok) return
  }
  audioUploadGuard.invalidate()
  resetUploadOperation()
  clearPendingCoverDraft()
  activeFormSessionId += 1
  editingSongExpectedUpdatedAt.value = null
  songForm.id = ''
  songForm.title = ''
  songForm.isOriginal = true
  songForm.originalArtist = ''
  songForm.lyricsBy = ''
  songForm.musicBy = ''
  songForm.embedProvider = 'spotify'
  songForm.embedUrl = ''
  songForm.audioUrl = ''
  songForm.coverImage = ''
  songForm.duration = ''
  songForm.lyrics = ''
  songForm.lyricsEn = ''
  songForm.chords = ''
  songForm.releasedAt = ''
  songForm.postToSocials = false
  selectedSongTags.value = availableSongTags.value.map((t) => t.tag)
  markSongClean()
  editingSong.value = 'new'
  nextTick(() => {
    if (import.meta.client) {
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  })
}

const openEditSong = (s: Song) => {
  if (isSavingSong.value) return
  if (isSongDirty.value && editingSong.value !== s.id) {
    const ok = confirm('⚠️ Du har osparade ändringar i låtformuläret.\n\nVill du avbryta och redigera denna låt istället?')
    if (!ok) return
  }
  audioUploadGuard.invalidate()
  resetUploadOperation()
  clearPendingCoverDraft()
  activeFormSessionId += 1
  editingSongExpectedUpdatedAt.value = s.updatedAt ? new Date(s.updatedAt).toISOString() : null
  songForm.id = s.id
  songForm.title = s.title
  songForm.isOriginal = !!s.isOriginal
  songForm.originalArtist = s.originalArtist || ''
  songForm.lyricsBy = s.lyricsBy || ''
  songForm.musicBy = s.musicBy || ''
  songForm.embedProvider = s.embedProvider || 'spotify'
  songForm.embedUrl = s.embedUrl || ''
  songForm.audioUrl = s.audioUrl || ''
  songForm.coverImage = s.coverImage || ''
  songForm.duration = s.duration ? String(s.duration) : ''
  songForm.lyrics = s.lyrics || ''
  songForm.lyricsEn = s.lyricsEn || ''
  songForm.chords = s.chords || ''
  songForm.releasedAt = s.releasedAt || ''
  songForm.postToSocials = false
  selectedSongTags.value = availableSongTags.value.map((t) => t.tag)
  markSongClean()
  editingSong.value = s.id
  nextTick(() => {
    if (import.meta.client) {
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  })
}

const reloadConflictedSong = async () => {
  const currentId = songForm.id
  const session = activeFormSessionId
  await refreshSongs()
  if (session !== activeFormSessionId || isSavingSong.value) return
  const latest = (songsData.value || []).find((s: Song) => s.id === currentId)
  if (latest) {
    audioUploadGuard.invalidate()
    clearPendingCoverDraft()
    editingSongExpectedUpdatedAt.value = latest.updatedAt ? new Date(latest.updatedAt).toISOString() : null
    songForm.title = latest.title
    songForm.isOriginal = !!latest.isOriginal
    songForm.originalArtist = latest.originalArtist || ''
    songForm.lyricsBy = latest.lyricsBy || ''
    songForm.musicBy = latest.musicBy || ''
    songForm.embedProvider = latest.embedProvider || 'spotify'
    songForm.embedUrl = latest.embedUrl || ''
    songForm.audioUrl = latest.audioUrl || ''
    songForm.coverImage = latest.coverImage || ''
    songForm.duration = latest.duration ? String(latest.duration) : ''
    songForm.lyrics = latest.lyrics || ''
    songForm.lyricsEn = latest.lyricsEn || ''
    songForm.chords = latest.chords || ''
    songForm.releasedAt = latest.releasedAt || ''
    markSongClean()
    showToast('✓ Senaste versionen av låten har laddats in.')
  }
}

const saveSong = async () => {
  if (isSavingSong.value || isUploading.value) return

  // 1. Validate form BEFORE any media upload (invalid form must create ZERO uploads)
  if (!songForm.title.trim()) {
    saveErrorMessage.value = 'Vänligen ange en låttitel.'
    showToast('⚠️ Vänligen ange en låttitel!')
    return
  }
  if (!songForm.embedUrl.trim() && !songForm.audioUrl.trim()) {
    saveErrorMessage.value = 'Ange en ljudfil eller en extern länk innan du sparar.'
    showToast('⚠️ Låttitel samt antingen en ljudfil eller en extern länk krävs.')
    return
  }
  if (songForm.coverImage && isTemporaryPreviewUrl(songForm.coverImage)) {
    saveErrorMessage.value = 'Tillfälliga förhandsvisningslänkar kan inte sparas direkt.'
    showToast('⚠️ Tillfälliga förhandsvisningslänkar kan inte sparas direkt.')
    return
  }

  saveConflictMessage.value = null
  saveErrorMessage.value = null
  isSavingSong.value = true
  const sessionAtSave = activeFormSessionId

  try {
    let finalCoverUrl = songForm.coverImage

    // 2. Persist pending artwork ONCE at explicit save time (reusing cached URL on DB-failure retry)
    if (pendingCoverDraft.value) {
      if (pendingCoverDraft.value.uploadedPermanentUrl) {
        finalCoverUrl = pendingCoverDraft.value.uploadedPermanentUrl
      } else {
        try {
          const draft = pendingCoverDraft.value
          const file = new File([draft.blob], draft.filename, { type: draft.contentType })
          const uploadedUrl = await uploadAdminFile(file, {
            uploadOperationId: draft.uploadOperationId,
            contextKey: 'admin-song-cover',
            onOperationIdChange: (nextId) => {
              draft.uploadOperationId = nextId || undefined
            },
          })
          if (sessionAtSave !== activeFormSessionId) return
          draft.uploadedPermanentUrl = uploadedUrl
          finalCoverUrl = uploadedUrl
        } catch (uploadErr: unknown) {
          if (isUploadCancelledError(uploadErr)) {
            showToast('Sparandet avbröts. Dina ändringar finns kvar.')
            return
          }
          const msg = uploadErr instanceof Error ? uploadErr.message : 'Bilden kunde inte sparas. Dina ändringar finns kvar.'
          saveErrorMessage.value = `Bilden kunde inte sparas. Dina ändringar finns kvar. (${msg})`
          showToast('⚠️ Bilden kunde inte sparas. Dina ändringar finns kvar.')
          return
        }
      }
    }

    // 3. Submit validated database update with optimistic concurrency check
    const res = await $fetch<{
      success: boolean
      id: string
      updatedAt?: string
      social?: { success?: boolean; message?: string }
    }>('/api/admin/songs', {
      method: 'POST',
      body: {
        id: songForm.id || undefined,
        expectedUpdatedAt: songForm.id ? editingSongExpectedUpdatedAt.value : undefined,
        title: songForm.title.trim(),
        isOriginal: songForm.isOriginal,
        originalArtist: songForm.isOriginal ? null : songForm.originalArtist,
        lyricsBy: songForm.lyricsBy,
        musicBy: songForm.musicBy,
        embedProvider: songForm.embedProvider,
        embedUrl: songForm.embedUrl.trim(),
        audioUrl: songForm.audioUrl.trim(),
        coverImage: finalCoverUrl,
        duration: songForm.duration ? parseInt(songForm.duration, 10) : null,
        lyrics: songForm.lyrics,
        lyricsEn: songForm.lyricsEn,
        chords: songForm.chords,
        releasedAt: songForm.releasedAt || null,
        postToSocials: songForm.postToSocials,
        hashtags: selectedSongTags.value,
      },
    })

    if (sessionAtSave !== activeFormSessionId) return

    songForm.coverImage = finalCoverUrl
    clearPendingCoverDraft()
    editingSongExpectedUpdatedAt.value = null
    editingSong.value = null
    isSavingSong.value = false
    await refreshSongs()
    if (sessionAtSave !== activeFormSessionId) return
    if (res.social) {
      if (res.social.success) {
        showToast(`✓ Låten sparades! 📱 ${res.social.message}`)
      } else {
        showToast(`⚠️ Låten sparades lokalt, men social publicering misslyckades: ${res.social.message}`)
      }
    } else {
      showToast('✓ Låten har sparats!')
    }
  } catch (err: unknown) {
    if (sessionAtSave !== activeFormSessionId) return
    const errObj = err as { statusCode?: number; status?: number; data?: { statusCode?: number; message?: string; data?: { code?: string } }; message?: string }
    const statusCode = errObj?.statusCode || errObj?.status || errObj?.data?.statusCode
    const msg = errObj?.data?.message || errObj?.message || 'Kunde inte spara låten. Dina ändringar finns kvar.'

    if (statusCode === 409 || errObj?.data?.data?.code === 'CONFLICT') {
      saveConflictMessage.value = msg
      showToast(`⚠️ ${msg}`)
    } else {
      saveErrorMessage.value = msg
      showToast(`⚠️ ${msg}`)
    }
  } finally {
    if (sessionAtSave === activeFormSessionId) {
      isSavingSong.value = false
    }
  }
}

// ---------------- SOCIAL SHARE MODAL ----------------
const shareModalOpen = ref(false)
const selectedShareSong = ref<Song | null>(null)

const openShareSong = (song: Song) => {
  selectedShareSong.value = song
  shareModalOpen.value = true
}

const onSocialPublished = (social: { message?: string }) => {
  showToast(`✓ ${social.message || 'Låten har publicerats på Facebook!'}`)
}

const deleteSong = async (id: string) => {
  if (!confirm('Är du säker på att du vill ta bort denna låt?')) return
  await $fetch('/api/admin/songs', {
    method: 'DELETE',
    body: { id },
  })
  await refreshSongs()
  showToast('✓ Låten togs bort.')
}

// ---------------- COVER STUDIO (7"-SINGEL ARTWORK) ----------------
const showAiCoverModal = ref(false)

const openAiCoverGenerator = (localFile?: File | null) => {
  if (isSavingSong.value) return
  initialCoverLocalFile.value = localFile || null
  showAiCoverModal.value = true
}

const handleCoverPhotoUpload = (event: Event) => {
  const input = event.target as HTMLInputElement
  if (!input.files || input.files.length === 0) return
  const file = input.files[0]
  input.value = ''
  if (!file) return

  // Zero premature upload: pass the local File directly to Cover Studio for browser-side preview
  openAiCoverGenerator(file)
}

const onCoverStudioDraftApplied = (draft: PendingMediaDraft) => {
  if (isSavingSong.value || editingSong.value === null) {
    revokePendingMediaDraft(draft)
    return
  }
  if (pendingCoverDraft.value && pendingCoverDraft.value.draftId !== draft.draftId) {
    revokePendingMediaDraft(pendingCoverDraft.value)
  }
  pendingCoverDraft.value = draft
  initialCoverLocalFile.value = null
  saveErrorMessage.value = null
}

const onManualCoverUrlInput = () => {
  if (isSavingSong.value) return
  if (pendingCoverDraft.value) {
    revokePendingMediaDraft(pendingCoverDraft.value)
    pendingCoverDraft.value = null
  }
}

// ---------------- COVER PREVIEW MODAL ----------------
const previewCoverModal = ref<{ id?: string; title: string; coverImage: string; isOriginal: boolean; originalArtist?: string | null; audioUrl?: string | null } | null>(null)

const openCoverPreview = (song: Song) => {
  previewCoverModal.value = {
    id: song.id,
    title: song.title,
    coverImage: song.coverImage || '',
    isOriginal: !!song.isOriginal,
    originalArtist: song.originalArtist,
    audioUrl: song.audioUrl,
  }
}

const handleCoverClick = (song: Song) => {
  if (hasSongCover(song)) {
    openCoverPreview(song)
  } else {
    // Song lacks cover: open edit form for this song and directly launch Cover Studio!
    openEditSong(song)
    openAiCoverGenerator()
  }
}

const openCoverStudioForPreviewSong = () => {
  if (!previewCoverModal.value) return
  const list = songsData.value || []
  const s = list.find((x: Song) => x.id === previewCoverModal.value?.id || x.title === previewCoverModal.value?.title)
  previewCoverModal.value = null
  if (s) {
    openEditSong(s)
  }
  openAiCoverGenerator()
}

const hasSongCover = (song: Song): boolean => {
  return !!(song.coverImage && song.coverImage.trim().length > 0)
}

// ---------------- TAP-TO-SYNC LYRICS MODAL ----------------
const showTapToSyncModal = ref(false)
const isAiSyncingLyrics = ref(false)

const openTapToSync = () => {
  if (!songForm.lyrics || !songForm.lyrics.trim()) {
    showToast('⚠️ Fyll i eller klistra in låttexten först!')
    return
  }
  showTapToSyncModal.value = true
}

const onTapSyncApplied = (syncedLyrics: string) => {
  songForm.lyrics = syncedLyrics
  showToast('✓ Synkad text sparades till formuläret! Kom ihåg att klicka på Spara för låten.')
}

const previousLyricsBackup = ref<string>('')

const restoreOriginalLyrics = () => {
  if (previousLyricsBackup.value) {
    songForm.lyrics = previousLyricsBackup.value
    previousLyricsBackup.value = ''
    showToast('✓ Din klistrade originaltext har återställts!')
  }
}

const syncLyricsWithAi = async () => {
  if (!songForm.lyrics || !songForm.lyrics.trim()) {
    showToast('⚠️ Fyll i texten som ska synkas först!')
    return
  }
  // Spara alltid en säkerhetskopia av den klistrade texten innan AI-bearbetning
  previousLyricsBackup.value = songForm.lyrics
  isAiSyncingLyrics.value = true
  try {
    showToast('⏳ AI synkroniserar hela texten...')
    const res = await $fetch<{
      success: boolean
      syncedLyrics: string
      audioAnalyzed: boolean
      wasAppended?: boolean
      originalCount?: number
      syncedCount?: number
    }>('/api/admin/songs/sync-lyrics-ai', {
      method: 'POST',
      body: {
        title: songForm.title,
        audioUrl: songForm.audioUrl,
        lyrics: songForm.lyrics,
        duration: songForm.duration ? parseInt(songForm.duration, 10) : undefined,
      },
    })
    if (res.syncedLyrics) {
      songForm.lyrics = res.syncedLyrics
      if (res.wasAppended) {
        showToast('✓ AI synkade texten och säkerställde att 100% av dina rader bevarades!')
      } else if (res.audioAnalyzed) {
        showToast('✓ Hela texten synkades direkt mot ljudfilen med AI!')
      } else {
        showToast('✓ Hela texten strukturerades med AI-tidsstämplar!')
      }
    }
  } catch (err: unknown) {
    const errorObj = err as { data?: { message?: string }; message?: string }
    const msg = errorObj?.data?.message || errorObj?.message || 'AI-synkning misslyckades'
    showToast(`⚠️ ${msg}`)
  } finally {
    isAiSyncingLyrics.value = false
  }
}

// ---------------- STATS MODAL ----------------
interface SongHistoryGig {
  id?: string
  venue?: string
  city?: string
  date: string | number | Date
  setName?: string
}

const selectedSongStatsModal = ref<{ song: Song; totalPlays: number; history: SongHistoryGig[] } | null>(null)
const getSongPlayCount = (song: Song): number => {
  if (!song) return 0
  if (song.id && songsStatsData.value?.lookupById?.[song.id] !== undefined) {
    return songsStatsData.value.lookupById[song.id] ?? 0
  }
  const norm = (song.title || '').toLowerCase().trim()
  return songsStatsData.value?.lookupByTitle?.[norm] ?? 0
}

const openSongStats = (song: Song) => {
  const norm = (song.title || '').toLowerCase().trim()
  const statEntry = (songsStatsData.value?.stats || []).find(
    (st) => (st.songId && st.songId === song.id) || (st.title && st.title.toLowerCase().trim() === norm)
  )
  selectedSongStatsModal.value = {
    song,
    totalPlays: getSongPlayCount(song),
    history: statEntry?.gigs || [],
  }
}

// ---------------- SORTING ----------------
const songSortKey = ref<'title' | 'cover' | 'isOriginal' | 'originalArtist' | 'embedProvider' | 'playCount'>('title')
const songSortDir = ref<'asc' | 'desc'>('asc')

const toggleSongSort = (key: 'title' | 'cover' | 'isOriginal' | 'originalArtist' | 'embedProvider' | 'playCount') => {
  if (songSortKey.value === key) {
    songSortDir.value = songSortDir.value === 'asc' ? 'desc' : 'asc'
  } else {
    songSortKey.value = key
    songSortDir.value = key === 'playCount' ? 'desc' : 'asc'
  }
}

const sortedSongs = computed(() => {
  const list = [...(songsData.value || [])]
  const dir = songSortDir.value === 'asc' ? 1 : -1

  return list.sort((a, b) => {
    if (songSortKey.value === 'title') {
      return (a.title || '').localeCompare(b.title || '', 'sv') * dir
    }
    if (songSortKey.value === 'cover') {
      const covA = hasSongCover(a) ? 1 : 0
      const covB = hasSongCover(b) ? 1 : 0
      return (covA - covB) * dir
    }
    if (songSortKey.value === 'isOriginal') {
      const origA = a.isOriginal ? 1 : 0
      const origB = b.isOriginal ? 1 : 0
      return (origA - origB) * dir
    }
    if (songSortKey.value === 'originalArtist') {
      const artA = a.isOriginal ? '—' : (a.originalArtist || '')
      const artB = b.isOriginal ? '—' : (b.originalArtist || '')
      return artA.localeCompare(artB, 'sv') * dir
    }
    if (songSortKey.value === 'embedProvider') {
      return (a.embedProvider || '').localeCompare(b.embedProvider || '', 'sv') * dir
    }
    if (songSortKey.value === 'playCount') {
      const countA = getSongPlayCount(a)
      const countB = getSongPlayCount(b)
      return (countA - countB) * dir
    }
    return 0
  })
})
</script>

<template>
  <div class="mx-auto max-w-7xl px-3 sm:px-6 pt-3 pb-10 lg:px-10 space-y-6 font-sans">

    <!-- CMS Tab Navigation -->
    <AdminNavBar :dirty="isSongDirty" @discard="cancelEditSong" />

    <!-- SONGS & JUKEBOX -->
    <div class="space-y-6">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="min-w-0">
          <h2 class="font-heading text-xl sm:text-2xl text-primary font-bold">Hantera låtskatt & jukebox</h2>
          <p class="text-xs text-base-content/70">Lägg till egna låtar och covers från Spotify, Bandcamp eller YouTube.</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm rounded-full font-bold px-4 sm:px-5 cursor-pointer shrink-0" :disabled="isSavingSong" @click="openAddSong">
          + Ny låt
        </button>
      </div>

      <!-- Add/Edit Song Modal Form -->
      <fieldset v-if="editingSong" :disabled="isSavingSong" class="stage-card min-w-0 p-4 sm:p-8 rounded-2xl border border-primary/40 space-y-4 shadow-2xl">
        <div class="flex items-center justify-between border-b border-primary/20 pb-3 gap-3 flex-wrap sm:flex-nowrap">
          <div class="flex items-center gap-2">
            <h3 class="font-heading text-xl text-primary font-bold">
              {{ editingSong === 'new' ? 'Lägg till ny låt' : 'Redigera låt' }}
            </h3>
            <span v-if="isSongDirty" class="badge badge-warning badge-sm font-bold animate-pulse">
              ⚠️ Osparade ändringar
            </span>
          </div>

          <div class="flex items-center gap-2">
            <button
              type="button"
              class="btn btn-ghost btn-sm rounded-full text-xs cursor-pointer"
              :disabled="isSavingSong"
              @click="cancelEditSong"
            >
              Avbryt
            </button>
            <button
              type="button"
              class="btn btn-primary btn-sm rounded-full font-bold px-4 shadow-md hover:scale-105 transition-transform flex items-center gap-1.5 cursor-pointer"
              :disabled="isSavingSong || isUploading"
              @click="saveSong"
            >
              <span v-if="isSavingSong" class="loading loading-spinner loading-xs" />
              <span v-else>💾</span>
              <span>{{ isSavingSong ? 'Sparar...' : 'Spara låt' }}</span>
            </button>
          </div>
        </div>

        <!-- Concurrency Conflict Banner -->
        <div
          v-if="saveConflictMessage"
          role="alert"
          class="p-3.5 rounded-xl bg-warning/15 border border-warning/40 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2"
        >
          <div class="font-semibold text-warning-content sm:text-warning flex items-center gap-2">
            <span>⚠️</span>
            <span>{{ saveConflictMessage }}</span>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <button
              type="button"
              class="btn btn-xs btn-warning font-bold cursor-pointer"
              @click="reloadConflictedSong"
            >
              ↻ Ladda senaste versionen
            </button>
          </div>
        </div>

        <!-- Save Error Banner -->
        <div
          v-if="saveErrorMessage"
          role="alert"
          class="p-3 rounded-xl bg-error/15 border border-error/40 text-xs text-error flex flex-col sm:flex-row sm:items-center justify-between gap-2"
        >
          <span class="font-semibold">⚠️ {{ saveErrorMessage }}</span>
          <button
            type="button"
            class="btn btn-xs btn-outline btn-error font-bold cursor-pointer shrink-0"
            :disabled="isSavingSong"
            @click="saveSong"
          >
            ↻ Försök igen
          </button>
        </div>

        <div class="grid sm:grid-cols-2 gap-4 text-sm">
          <div>
            <label class="block text-xs font-bold text-secondary mb-1">Låttitel *</label>
            <input v-model="songForm.title" type="text" placeholder="T.ex. Det 7:e Gunget" class="input input-bordered w-full bg-base-200 input-sm" >
          </div>
          <div>
            <label class="block text-xs font-bold text-secondary mb-1">Låttyp</label>
            <select v-model="songForm.isOriginal" class="select select-bordered w-full bg-base-200 select-sm">
              <option :value="true">Eget hantverk (originalkomposition)</option>
              <option :value="false">Klassiker (cover)</option>
            </select>
          </div>
          <div v-if="!songForm.isOriginal" class="sm:col-span-2">
            <label class="block text-xs font-bold text-secondary mb-1">Originalartist</label>
            <input v-model="songForm.originalArtist" type="text" placeholder="T.ex. Muddy Waters" class="input input-bordered w-full bg-base-200 input-sm" >
          </div>
          <div>
            <label class="block text-xs font-bold text-secondary mb-1">✍️ Textförfattare</label>
            <input v-model="songForm.lyricsBy" type="text" placeholder="T.ex. Marcus Sjöberg" class="input input-bordered w-full bg-base-200 input-sm" >
          </div>
          <div>
            <label class="block text-xs font-bold text-secondary mb-1">🎼 Musikförfattare</label>
            <input v-model="songForm.musicBy" type="text" placeholder="T.ex. Marcus Sjöberg" class="input input-bordered w-full bg-base-200 input-sm" >
          </div>

          <!-- Optional Release Date (New Release Amber Aura, 30 calendar days in Europe/Stockholm) -->
          <div class="sm:col-span-2 p-3 sm:p-4 bg-base-200/60 rounded-xl border border-primary/20 space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <label for="song-released-at" class="text-xs font-bold text-secondary">
                ✨ Släppdatum (valfritt — för Nytt släpp-aura)
              </label>
              <span
                v-if="formReleaseStatus.state === 'new'"
                class="badge badge-primary badge-xs font-mono font-bold"
              >
                ★ Aktivt nytt släpp ({{ formReleaseStatus.daysRemaining }} d kvar)
              </span>
              <span
                v-else-if="formReleaseStatus.state === 'scheduled'"
                class="badge badge-ghost badge-xs font-mono"
              >
                ⏳ Framtida datum — aktiveras på släppdagen
              </span>
              <span
                v-else-if="formReleaseStatus.state === 'expired'"
                class="badge badge-ghost badge-xs font-mono"
              >
                Utgången 30-dagarsperiod
              </span>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <input
                id="song-released-at"
                v-model="songForm.releasedAt"
                type="date"
                class="input input-bordered input-sm bg-base-100 font-mono text-xs w-48"
              >
              <button
                v-if="songForm.releasedAt"
                type="button"
                class="btn btn-ghost btn-xs text-base-content/75 font-mono cursor-pointer"
                @click="songForm.releasedAt = ''"
              >
                ✕ Rensa datum
              </button>
            </div>
            <p class="text-[11px] text-base-content/65">
              Låten får automatiskt ett varmt bärnstenssken och en diskret <strong>★ NY</strong>-stämpel i 30 kalenderdagar från släppdatumet (svensk tid). Lämna tomt för äldre låtar.
            </p>
          </div>

          <!-- Audio File Uploader & Direct Audio URL -->
          <div class="sm:col-span-2 p-3 sm:p-4 bg-base-200/60 rounded-xl border border-primary/20 space-y-2 min-w-0">
            <div class="flex flex-wrap items-center justify-between gap-1">
              <span class="inline-flex items-center gap-1.5"><label class="text-xs font-bold text-secondary">🎙️ Ljudfil / MP3 (Egen uppladdning)</label><AdminHelpTooltip topic="songs-audio-upload" /></span>
              <span class="text-[10px] text-base-content/60 font-mono">MP3, WAV, AAC, M4A</span>
            </div>
            <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <input
                v-model="songForm.audioUrl"
                :disabled="isSavingSong"
                type="text"
                placeholder="/media/uploads/min-lat.mp3 eller klistra in URL"
                class="input input-bordered w-full grow bg-base-200 input-sm font-mono text-xs"
                @input="audioUploadGuard.invalidate()"
              >
              <label class="btn btn-primary btn-sm rounded-lg cursor-pointer whitespace-nowrap justify-center w-full sm:w-auto" :class="isUploading ? 'loading' : ''">
                <span v-if="isUploading && uploadProgress > 0">⏳ Laddar upp ({{ uploadProgress }}%)...</span>
                <span v-else>📁 Ladda upp ljudfil</span>
                <input
                  type="file"
                  accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg"
                  :disabled="isSavingSong"
                  class="hidden"
                  @change="uploadFile($event, url => songForm.audioUrl = url)"
                >
              </label>
            </div>
            <p class="text-[10px] text-base-content/60">
              Om du laddar upp en egen ljudfil spelas den direkt i webbläsarens jukebox med vinylknaster, helt utan Spotify.
            </p>
            <div v-if="songForm.audioUrl" class="pt-2">
              <audio :src="songForm.audioUrl" controls class="w-full h-8" />
            </div>
          </div>

          <!-- Cover Artwork Image Uploader & Cover Studio -->
          <div class="sm:col-span-2 p-3 sm:p-4 bg-base-200/60 rounded-xl border border-primary/20 space-y-3 min-w-0">
            <div class="flex flex-wrap items-center justify-between gap-1">
              <span class="inline-flex items-center gap-1.5"><label class="text-xs font-bold text-secondary">🎨 7"-singelomslag & Artwork</label><AdminHelpTooltip topic="songs-cover-studio" /></span>
              <span class="text-[10px] text-base-content/60 font-mono">Titel & Bandnamn stämplas automatiskt</span>
            </div>
            
            <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <input
                v-model="songForm.coverImage"
                type="text"
                placeholder="/images/records/mitt-omslag.jpg eller klicka på Omslagsstudio"
                class="input input-bordered w-full grow bg-base-200 input-sm font-mono text-xs min-w-0"
                @input="onManualCoverUrlInput"
              >

              <div class="grid grid-cols-1 min-[380px]:grid-cols-2 sm:flex sm:flex-wrap sm:items-center gap-2 shrink-0 w-full sm:w-auto">
                <!-- Cover Studio Trigger Button -->
                <button
                  type="button"
                  class="btn btn-primary btn-sm rounded-lg font-bold shadow-md hover:scale-105 transition-transform flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
                  title="Öppna Cover Studio för att välja bandfoto, galleribilder, AI eller slumpa fram vinylstilar"
                  @click="openAiCoverGenerator()"
                >
                  <span>✨</span>
                  <span>Cover Studio</span>
                </button>

                <!-- Media Library Picker Button -->
                <button
                  type="button"
                  class="btn btn-outline btn-primary btn-sm rounded-lg whitespace-nowrap justify-center cursor-pointer"
                  @click="showLibraryPicker = true"
                >
                  <span>🗂️ Välj från mediebiblioteket</span>
                </button>

                <!-- Local Photo Selection into Cover Studio (Zero premature upload!) -->
                <label class="btn btn-outline btn-secondary btn-sm rounded-lg cursor-pointer whitespace-nowrap justify-center" title="Välj ett eget foto – bandnamn och låttitel stämplas lokalt innan uppladdning!">
                  <span>📷 Välj foto</span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif,image/avif,image/*"
                    class="hidden"
                    @change="handleCoverPhotoUpload"
                  >
                </label>
              </div>
            </div>

            <p class="text-[10px] text-base-content/60">
              Välj ett foto eller klicka på <strong>"Cover Studio"</strong>. Motorn stämplar automatiskt <strong>"Det 7:e Gunget"</strong> och låtens titel med vinylring och 70-talstypografi. Bilden laddas upp först när du sparar låten.
            </p>

            <!-- Live Cover Preview in Edit Form -->
            <div v-if="displayedCoverPreviewUrl" class="flex items-center gap-4 pt-2">
              <button
                type="button"
                class="w-16 h-16 object-cover rounded-lg border border-primary/40 shadow cursor-pointer overflow-hidden group relative shrink-0"
                title="Klicka för att justera eller slumpa ny stil i studion"
                @click="openAiCoverGenerator()"
              >
                <img
                  :src="displayedCoverPreviewUrl"
                  alt="Förhandsgranskning"
                  class="w-full h-full object-cover group-hover:scale-110 transition-transform"
                >
                <div class="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center text-xs text-white transition-opacity font-bold">
                  ✏️
                </div>
              </button>
              <div class="text-xs min-w-0">
                <span v-if="pendingCoverDraft" class="text-amber-400 font-bold block">
                  ⏳ Nytt omslag valt (sparas när du klickar på Spara låt)
                </span>
                <span v-else class="text-emerald-400 font-bold block">✓ Omslag tilldelat</span>
                <span class="text-[10px] text-base-content/60 font-mono truncate max-w-xs block">
                  {{ pendingCoverDraft ? pendingCoverDraft.filename : songForm.coverImage }}
                </span>
                <div class="flex flex-wrap items-center gap-x-3 gap-y-1 mt-0.5">
                  <button
                    type="button"
                    class="text-[11px] text-primary hover:underline cursor-pointer font-semibold inline-block"
                    @click="openAiCoverGenerator()"
                  >
                    Öppna i Omslagsstudion för att ändra stil →
                  </button>
                  <button
                    v-if="pendingCoverDraft"
                    type="button"
                    class="text-[11px] text-error hover:underline cursor-pointer font-semibold inline-block"
                    @click="clearPendingCoverDraft"
                  >
                    Ångra nytt omslag
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div>
            <label class="block text-xs font-bold text-secondary mb-1">Inbäddningsplattform</label>
            <select v-model="songForm.embedProvider" class="select select-bordered w-full bg-base-200 select-sm">
              <option value="spotify">Spotify</option>
              <option value="bandcamp">Bandcamp</option>
              <option value="youtube">YouTube</option>
              <option value="soundcloud">SoundCloud</option>
            </select>
          </div>
          <div>
            <label class="block text-xs font-bold text-secondary mb-1">Låtlängd i sekunder (valfritt)</label>
            <input v-model="songForm.duration" type="number" placeholder="245" class="input input-bordered w-full bg-base-200 input-sm font-mono text-xs" >
          </div>
          <div class="sm:col-span-2">
            <label class="block text-xs font-bold text-secondary mb-1">Låt-URL / Inbäddnings-ID</label>
            <input v-model="songForm.embedUrl" type="text" placeholder="https://open.spotify.com/track/..." class="input input-bordered w-full bg-base-200 input-sm font-mono text-xs" >
          </div>
          <div class="min-w-0">
            <div class="flex flex-wrap items-center justify-between gap-1.5 mb-1">
              <span class="inline-flex items-center gap-1.5"><label class="text-xs font-bold text-secondary">Låttext (svenska)</label><AdminHelpTooltip topic="songs-lrc-sync" /></span>
              <div class="flex flex-wrap items-center gap-1.5">
                <!-- AI Sync Button -->
                <button
                  type="button"
                  class="btn btn-ghost btn-xs text-primary hover:bg-primary/20 px-2 py-0.5 h-auto text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                  :disabled="isAiSyncingLyrics || !songForm.lyrics"
                  title="Låt AI lyssna på låten och sätta tidsstämplar på varje rad"
                  @click="syncLyricsWithAi"
                >
                  <span v-if="isAiSyncingLyrics" class="loading loading-spinner loading-xs" />
                  <span v-else>✨</span>
                  <span>AI-synka</span>
                </button>

                <!-- Undo AI Sync Button -->
                <button
                  v-if="previousLyricsBackup"
                  type="button"
                  class="btn btn-outline btn-warning btn-xs rounded-full font-bold px-2 py-0.5 h-auto text-[10px] flex items-center gap-1 cursor-pointer"
                  title="Återställ den klistrade originaltexten som den var innan AI-synkningen"
                  @click="restoreOriginalLyrics"
                >
                  <span>↩</span>
                  <span>Återställ originaltext</span>
                </button>

                <!-- Tap-To-Sync Studio Button -->
                <button
                  type="button"
                  class="btn btn-outline btn-secondary btn-xs rounded-full font-bold px-2.5 py-1 h-auto text-[10px] flex items-center gap-1 cursor-pointer shadow-xs"
                  :disabled="!songForm.lyrics"
                  title="Öppna Tap-to-sync verktyget för att klicka fram tiderna till musiken"
                  @click="openTapToSync"
                >
                  <span>⏱️</span>
                  <span>Synka (Tap-to-sync)</span>
                </button>
              </div>
            </div>
            <textarea
              v-model="songForm.lyrics"
              rows="4"
              placeholder="[00:18.50] Sjunger om regnet i Malmö..."
              class="textarea textarea-bordered w-full bg-base-200 text-xs font-mono leading-relaxed"
            />
            <div class="flex items-center justify-between text-[10px] text-base-content/60 pt-0.5">
              <span>Stödjer tidsstämplar som <code class="text-secondary font-bold font-mono">[00:24]</code> för synkad teleprompter i Jukeboxen.</span>
              <button
                v-if="hasLrcFormat(songForm.lyrics)"
                type="button"
                class="text-[10px] text-amber-400 hover:underline cursor-pointer font-bold ml-1"
                title="Ta bort alla tidsstämplar och återgå till ren råtext"
                @click="songForm.lyrics = stripLrcTimestamps(songForm.lyrics)"
              >
                ✕ Rensa tidsstämplar
              </button>
            </div>
          </div>
          <div>
            <div class="flex items-center justify-between mb-1">
              <label class="block text-xs font-bold text-secondary">Lyrics (English)</label>
              <button
                type="button"
                class="btn btn-ghost btn-xs text-primary hover:bg-primary/20 p-1 h-auto text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                :disabled="isFieldTranslating('lyricsEn') || !songForm.lyrics"
                title="Översätt låttext från svenska med AI"
                @click="translateField(songForm.lyrics, (res) => songForm.lyricsEn = res, 'lyricsEn')"
              >
                <span v-if="isFieldTranslating('lyricsEn')" class="loading loading-spinner loading-xs" />
                <span v-else>✨</span>
                <span>Översätt från svenska</span>
              </button>
            </div>
            <textarea v-model="songForm.lyricsEn" rows="3" placeholder="English lyrics..." class="textarea textarea-bordered w-full bg-base-200 text-sm" />
          </div>
          <div class="sm:col-span-2">
            <label class="block text-xs font-bold text-secondary mb-1">Ackord (t.ex. E7 - A7 - B7)</label>
            <input v-model="songForm.chords" type="text" placeholder="E7 - A7 - B7" class="input input-bordered w-full bg-base-200 input-sm font-mono text-xs" >
          </div>
          <!-- Social Sharing & Hashtags Toggle -->
          <div class="sm:col-span-2 p-4 bg-base-200/80 rounded-xl border border-primary/20 space-y-3">
            <div class="flex items-center justify-between">
              <div>
                <span class="font-bold text-xs text-primary flex items-center gap-1">
                  <span>📱</span> Publicera automatiskt på Facebook & Instagram
                </span>
                <p class="text-[11px] text-base-content/60">
                  Skapar ett färdigt socialt inlägg i kön när du sparar låten.
                </p>
              </div>
              <input v-model="songForm.postToSocials" type="checkbox" class="toggle toggle-primary toggle-sm" >
            </div>

            <!-- Hashtag Selector for this Song Post -->
            <div v-if="songForm.postToSocials" class="pt-2 border-t border-primary/10 space-y-2">
              <label class="block text-[11px] font-bold text-secondary">
                Välj hashtags för detta inlägg:
              </label>
              <div class="flex flex-wrap gap-1.5">
                <button
                  v-for="t in availableSongTags"
                  :key="t.id"
                  type="button"
                  class="btn btn-xs rounded-full cursor-pointer font-mono"
                  :class="selectedSongTags.includes(t.tag) ? 'btn-primary font-bold' : 'btn-ghost border border-base-content/20 text-base-content/70'"
                  @click="toggleSongTag(t.tag)"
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
                  {{ songSocialPreview }}
                </p>
              </div>
            </div>
          </div>
        </div>

        <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 sm:gap-3 pt-3">
          <button
            type="button"
            class="btn btn-primary btn-sm rounded-full font-bold px-6 cursor-pointer w-full sm:w-auto"
            :disabled="isSavingSong || isUploading"
            @click="saveSong"
          >
            <span v-if="isSavingSong" class="loading loading-spinner loading-xs mr-1" />
            <span>{{ isSavingSong ? 'Sparar...' : 'Spara låt' }}</span>
          </button>
          <button
            type="button"
            class="btn btn-ghost btn-sm rounded-full cursor-pointer w-full sm:w-auto"
            :disabled="isSavingSong"
            @click="cancelEditSong"
          >
            Avbryt
          </button>
        </div>
      </fieldset>

      <!-- Songs Repertoire List (Mobile Cards + Desktop Sortable Table) -->
      <AdminSongsRepertoireList
        :songs="sortedSongs"
        :sort-key="songSortKey"
        :sort-dir="songSortDir"
        :has-song-cover="hasSongCover"
        :get-song-play-count="getSongPlayCount"
        @toggle-sort="toggleSongSort"
        @toggle-sort-dir="songSortDir = songSortDir === 'asc' ? 'desc' : 'asc'"
        @cover-click="handleCoverClick"
        @edit="openEditSong"
        @delete="deleteSong"
        @share="openShareSong"
        @stats="openSongStats"
      />
    </div>

    <!-- VINTAGE VINYL & AI COVER STUDIO MODAL -->
    <AdminCoverStudioModal
      v-model="showAiCoverModal"
      :song-key="editingSong || 'none'"
      :song-title="songForm.title"
      :is-original="songForm.isOriginal"
      :original-artist="songForm.originalArtist"
      :lyrics="songForm.lyrics"
      :current-cover-image="songForm.coverImage"
      :pending-cover-draft="pendingCoverDraft"
      :initial-local-file="initialCoverLocalFile"
      :gallery-photos="availableGalleryPhotos"
      @apply-draft="onCoverStudioDraftApplied"
      @toast="showToast"
    />

    <AdminSongDetailModals
      :preview-song="previewCoverModal"
      :stats-modal="selectedSongStatsModal"
      @close-preview="previewCoverModal = null"
      @open-cover-studio="openCoverStudioForPreviewSong"
      @close-stats="selectedSongStatsModal = null"
    />

    <!-- TAP-TO-SYNC LYRICS MODAL -->
    <AdminTapToSyncModal
      v-model="showTapToSyncModal"
      :title="songForm.title"
      :audio-url="songForm.audioUrl"
      :lyrics="songForm.lyrics"
      @apply="onTapSyncApplied"
    />

    <AdminMediaLibraryPickerModal
      v-model="showLibraryPicker"
      :current-url="songForm.coverImage"
      @select="onLibraryCoverSelected"
    />

    <!-- SOCIAL SHARE MODAL -->
    <AdminSocialShareModal
      v-model="shareModalOpen"
      type="song"
      :item="selectedShareSong"
      @published="onSocialPublished"
    />
  </div>
</template>
