<script setup lang="ts">
import {
  cycleRepeatMode,
  enqueueSongWithStatus,
  moveQueueItem,
  pickShuffledSongId,
  pruneQueue,
  removeQueueIndex,
  resolveAutoAdvanceTrack,
  type JukeboxRepeatMode,
} from '~/utils/jukeboxQueue'

const { t, locale } = useI18n()
const localePath = useLocalePath()

useSeoMeta({
  title: () => `${t('seo.music_title')}`,
  description: () => t('seo.music_desc'),
  ogTitle: () => `${t('seo.music_og_title')}`,
  ogDescription: () => t('seo.music_og_desc'),
  ogImage: '/media/og/og-share.jpg',
})

interface SongItem {
  id: string
  title: string
  isOriginal: boolean
  originalArtist?: string | null
  lyricsBy?: string | null
  musicBy?: string | null
  embedProvider?: string | null
  embedUrl?: string | null
  audioUrl?: string | null
  coverImage?: string | null
  duration?: number | null
  lyrics?: string | null
  lyricsEn?: string | null
  chords?: string | null
  releasedAt?: string | null
  sortOrder?: number | null
}

interface SongWithCode extends SongItem {
  code: string
  side: 'A' | 'B'
}

const { data: songsData, error: songsError, refresh: refreshSongs } = await useFetch<SongItem[]>('/api/songs')

interface SetlistItem {
  id: string
  title: string
  artist: string | null
  isOriginal: boolean
  setName: string
  notes: string | null
  sortOrder: number
}
const { data: setlistData } = await useFetch<SetlistItem[]>('/api/setlist')

const groupedSetlist = computed(() => {
  const items = setlistData.value || []
  const groups: Record<string, SetlistItem[]> = {}
  for (const item of items) {
    const set = item.setName || 'Set 1'
    if (!groups[set]) groups[set] = []
    groups[set].push(item)
  }
  return groups
})

const quickSelectId = useId()
const songFilter = ref<'all' | 'original' | 'cover'>('all')
const playerDisplayMode = ref<'vinyl' | 'embed'>('vinyl')

// Assign independent jukebox codes per category:
// A1, A2, A3... for original songs (Side A), B1, B2, B3... for covers ("Låtar vi älskar", Side B).
// Computed on the full catalogue so applying a display filter never renumbers songs.
const songsWithCodes = computed<SongWithCode[]>(() => assignJukeboxCodes(songsData.value))

const filteredSongs = computed(() => {
  const list = songsWithCodes.value
  if (songFilter.value === 'original') return list.filter((s) => s.isOriginal)
  if (songFilter.value === 'cover') return list.filter((s) => !s.isOriginal)
  return list
})


const route = useRoute()

// Active song state (dynamically defaults to first available track)
const activeSongId = ref<string | null>(null)
const credits = ref(5)
const coinAnimation = ref(false)

// Keep activeSongId synchronized with loaded songs
watch(
  songsWithCodes,
  (songs) => {
    if (!activeSongId.value && songs.length > 0 && songs[0]) {
      activeSongId.value = songs[0].id
    }
  },
  { immediate: true }
)

const currentSong = computed(() => {
  return songsWithCodes.value.find((s) => s.id === activeSongId.value) || songsWithCodes.value[0] || null
})

const stockholmToday = useStockholmToday()
const isCurrentSongNew = computed(() => isSongNewRelease(currentSong.value, stockholmToday.value))

// Initialize Jukebox Audio Engine
const {
  playbackStatus,
  isAudioPlaying,
  isAudioLoading,
  currentTime,
  duration,
  volume,
  isMuted,
  isRepeatEnabled,
  lastAudioError,
  playTrack,
  retryTrack,
  pauseTrack,
  resumeTrack,
  playCoinChime,
  setAudioVolume,
  toggleMute,
  setRepeatEnabled,
  onTrackEnded,
  getAudioAmplitudeLevel,
  seek,
} = useJukeboxAudio()

const creditDigits = computed(() => String(Math.max(0, Math.min(99, credits.value))).padStart(2, '0').split(''))

// ---------------- PHASE 4: PURE SELECTION QUEUE, 3-MODE REPEAT, SHUFFLE & SHARE ----------------
const repeatMode = ref<JukeboxRepeatMode>(isRepeatEnabled.value ? 'track' : 'off')
const isShuffleEnabled = ref(false)
const playQueue = ref<string[]>([])
const playHistory = ref<string[]>([])
const recentShuffleIds = ref<string[]>([])
const isQueueDrawerOpen = ref(false)
const confirmClearQueue = ref(false)
const sharedLinkFeedback = ref(false)
const missingSongDeepLinkNotice = ref(false)
let sharedLinkTimer: ReturnType<typeof setTimeout> | null = null

const cycleRepeat = () => {
  repeatMode.value = cycleRepeatMode(repeatMode.value)
  setRepeatEnabled(repeatMode.value === 'track')
}

const repeatButtonLabel = computed(() => {
  if (repeatMode.value === 'track') return t('music.repeat_mode_track')
  if (repeatMode.value === 'all') return t('music.repeat_mode_all')
  return t('music.repeat_mode_off')
})

const queuedSongs = computed(() => {
  const byId = new Map(songsWithCodes.value.map((s) => [s.id, s]))
  return playQueue.value
    .map((id, idx) => {
      const song = byId.get(id)
      return song ? { song, queueIndex: idx } : null
    })
    .filter((entry): entry is { song: SongWithCode; queueIndex: number } => entry !== null)
})

const queuedCounts = computed(() => {
  const counts: Record<string, number> = {}
  for (const id of playQueue.value) {
    counts[id] = (counts[id] || 0) + 1
  }
  return counts
})

watch(songsWithCodes, (list) => {
  playQueue.value = pruneQueue(playQueue.value, list)
})

const consumePlayfulCredit = () => {
  if (credits.value > 0) {
    credits.value -= 1
  }
}

const queueFullNotice = ref(false)

const addSongToQueue = (songId: string) => {
  const song = songsWithCodes.value.find((s) => s.id === songId)
  const result = enqueueSongWithStatus(playQueue.value, song)
  if (!result.accepted) {
    if (result.reason === 'queue_full') {
      queueFullNotice.value = true
    }
    return
  }
  playQueue.value = result.queue
  queueFullNotice.value = false
  confirmClearQueue.value = false
  consumePlayfulCredit()
}

const removeFromQueue = (index: number) => {
  playQueue.value = removeQueueIndex(playQueue.value, index)
  queueFullNotice.value = false
  confirmClearQueue.value = false
}

const moveInQueue = (index: number, delta: -1 | 1) => {
  playQueue.value = moveQueueItem(playQueue.value, index, delta)
}

const handleClearQueueClick = () => {
  if (!confirmClearQueue.value) {
    confirmClearQueue.value = true
    return
  }
  playQueue.value = []
  confirmClearQueue.value = false
}

const shareCurrentSong = async () => {
  if (!import.meta.client || !currentSong.value) return
  const targetPath = localePath({ path: '/music', query: { song: currentSong.value.id } })
  const fullUrl = new URL(targetPath, window.location.origin).toString()

  try {
    if (typeof navigator.share === 'function') {
      await navigator.share({
        title: `Det 7:e Gunget — ${currentSong.value.title}`,
        url: fullUrl,
      })
      sharedLinkFeedback.value = true
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(fullUrl)
      sharedLinkFeedback.value = true
    }
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') return
    try {
      await navigator.clipboard?.writeText(fullUrl)
      sharedLinkFeedback.value = true
    } catch {
      // Clipboard unavailable
    }
  }

  if (sharedLinkFeedback.value) {
    if (sharedLinkTimer) clearTimeout(sharedLinkTimer)
    sharedLinkTimer = setTimeout(() => {
      sharedLinkFeedback.value = false
    }, 2400)
  }
}

onUnmounted(() => {
  if (sharedLinkTimer) clearTimeout(sharedLinkTimer)
})

const playButtonRef = ref<HTMLButtonElement | null>(null)
const retryButtonRef = ref<HTMLButtonElement | null>(null)

const handleRetryTrack = () => {
  if (!currentSong.value || isAudioLoading.value) return
  retryTrack(currentSong.value)
}

// Keep keyboard focus logical if Retry button disappears when playback succeeds
watch(playbackStatus, (nextStatus, prevStatus) => {
  if (
    import.meta.client &&
    prevStatus === 'error' &&
    (nextStatus === 'playing' || nextStatus === 'loading') &&
    retryButtonRef.value &&
    document.activeElement === retryButtonRef.value
  ) {
    nextTick(() => {
      playButtonRef.value?.focus()
    })
  }
})

const effectiveDuration = computed(() => {
  if (duration.value > 0) return duration.value
  const metaDur = currentSong.value?.duration
  return typeof metaDur === 'number' && Number.isFinite(metaDur) && metaDur > 0 ? metaDur : 0
})

const statusBadgeText = computed(() => {
  if (playbackStatus.value === 'playing') return `● ${t('music.now_playing')}`
  if (playbackStatus.value === 'loading') return `◐ ${t('music.status_loading')}`
  if (playbackStatus.value === 'paused') return `○ ${t('music.status_paused')}`
  if (playbackStatus.value === 'error') return `⚠ ${t('music.status_error')}`
  if (playbackStatus.value === 'unavailable') return `○ ${t('music.status_unavailable')}`
  return `○ ${t('music.status_standby')}`
})

const selectSong = (songId: string, options: { recordHistory?: boolean; consumeCredit?: boolean } = {}) => {
  const { recordHistory = true, consumeCredit = false } = options
  if (recordHistory && activeSongId.value && activeSongId.value !== songId) {
    playHistory.value = [...playHistory.value.slice(-19), activeSongId.value]
  }
  activeSongId.value = songId
  if (consumeCredit) {
    consumePlayfulCredit()
  }
  const song = songsWithCodes.value.find((s) => s.id === songId)
  if (song) {
    const ext = classifyMusicUrl(song.embedUrl, song.embedProvider)
    if (!song.audioUrl && ext.isEmbeddable) {
      // If no direct MP3 exists, smoothly switch to embedded Spotify/YouTube player
      playerDisplayMode.value = 'embed'
      pauseTrack()
    } else {
      playerDisplayMode.value = 'vinyl'
      playTrack(song)
    }
  }
}

onTrackEnded((endedSong) => {
  const { nextSongId, nextQueue } = resolveAutoAdvanceTrack({
    queue: playQueue.value,
    catalogue: songsWithCodes.value,
    currentSongId: endedSong?.id ?? activeSongId.value,
    repeatMode: repeatMode.value,
    isShuffleEnabled: isShuffleEnabled.value,
    recentShuffleIds: recentShuffleIds.value,
  })
  playQueue.value = nextQueue
  if (nextSongId) {
    if (isShuffleEnabled.value) {
      recentShuffleIds.value = [...recentShuffleIds.value.slice(-8), nextSongId]
    }
    selectSong(nextSongId)
  }
})

onMounted(() => {
  const querySong = (route.query.song as string) || (route.hash ? route.hash.replace('#', '') : '')
  if (querySong) {
    if (songsWithCodes.value.some((s) => s.id === querySong)) {
      activeSongId.value = querySong
      missingSongDeepLinkNotice.value = false
    } else {
      missingSongDeepLinkNotice.value = true
    }
  } else if (!activeSongId.value && songsWithCodes.value.length > 0 && songsWithCodes.value[0]) {
    activeSongId.value = songsWithCodes.value[0].id
  }
})

const togglePlay = (songId?: string) => {
  if (songId && activeSongId.value !== songId) {
    selectSong(songId)
    return
  }

  if (isAudioPlaying.value || isAudioLoading.value) {
    pauseTrack()
  } else if (currentSong.value) {
    const ext = classifyMusicUrl(currentSong.value.embedUrl, currentSong.value.embedProvider)
    if (!currentSong.value.audioUrl && ext.isEmbeddable) {
      playerDisplayMode.value = 'embed'
      pauseTrack()
    } else {
      playerDisplayMode.value = 'vinyl'
      resumeTrack(currentSong.value)
    }
  }
}

const playByCode = (code: string) => {
  const target = songsWithCodes.value.find((s) => s.code.toLowerCase() === code.toLowerCase())
  if (target) {
    selectSong(target.id, { consumeCredit: true })
  }
}

const nextTrack = () => {
  const cleanedQueue = pruneQueue(playQueue.value, songsWithCodes.value)
  if (cleanedQueue.length > 0) {
    const [nextId, ...rest] = cleanedQueue
    playQueue.value = rest
    if (nextId) {
      selectSong(nextId)
      return
    }
  }

  if (isShuffleEnabled.value) {
    const picked = pickShuffledSongId(songsWithCodes.value, activeSongId.value, recentShuffleIds.value)
    if (picked) {
      recentShuffleIds.value = [...recentShuffleIds.value.slice(-8), picked]
      selectSong(picked)
      return
    }
  }

  const list = songsWithCodes.value
  if (!list.length) return
  const currentIndex = list.findIndex((s) => s.id === activeSongId.value)
  const nextIndex = (currentIndex + 1) % list.length
  const nextSong = list[nextIndex]
  if (nextSong) {
    selectSong(nextSong.id)
  }
}

const prevTrack = () => {
  while (playHistory.value.length > 0) {
    const prevId = playHistory.value[playHistory.value.length - 1]
    playHistory.value = playHistory.value.slice(0, -1)
    if (prevId && songsWithCodes.value.some((s) => s.id === prevId)) {
      selectSong(prevId, { recordHistory: false })
      return
    }
  }

  const list = songsWithCodes.value
  if (!list.length) return
  const currentIndex = list.findIndex((s) => s.id === activeSongId.value)
  const prevIndex = (currentIndex - 1 + list.length) % list.length
  const prevSong = list[prevIndex]
  if (prevSong) {
    selectSong(prevSong.id, { recordHistory: false })
  }
}

const insertCoin = () => {
  credits.value += 3
  coinAnimation.value = true
  playCoinChime()
  setTimeout(() => {
    coinAnimation.value = false
  }, 1000)
}

const currentExternalLink = computed(() =>
  classifyMusicUrl(currentSong.value?.embedUrl, currentSong.value?.embedProvider),
)

// Convert song embed URL into direct iframe player link
const formattedEmbedUrl = computed(() => {
  const song = currentSong.value
  if (!song?.embedUrl) return ''
  return buildMusicEmbedSrc(song.embedUrl, song.embedProvider)
})

const { trackEvent } = usePublicAnalytics()
const playerViewTab = ref<'equalizer' | 'lyrics'>('equalizer')
const prompterContainer = ref<HTMLElement | null>(null)
const isMobileMenuOpen = useState('mobile-menu-open', () => false)

const toggleMobileLyricsDock = () => {
  playerDisplayMode.value = 'vinyl'
  playerViewTab.value = playerViewTab.value === 'lyrics' ? 'equalizer' : 'lyrics'
  if (playerViewTab.value === 'lyrics') {
    nextTick(() => {
      const el = document.querySelector('[data-testid="jukebox-cabinet"]')
      const prefersReduced = import.meta.client && window.matchMedia('(prefers-reduced-motion: reduce)').matches
      el?.scrollIntoView({ behavior: prefersReduced ? 'auto' : 'smooth', block: 'start' })
    })
  }
}

watch(playerViewTab, (tab) => {
  if (tab === 'lyrics' && currentSong.value) {
    trackEvent('lyrics_view', currentSong.value.title, currentSong.value.id)
  }
})

const needleAngle = computed(() => {
  if (!isAudioPlaying.value) return 0
  const maxDur = effectiveDuration.value
  const prog = maxDur > 0 ? Math.min(1, Math.max(0, currentTime.value / maxDur)) : 0
  // Parked at 0deg on deck rest, drops clockwise to +5.5deg (outermost vinyl lead-in rim), glides inward to +22.2deg (inner black runout groove just outside label)
  return 5.5 + prog * 16.7
})

const lyricsLines = computed(() => parsedLyrics.value.lines)
const parsedLyrics = computed(() => parseLrc(currentSong.value?.lyrics))
const hasLrcTimestamps = computed(() => parsedLyrics.value.hasTimestamps)

// Determine which line is currently active
const currentLyricIndex = computed(() => {
  if (!lyricsLines.value.length) return -1
  const t = currentTime.value

  if (hasLrcTimestamps.value) {
    // Find the latest line whose time <= currentTime
    let active = -1
    for (let i = 0; i < lyricsLines.value.length; i++) {
      const line = lyricsLines.value[i]
      if (line && line.time !== undefined) {
        if (t >= line.time) {
          active = i
        } else {
          break
        }
      }
    }
    return active
  }

  return -1
})

// Check if currently playing an intro before first lyric
const isIntroPhase = computed(() => {
  if (!hasLrcTimestamps.value || !isAudioPlaying.value) return false
  if (parsedLyrics.value.firstTimestamp === undefined) return false
  return currentTime.value < parsedLyrics.value.firstTimestamp
})

// Check if in an instrumental solo break (gap > 9s to next line, and past current line by 4s)
const isSoloBreak = computed(() => {
  if (!hasLrcTimestamps.value || !isAudioPlaying.value || currentLyricIndex.value < 0) return false
  const curr = lyricsLines.value[currentLyricIndex.value]
  if (!curr || curr.time === undefined) return false

  let nextTime: number | undefined
  for (let i = currentLyricIndex.value + 1; i < lyricsLines.value.length; i++) {
    if (lyricsLines.value[i]?.time !== undefined) {
      nextTime = lyricsLines.value[i]?.time
      break
    }
  }
  if (nextTime === undefined) return false
  const gap = nextTime - curr.time
  return gap >= 8 && currentTime.value >= curr.time + 4
})

// Seek to line timestamp when clicked
const seekToLyricLine = (line: ParsedLrcLine) => {
  if (line.time !== undefined) {
    seek(line.time)
  }
}

// Auto-scroll the teleprompter smoothly to the active line
const scrollToActiveLyric = (idx: number) => {
  if (!prompterContainer.value) return
  const behavior: ScrollBehavior = import.meta.client && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
  if (idx < 0) {
    prompterContainer.value.scrollTo({ top: 0, behavior })
    return
  }
  const el = prompterContainer.value.querySelector(`[data-lyric-idx="${idx}"]`) as HTMLElement | null
  if (el) {
    const container = prompterContainer.value
    const targetScroll = el.offsetTop - (container.clientHeight / 2) + (el.clientHeight / 2)
    container.scrollTo({
      top: Math.max(0, targetScroll),
      behavior,
    })
  }
}

watch(
  () => currentLyricIndex.value,
  (newIdx) => {
    if (playerViewTab.value === 'lyrics') {
      scrollToActiveLyric(newIdx)
    }
  },
)

watch(playerViewTab, (newTab) => {
  if (newTab === 'lyrics') {
    nextTick(() => {
      scrollToActiveLyric(currentLyricIndex.value)
    })
  }
})

const formatTime = (secs: number) => {
  if (isNaN(secs) || secs < 0) return '0:00'
  const m = Math.floor(secs / 60)
  const s = Math.floor(secs % 60)
  return `${m}:${s < 10 ? '0' : ''}${s}`
}

const cleanDisplayLine = (text: string | null | undefined): string => {
  if (!text) return ''
  return text
    .replace(/\[\s*(?:\d{1,2}\s*:\s*)?\d{1,2}\s*:\s*\d{1,2}(?:[.,:]\d{1,3})?\s*\]\s*/g, '')
    .replace(/^\s*(?:\d{1,2}:)?\d{1,2}:\d{2}(?:\.\d+)?\s*/, '')
    .trim()
}
</script>

<template>
  <div class="relative min-h-screen pb-24 overflow-hidden">
    <!-- Atmospheric Background with diner scene & ambient neon glow -->
    <div class="absolute inset-0 -z-10 pointer-events-none">
      <NuxtImg
        src="/media/brand/jukebox_diner_bg.webp"
        alt="Vintage jukebox diner bar"
        class="w-full h-full object-cover opacity-20 filter blur-sm scale-105"
        priority
      />
      <div class="absolute inset-0 bg-linear-to-b from-base-100 via-base-100/90 to-base-100" />
      <div class="absolute top-1/4 left-1/2 -translate-x-1/2 w-175 h-175 bg-primary/10 rounded-full blur-[140px]" />
      <div class="absolute top-1/3 left-1/3 w-125 h-125 bg-secondary/15 rounded-full blur-[120px]" />
    </div>

    <div class="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 pt-4 sm:pt-6 space-y-6 sm:space-y-8">
      <!-- JUKEBOX PAGE HEADER -->
      <PageHeader :title="t('music.title')" :description="t('music.desc')" />

      <!-- TEMPORARY CATALOG LOAD ERROR (never masquerades as an empty catalog) -->
      <div
        v-if="songsError && (!songsData || songsData.length === 0)"
        role="alert"
        class="max-w-4xl mx-auto alert alert-warning rounded-2xl border border-warning/40 shadow-md flex items-center justify-between gap-4"
      >
        <span class="text-sm font-medium">
          {{ locale === 'en' ? 'Could not load the song catalog right now. Please try again.' : 'Kunde inte hämta låtkatalogen just nu. Försök igen om en stund.' }}
        </span>
        <button
          type="button"
          class="btn btn-sm btn-primary rounded-full cursor-pointer"
          @click="refreshSongs()"
        >
          {{ locale === 'en' ? 'Retry' : 'Försök igen' }}
        </button>
      </div>

      <!-- MAIN JUKEBOX MACHINE CABINET -->
      <div
        data-testid="jukebox-cabinet"
        :data-audio-status="playbackStatus"
        :data-audio-playing="String(isAudioPlaying)"
        :data-audio-loading="String(isAudioLoading)"
        :data-audio-error="lastAudioError || ''"
        :data-audio-muted="String(isMuted)"
        :data-audio-volume="String(volume)"
        :data-audio-time="currentTime.toFixed(2)"
        :data-audio-duration="effectiveDuration.toFixed(2)"
        :data-song-id="currentSong?.id || ''"
        class="max-w-4xl mx-auto rounded-[28px] sm:rounded-[56px] p-3 sm:p-8 bg-linear-to-b from-base-200/95 via-base-100 to-base-200/95 dark:from-[#2a1d17] dark:via-[#1a120e] dark:to-[#0d0907] border-4 border-primary/40 shadow-2xl dark:shadow-[0_0_80px_rgba(200,121,63,0.35)] relative"
      >
        <!-- Outer Glowing Neon Arch Trim -->
        <div class="absolute -inset-1 rounded-[42px] sm:rounded-[58px] bg-linear-to-r from-secondary/30 via-primary/40 to-secondary/30 blur-sm pointer-events-none -z-10" />

        <!-- Chrome Top Arch & Player Mode Selector -->
        <div class="pb-4 border-b border-primary/20 relative">
          <div class="flex items-center justify-between px-2 sm:px-6 text-[11px] font-mono">
            <span class="text-secondary uppercase tracking-widest font-bold hidden sm:inline">
              Hi-Fi Stereophonic Sound • 45 R.P.M.
            </span>

            <!-- Mode Switcher: Vintage Mechanical Join Pushbuttons (Vinyl vs Embed Player) -->
            <div class="join gunget-join mx-auto sm:mx-0" role="group" :aria-label="locale === 'en' ? 'Playback mode' : 'Uppspelningsläge'">
              <button
                type="button"
                class="join-item gunget-join-btn tooltip tooltip-bottom px-3.5 py-1.5 text-xs flex items-center gap-1.5"
                :class="playerDisplayMode === 'vinyl' ? 'gunget-join-active' : ''"
                :aria-pressed="playerDisplayMode === 'vinyl'"
                :data-tip="t('music.mode_vinyl_tooltip')"
                @click="playerDisplayMode = 'vinyl'"
              >
                <!-- Authentic Black Vinyl LP Icon -->
                <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                  <circle cx="12" cy="12" r="11" fill="#14110f" stroke="#3d332a" stroke-width="1.2"/>
                  <circle cx="12" cy="12" r="8.5" stroke="#2b231d" stroke-width="0.75" stroke-dasharray="2 1"/>
                  <circle cx="12" cy="12" r="6.5" stroke="#241d18" stroke-width="0.75"/>
                  <circle cx="12" cy="12" r="4.2" fill="#9e2325" stroke="#d97706" stroke-width="0.6"/>
                  <circle cx="12" cy="12" r="1.3" fill="#14110f"/>
                </svg>
                <span>{{ t('music.mode_vinyl') }}</span>
              </button>
              <button
                type="button"
                class="join-item gunget-join-btn tooltip tooltip-bottom px-3.5 py-1.5 text-xs flex items-center gap-1.5"
                :class="playerDisplayMode === 'embed' ? 'gunget-join-active' : ''"
                :aria-pressed="playerDisplayMode === 'embed'"
                :data-tip="t('music.mode_embed_tooltip')"
                @click="playerDisplayMode = 'embed'"
              >
                <svg class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M8 5v14l11-7z"/>
                </svg>
                <span>{{ t('music.mode_embed') }}</span>
              </button>
            </div>
          </div>
        </div>

        <!-- MUSIC-02: Compact Mobile Track Quick-Selector above Turntable (uses same single playback state; hidden on desktop) -->
        <div
          v-if="songsWithCodes.length > 0"
          class="md:hidden mt-3 p-2.5 rounded-2xl bg-base-300/90 dark:bg-black/60 border border-primary/35 flex items-center gap-2 shadow-inner"
        >
          <label
            :for="quickSelectId"
            class="text-xs font-mono font-bold text-secondary shrink-0 flex items-center gap-1"
          >
            <span aria-hidden="true">🎵</span>
            <span>{{ locale === 'en' ? 'Track:' : 'Välj låt:' }}</span>
          </label>
          <select
            :id="quickSelectId"
            :value="activeSongId || ''"
            class="select select-bordered select-xs flex-1 min-w-0 bg-base-100 text-base-content border-primary/40 font-mono text-xs"
            @change="selectSong(($event.target as HTMLSelectElement).value)"
          >
            <option v-for="song in songsWithCodes" :key="song.id" :value="song.id">
              {{ song.code }} — {{ song.title }}
            </option>
          </select>
          <a
            href="#title-strips"
            class="btn btn-xs btn-outline btn-primary rounded-full shrink-0 font-mono"
          >
            {{ locale === 'en' ? 'All ↓' : 'Alla ↓' }}
          </a>
        </div>

        <!-- UPPER GLASS DOME: TURNTABLE OR EMBED PLAYER -->
        <div class="mt-4 sm:mt-6 p-3 sm:p-6 rounded-2xl sm:rounded-3xl bg-linear-to-b from-base-300/80 via-base-200/90 to-base-300/80 dark:from-[#0a0705] dark:to-[#17100b] border-2 border-primary/30 relative overflow-hidden shadow-inner">
          <!-- Glass reflection highlights -->
          <div class="absolute inset-0 bg-linear-to-tr from-white/5 via-transparent to-white/10 pointer-events-none" />

          <!-- VIEW A: VINTAGE VINYL TURNTABLE CONSOLE -->
          <div v-if="playerDisplayMode === 'vinyl'" class="grid grid-cols-1 md:grid-cols-[minmax(0,0.82fr)_minmax(0,1.18fr)] gap-4 md:gap-x-5 md:gap-y-3 items-start relative z-10 min-w-0">
            <!-- Mobile: Directly below song selector above deck. Desktop: Right col below track details, above meter/lyrics -->
            <div class="order-1 md:order-none md:col-start-2 md:row-start-2 bg-base-200/90 dark:bg-neutral/85 p-3 sm:p-4 rounded-2xl border border-primary/35 shadow-xl space-y-2.5 min-w-0 w-full">
              <!-- Jukebox Transport Controls (Play / Pause / Next / Prev) -->
              <div class="flex flex-wrap items-center justify-between px-0.5 sm:px-1 gap-2 sm:gap-3 min-w-0">
                <!-- Volume & Mute Button -->
                <div class="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    class="tooltip tooltip-top btn btn-circle btn-xs btn-ghost text-secondary hover:bg-base-300 cursor-pointer swap swap-rotate"
                    :class="isMuted ? 'swap-active' : ''"
                    :data-tip="isMuted ? t('music.sound_on') : t('music.sound_off')"
                    :aria-label="isMuted ? t('music.sound_on') : t('music.sound_off')"
                    :aria-pressed="isMuted"
                    @click="toggleMute"
                  >
                    <span class="swap-on" aria-hidden="true">🔇</span>
                    <span class="swap-off" aria-hidden="true">{{ volume > 0.5 ? '🔊' : '🔉' }}</span>
                  </button>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    :value="isMuted ? 0 : volume"
                    :aria-label="locale === 'en' ? 'Volume' : 'Volym'"
                    class="range range-xs range-secondary w-12 sm:w-14 hidden sm:inline-block cursor-pointer"
                    @input="setAudioVolume(parseFloat(($event.target as HTMLInputElement).value))"
                  >
                </div>

                <!-- Center Playback Controls -->
                <div class="flex items-center gap-2 sm:gap-3 mx-auto">
                  <button
                    type="button"
                    class="tooltip tooltip-top btn btn-circle btn-sm btn-ghost border border-primary/40 text-primary hover:bg-primary/20 cursor-pointer"
                    :data-tip="t('music.prev_song')"
                    :aria-label="t('music.prev_song')"
                    @click="prevTrack"
                  >
                    ⏮
                  </button>

                  <button
                    ref="playButtonRef"
                    type="button"
                    class="tooltip tooltip-top btn btn-circle btn-primary font-bold text-xl shadow-lg shadow-primary/30 hover:scale-105 active:scale-95 transition-transform cursor-pointer swap swap-rotate"
                    :class="isAudioPlaying ? 'swap-active' : ''"
                    :data-tip="isAudioPlaying ? t('music.pause') : t('music.play')"
                    :aria-label="isAudioPlaying ? t('music.pause') : t('music.play')"
                    :aria-pressed="isAudioPlaying"
                    @click="togglePlay()"
                  >
                    <span class="swap-on" aria-hidden="true">⏸</span>
                    <span class="swap-off" aria-hidden="true">▶</span>
                  </button>

                  <button
                    type="button"
                    class="tooltip tooltip-top btn btn-circle btn-sm btn-ghost border border-primary/40 text-primary hover:bg-primary/20 cursor-pointer"
                    :data-tip="t('music.next_song')"
                    :aria-label="t('music.next_song')"
                    @click="nextTrack"
                  >
                    ⏭
                  </button>

                  <!-- 3-Mode Auto-Repeat Toggle Button (Off -> Track -> All/Queue) -->
                  <button
                    type="button"
                    class="tooltip tooltip-top btn btn-circle btn-sm transition-all cursor-pointer relative"
                    :class="
                      repeatMode !== 'off'
                        ? 'btn-primary font-bold text-neutral shadow-lg shadow-primary/30 ring-2 ring-primary/60 scale-105'
                        : 'btn-ghost border border-primary/40 text-primary/70 hover:text-primary hover:bg-primary/20'
                    "
                    :data-tip="repeatButtonLabel"
                    :aria-label="repeatButtonLabel"
                    :aria-pressed="repeatMode !== 'off'"
                    data-testid="jukebox-repeat-btn"
                    @click="cycleRepeat"
                  >
                    <!-- Tabler Repeat Icon (When Active) -->
                    <svg
                      v-if="repeatMode !== 'off'"
                      xmlns="http://www.w3.org/2000/svg"
                      class="w-4 h-4"
                      viewBox="0 0 24 24"
                      stroke-width="2.2"
                      stroke="currentColor"
                      fill="none"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    >
                      <path stroke="none" d="M0 0h24v24H0z" fill="none"/>
                      <path d="M4 12v-3a3 3 0 0 1 3 -3h13m-3 -3l3 3l-3 3" />
                      <path d="M20 12v3a3 3 0 0 1 -3 3h-13m3 3l-3 -3l3 -3" />
                    </svg>

                    <!-- Tabler Repeat-Off Icon (When Inactive) -->
                    <svg
                      v-else
                      xmlns="http://www.w3.org/2000/svg"
                      class="w-4 h-4"
                      viewBox="0 0 24 24"
                      stroke-width="2"
                      stroke="currentColor"
                      fill="none"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    >
                      <path stroke="none" d="M0 0h24v24H0z" fill="none"/>
                      <path d="M4 12v-3c0 -1.336 .875 -2.47 2.087 -2.85m3.913 -.15h10m-3 -3l3 3l-3 3" />
                      <path d="M20 12v3a3 3 0 0 1 -.133 .886m-1.99 1.984a3 3 0 0 1 -.877 .13h-13m3 3l-3 -3l3 -3" />
                      <path d="M3 3l18 18" />
                    </svg>
                    <span
                      v-if="repeatMode === 'track'"
                      aria-hidden="true"
                      class="absolute -bottom-1 -right-1 px-1 rounded-full bg-secondary text-secondary-content text-[8px] font-mono font-black leading-tight"
                    >
                      1
                    </span>
                    <span
                      v-else-if="repeatMode === 'all'"
                      aria-hidden="true"
                      class="absolute -bottom-1 -right-1 px-1 rounded-full bg-secondary text-secondary-content text-[7px] font-mono font-black leading-tight"
                    >
                      ALL
                    </span>
                  </button>
                </div>

                <!-- External Player Link -->
                <div class="shrink-0">
                  <a
                    v-if="currentExternalLink.isExternalProvider && currentExternalLink.href && currentExternalLink.providerLabel"
                    :href="currentExternalLink.href"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="tooltip tooltip-left btn btn-xs btn-outline btn-secondary rounded-full font-bold px-2.5 py-0.5"
                    :data-tip="`${t('music.open_in')} ${currentExternalLink.providerLabel}`"
                  >
                    <span>{{ currentExternalLink.providerLabel }} ↗</span>
                  </a>
                  <div v-else class="w-6 sm:w-8" />
                </div>
              </div>

              <!-- Real-time Progress Bar & Scrubber -->
              <div class="space-y-1 px-0.5">
                <div class="flex items-center justify-between text-[10px] font-mono text-secondary">
                  <span>{{ formatTime(currentTime) }}</span>
                  <span class="text-[9px] uppercase tracking-wider text-base-content/60">
                    {{ currentSong?.audioUrl ? t('music.direct_track_label') : t('music.status_unavailable') }}
                  </span>
                  <span>{{ effectiveDuration > 0 ? formatTime(effectiveDuration) : '--:--' }}</span>
                </div>
                <input
                  type="range"
                  min="0"
                  :max="effectiveDuration || 1"
                  step="0.5"
                  :value="currentTime"
                  :disabled="!currentSong?.audioUrl || playbackStatus === 'error' || playbackStatus === 'unavailable' || effectiveDuration <= 0"
                  :aria-label="locale === 'en' ? 'Playback position' : 'Uppspelningsposition'"
                  class="range range-xs range-primary w-full cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  @input="seek(parseFloat(($event.target as HTMLInputElement).value))"
                >
              </div>
            </div>

            <!-- Left (Desktop) / Below transport (Mobile): Rotating Vinyl Record Player Console Deck -->
            <div class="order-2 md:order-none md:col-start-1 md:row-start-1 md:row-span-3 md:self-center min-w-0 w-full">
              <MusicVinylTurntableDeck
                :is-playing="isAudioPlaying"
                :needle-angle="needleAngle"
                :playback-status="playbackStatus"
                :song="currentSong"
              />
            </div>

            <!-- Desktop Top Right / Mobile Below Deck: Digital Track Code & Details Screen -->
            <div class="order-3 md:order-none md:col-start-2 md:row-start-1 bg-base-300/90 dark:bg-black/90 p-3.5 sm:p-4 rounded-2xl border border-primary/40 font-mono text-center space-y-1 shadow-inner relative min-w-0 w-full">
              <div class="flex items-center justify-between gap-2 text-[11px] text-secondary font-bold">
                <span>{{ statusBadgeText }}</span>
                <div class="flex items-center gap-1.5">
                  <span
                    v-if="isCurrentSongNew"
                    data-testid="jukebox-new-release-badge"
                    class="gunget-new-stamp rounded px-1.5 py-0.5 font-mono text-[9px] font-black uppercase tracking-wider leading-none"
                  >
                    ★ {{ locale === 'en' ? 'NEW RELEASE' : 'NYTT SLÄPP' }}
                  </span>
                  <button
                    v-if="currentSong"
                    type="button"
                    class="btn btn-ghost btn-xs px-1.5 h-5 min-h-0 font-mono text-[10px] text-base-content/75 hover:text-primary border border-primary/25 rounded-full cursor-pointer"
                    :aria-label="t('music.share_song')"
                    data-testid="jukebox-share-song-btn"
                    @click="shareCurrentSong"
                  >
                    <span>{{ sharedLinkFeedback ? '✓' : '🔗' }}</span>
                    <span class="hidden sm:inline">{{ sharedLinkFeedback ? t('music.share_copied') : t('music.share_song') }}</span>
                  </button>
                  <span class="text-accent font-black text-sm">{{ currentSong?.code || 'A1' }}</span>
                </div>
              </div>
              <div class="text-primary font-bold text-base sm:text-lg truncate">
                {{ currentSong ? currentSong.title : t('music.select_track') }}
              </div>
              <div class="text-xs text-base-content/60 truncate">
                {{ currentSong ? (currentSong.isOriginal ? `Det 7:e Gunget (${t('music.original_track')})` : (currentSong.originalArtist ? `${t('music.cover_of')} ${currentSong.originalArtist}` : 'Cover')) : '' }}
              </div>
              <div
                v-if="currentSong?.lyricsBy || currentSong?.musicBy"
                class="text-[11px] text-base-content/70 truncate"
              >
                <template v-if="currentSong.lyricsBy && currentSong.musicBy && currentSong.lyricsBy.trim() === currentSong.musicBy.trim()">
                  ✍️ {{ locale === 'en' ? 'Lyrics & music' : 'Text & musik' }}: {{ currentSong.lyricsBy }}
                </template>
                <template v-else>
                  <template v-if="currentSong.lyricsBy">✍️ {{ locale === 'en' ? 'Lyrics' : 'Text' }}: {{ currentSong.lyricsBy }}</template>
                  <template v-if="currentSong.lyricsBy && currentSong.musicBy"> · </template>
                  <template v-if="currentSong.musicBy">🎼 {{ locale === 'en' ? 'Music' : 'Musik' }}: {{ currentSong.musicBy }}</template>
                </template>
              </div>
              <!-- Shortcut to embed player if no direct audio file uploaded -->
              <div v-if="!currentSong?.audioUrl && currentExternalLink.isEmbeddable" class="pt-2">
                <button
                  type="button"
                  class="btn btn-xs btn-outline btn-secondary rounded-full font-bold px-3 py-1 text-[11px] gap-1 cursor-pointer"
                  @click="playerDisplayMode = 'embed'"
                >
                  <span>🎧</span>
                  <span>{{ locale === 'en' ? `Listen via ${currentExternalLink.providerLabel || 'embedded player'}` : `Lyssna via ${currentExternalLink.providerLabel || 'inbäddad spelare'}` }}</span>
                </button>
              </div>
              <!-- Accessible loading status -->
              <div
                v-if="isAudioLoading"
                role="status"
                aria-live="polite"
                data-testid="jukebox-audio-loading"
                class="mt-2 flex items-center justify-center gap-2 text-xs font-mono text-secondary"
              >
                <span class="loading loading-spinner loading-xs" aria-hidden="true" />
                <span>{{ t('music.loading_track') }}</span>
              </div>

              <!-- Accessible playback error / unavailable / autoplay notice -->
              <div
                v-else-if="playbackStatus === 'error'"
                role="alert"
                data-testid="jukebox-audio-error"
                class="mt-2.5 p-3 rounded-xl bg-error/10 dark:bg-amber-950/50 border border-warning/50 text-left sm:text-center space-y-2"
              >
                <p class="text-xs sm:text-sm font-heading font-bold text-warning leading-snug">
                  {{ t('music.error_heading') }}
                </p>
                <p class="text-xs font-sans text-base-content/90 leading-relaxed">
                  {{ lastAudioError === 'decode_failed' ? t('music.error_decode_message') : t('music.error_message') }}
                </p>
                <div class="pt-0.5 flex flex-wrap items-center justify-center gap-2">
                  <button
                    ref="retryButtonRef"
                    type="button"
                    data-testid="jukebox-retry-btn"
                    :disabled="isAudioLoading"
                    class="btn btn-sm btn-primary rounded-full font-bold px-4 min-h-9 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                    @click="handleRetryTrack"
                  >
                    {{ isAudioLoading ? t('music.retrying') : t('music.retry_button') }}
                  </button>
                </div>
              </div>

              <div
                v-else-if="playbackStatus === 'unavailable'"
                role="status"
                aria-live="polite"
                data-testid="jukebox-audio-unavailable"
                class="mt-2 p-2.5 rounded-xl bg-base-200/80 dark:bg-black/50 border border-primary/25 text-xs font-sans text-base-content/85"
              >
                {{ t('music.unavailable_message') }}
              </div>

              <div
                v-else-if="lastAudioError === 'autoplay_blocked'"
                role="status"
                aria-live="polite"
                data-testid="jukebox-audio-status"
                class="mt-2 p-2 rounded-lg bg-warning/10 border border-warning/40 text-xs font-sans text-warning"
              >
                {{ t('music.autoplay_blocked') }}
              </div>
            </div>

            <!-- Desktop Bottom Right / Mobile Below Track Details: Equalizer & Lyrics Prompter Display -->
            <div class="order-4 md:order-none md:col-start-2 md:row-start-3 space-y-3 bg-base-200/90 dark:bg-neutral/80 p-3.5 sm:p-4 rounded-2xl border border-primary/30 shadow-xl min-w-0 w-full">
              <div v-if="currentSong?.lyrics" class="flex flex-wrap items-center justify-center gap-2">
                <div class="join gunget-join" role="group" :aria-label="locale === 'en' ? 'Display view' : 'Visningsläge'">
                  <button
                    type="button"
                    class="join-item gunget-join-btn px-3 py-1 text-xs font-mono whitespace-nowrap"
                    :class="playerViewTab === 'equalizer' ? 'gunget-join-active' : ''"
                    :aria-pressed="playerViewTab === 'equalizer'"
                    @click="playerViewTab = 'equalizer'"
                  >
                    📊 {{ t('music.equalizer_tab') }}
                  </button>
                  <button
                    type="button"
                    class="join-item gunget-join-btn px-3 py-1 text-xs font-mono flex items-center gap-1 whitespace-nowrap"
                    :class="playerViewTab === 'lyrics' ? 'gunget-join-active' : ''"
                    :aria-pressed="playerViewTab === 'lyrics'"
                    @click="playerViewTab = 'lyrics'"
                  >
                    <span>📜 {{ t('music.rolling_lyrics_tab') }}</span>
                    <span v-if="isAudioPlaying" class="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  </button>
                </div>
                <NuxtLink
                  :to="localePath('/lyrics#' + currentSong.id)"
                  class="tooltip tooltip-top text-[11px] font-mono text-primary hover:underline ml-1"
                  :data-tip="t('music.open_lyrics_book_title')"
                >
                  {{ t('music.book_link') }} ↗
                </NuxtLink>
              </div>

              <!-- TAB 1: Real Web Audio-Driven Analog VU Meter (direct MP3 only; honest standby for embeds) -->
              <MusicAnalogVuMeter
                v-if="playerViewTab === 'equalizer'"
                :is-playing="isAudioPlaying"
                :is-direct-audio="Boolean(currentSong?.audioUrl)"
                :get-level="getAudioAmplitudeLevel"
              />

              <!-- TAB 2: Vintage Rolling Lyrics Teleprompter Screen -->
              <div
                v-else-if="playerViewTab === 'lyrics' && currentSong?.lyrics"
                ref="prompterContainer"
                class="h-36 sm:h-40 bg-[#0c120a] text-[#4ade80] p-3 rounded-xl border-2 border-emerald-500/40 font-mono text-xs overflow-y-auto space-y-1.5 shadow-[inset_0_0_20px_rgba(16,185,129,0.25)] select-none relative"
              >
                <div class="sticky top-0 bg-[#0c120a]/95 backdrop-blur-sm text-[9px] uppercase tracking-widest text-emerald-400/80 border-b border-emerald-500/20 pb-1 flex justify-between items-center z-10">
                  <span class="font-bold text-emerald-300 truncate mr-2">TELEPROMPTER • {{ currentSong.title }}</span>
                  <div class="flex items-center gap-1.5 shrink-0">
                    <span v-if="isIntroPhase" class="flex items-center gap-1 text-amber-300 font-bold animate-pulse">
                      <span>🎸</span>
                      <span>Intro spelas...</span>
                    </span>
                    <span v-else-if="isSoloBreak" class="flex items-center gap-1 text-cyan-300 font-bold animate-pulse">
                      <span>🎷</span>
                      <span>Solo / Paus...</span>
                    </span>
                    <span v-else-if="isAudioPlaying && hasLrcTimestamps" class="flex items-center gap-1 text-emerald-400 font-bold">
                      <span class="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />
                      <span>Live Synk</span>
                    </span>
                    <span v-else-if="isAudioPlaying" class="flex items-center gap-1 text-amber-300 font-bold">
                      <span class="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />
                      <span>{{ t('music.rolling_live') }}</span>
                    </span>
                    <span v-else class="text-base-content/40">{{ t('music.paused') }}</span>
                  </div>
                </div>

                <!-- Intro card indicator if playback is before first line -->
                <div v-if="isIntroPhase" class="p-2.5 rounded-lg bg-amber-950/30 border border-amber-600/30 text-center space-y-1 my-1">
                  <span class="text-xs text-amber-300 font-bold flex items-center justify-center gap-1.5">
                    <span>🎸</span> <span>Musiken rullar igång — sången startar snart!</span>
                  </span>
                  <div class="flex justify-center items-center gap-1 text-amber-400">
                    <span class="w-1.5 h-1.5 rounded-full bg-amber-400 animate-ping" style="animation-delay: 0s;" />
                    <span class="w-1.5 h-1.5 rounded-full bg-amber-400 animate-ping" style="animation-delay: 0.2s;" />
                    <span class="w-1.5 h-1.5 rounded-full bg-amber-400 animate-ping" style="animation-delay: 0.4s;" />
                  </div>
                </div>

                <div
                  v-for="(line, idx) in lyricsLines"
                  :key="line.id"
                  :data-lyric-idx="idx"
                  class="transition-all duration-300 px-1.5 py-0.5 rounded"
                  :class="[
                    line.isHeader
                      ? 'text-amber-400 font-bold text-[10px] mt-2 tracking-wider uppercase bg-amber-950/40 border-l-2 border-amber-500 pl-2'
                      : line.isSolo
                        ? 'text-cyan-300 italic text-[11px] bg-cyan-950/30 border-l-2 border-cyan-500 pl-2 py-1 my-1 font-bold'
                        : Number(idx) === currentLyricIndex && isAudioPlaying
                          ? 'text-amber-200 font-bold bg-emerald-900/70 shadow-[0_0_12px_rgba(74,222,128,0.5)] translate-x-1 scale-[1.01] border-l-2 border-amber-400'
                          : Math.abs(Number(idx) - currentLyricIndex) <= 2 && currentLyricIndex >= 0
                            ? 'text-[#86efac] opacity-90'
                            : 'text-[#4ade80]/60',
                    line.time !== undefined ? 'cursor-pointer hover:bg-emerald-950/40 hover:text-white' : ''
                  ]"
                  :title="line.time !== undefined ? `Klicka för att hoppa till ${formatTime(line.time)}` : undefined"
                  @click="seekToLyricLine(line)"
                >
                  <span v-if="Number(idx) === currentLyricIndex && isAudioPlaying && !line.isHeader" class="text-amber-300 mr-1.5 animate-pulse shrink-0">▶</span>
                  <span>{{ cleanDisplayLine(line.text) || ' ' }}</span>
                </div>
              </div>
            </div>
          </div>

          <!-- VIEW B: EMBEDDED STREAMING PLAYER WITH STATIONARY VINYL COMPANION (PHASE 1B OPTION A) -->
          <div v-else class="relative z-10 space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-2 border-b border-primary/20 pb-3">
              <div class="flex items-center gap-2 min-w-0">
                <span class="badge badge-primary font-mono font-bold shrink-0">{{ currentSong?.code || 'A1' }}</span>
                <span class="font-heading font-bold text-primary text-lg truncate">{{ currentSong?.title }}</span>
                <span v-if="currentExternalLink.providerLabel" class="text-xs text-base-content/60 hidden sm:inline">({{ currentExternalLink.providerLabel }})</span>
              </div>
              <button
                type="button"
                class="btn btn-xs btn-outline btn-secondary rounded-full cursor-pointer shrink-0"
                @click="playerDisplayMode = 'vinyl'"
              >
                ← {{ locale === 'en' ? 'Back to turntable' : 'Tillbaka till skivtallrik' }}
              </button>
            </div>

            <div class="grid grid-cols-1 md:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] gap-5 sm:gap-7 items-center min-w-0">
              <!-- Left: Stationary Companion Vinyl (parked tonearm, honest non-simulated state) -->
              <div class="flex flex-col items-center gap-2 min-w-0">
                <MusicVinylTurntableDeck
                  :is-playing="false"
                  :needle-angle="0"
                  :song="currentSong"
                />
                <span class="text-[11px] font-mono text-base-content/60 text-center">
                  {{ locale === 'en' ? '45 RPM vinyl on standby • Official player active' : '45 RPM-skiva i vila • Officiell spelare aktiv' }}
                </span>
              </div>

              <!-- Right: Official Unobstructed Gated Embed Player -->
              <div class="min-w-0 w-full">
                <MediaEmbedGated
                  v-if="formattedEmbedUrl"
                  :src="formattedEmbedUrl"
                  :title="currentSong?.title"
                  :provider="currentExternalLink.providerLabel || undefined"
                  :direct-url="currentExternalLink.href || undefined"
                />
                <div v-else class="w-full rounded-2xl bg-base-300/80 dark:bg-black/80 border border-primary/30 shadow-2xl text-center py-12 px-4 text-base-content/60 text-xs">
                  {{ locale === 'en' ? 'No embedded player link available for this song.' : 'Ingen inbäddningslänk tillgänglig för denna låt.' }}
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Unavailable Song Deep-Link Notice -->
        <div
          v-if="missingSongDeepLinkNotice"
          role="status"
          class="mt-4 p-3 rounded-xl bg-warning/10 border border-warning/35 flex items-center justify-between gap-3 text-xs"
          data-testid="jukebox-missing-song-notice"
        >
          <span>⚠️ {{ t('music.song_deeplink_missing') }}</span>
          <button type="button" class="btn btn-xs btn-ghost rounded-full" @click="missingSongDeepLinkNotice = false">
            ✕
          </button>
        </div>

        <p
          v-if="queueFullNotice"
          role="status"
          class="mt-3 px-3 py-1.5 rounded-lg bg-warning/15 border border-warning/40 text-warning text-xs font-mono font-bold"
          data-testid="jukebox-queue-full-notice"
        >
          {{ locale === 'en' ? 'Queue is full (max 50 tracks). Remove a track to add more.' : 'Kön är full (max 50 låtar). Ta bort en låt för att lägga till fler.' }}
        </p>

        <!-- COLLAPSIBLE VINTAGE SELECTION QUEUE (BookingForm collapse-arrow style) -->
        <div
          class="mt-4 collapse collapse-arrow bg-base-200/60 dark:bg-black/40 border border-primary/25 rounded-xl"
          :class="{ 'collapse-open': isQueueDrawerOpen }"
          data-testid="jukebox-queue-collapse"
        >
          <input
            v-model="isQueueDrawerOpen"
            type="checkbox"
            :aria-label="t('music.queue_title')"
            data-testid="jukebox-queue-toggle"
          >
          <div class="collapse-title text-xs font-bold text-primary flex items-center justify-between gap-2 py-3 min-h-0">
            <span class="flex items-center gap-2">
              <span aria-hidden="true">📋</span>
              <span>
                {{
                  queuedSongs.length > 0
                    ? t('music.queue_header_count', { count: queuedSongs.length })
                    : t('music.queue_header_empty')
                }}
              </span>
            </span>
          </div>
          <div class="collapse-content space-y-3 pt-1">
            <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span class="font-mono text-[11px] text-base-content/65">
                {{ t('music.queue_hint') }}
              </span>
              <div class="flex items-center gap-2">
                <button
                  type="button"
                  class="btn btn-xs font-mono rounded-lg cursor-pointer"
                  :class="isShuffleEnabled ? 'btn-primary font-bold' : 'btn-outline border-primary/30 text-base-content/80'"
                  :aria-pressed="isShuffleEnabled"
                  data-testid="jukebox-shuffle-btn"
                  @click="isShuffleEnabled = !isShuffleEnabled"
                >
                  🔀 {{ isShuffleEnabled ? t('music.shuffle_on') : t('music.shuffle_off') }}
                </button>
                <button
                  v-if="queuedSongs.length > 0"
                  type="button"
                  class="btn btn-xs font-mono rounded-lg cursor-pointer"
                  :class="confirmClearQueue ? 'btn-error text-error-content font-bold' : 'btn-outline btn-error'"
                  data-testid="jukebox-clear-queue-btn"
                  @click="handleClearQueueClick"
                >
                  {{ confirmClearQueue ? t('music.queue_clear_confirm') : t('music.queue_clear') }}
                </button>
              </div>
            </div>

            <div
              v-if="queuedSongs.length === 0"
              data-testid="jukebox-queue-empty"
            >
              <VintageEmptyState
                variant="record-sleeve"
                :title="t('music.queue_header_empty')"
                :description="t('music.queue_empty_message')"
              />
            </div>

            <ol v-else class="space-y-1.5" data-testid="jukebox-queue-list">
              <li
                v-for="entry in queuedSongs"
                :key="`${entry.song.id}-${entry.queueIndex}`"
                class="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-base-300/60 border border-primary/15 text-xs"
              >
                <div class="flex items-center gap-2 min-w-0">
                  <span class="badge badge-xs badge-primary font-mono font-bold shrink-0">{{ entry.song.code }}</span>
                  <span class="font-bold truncate">{{ entry.song.title }}</span>
                </div>
                <div class="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    class="btn btn-ghost btn-xs btn-square font-mono"
                    :disabled="entry.queueIndex === 0"
                    :aria-label="locale === 'en' ? 'Move up' : 'Flytta upp'"
                    @click="moveInQueue(entry.queueIndex, -1)"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost btn-xs btn-square font-mono"
                    :disabled="entry.queueIndex === queuedSongs.length - 1"
                    :aria-label="locale === 'en' ? 'Move down' : 'Flytta ner'"
                    @click="moveInQueue(entry.queueIndex, 1)"
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost btn-xs btn-square text-error font-mono"
                    :aria-label="locale === 'en' ? 'Remove from queue' : 'Ta bort från kön'"
                    @click="removeFromQueue(entry.queueIndex)"
                  >
                    ✕
                  </button>
                </div>
              </li>
            </ol>
          </div>
        </div>

        <!-- JUKEBOX INTERACTIVE KEYPAD & COIN SLOT -->
        <div class="mt-6 p-4 sm:p-6 rounded-3xl bg-base-300/80 dark:bg-base-300/40 border border-primary/25 flex flex-col md:flex-row items-center justify-between gap-6">
          <!-- Left: Keypad Push Buttons (A1, A2, B1, B2...) -->
          <div class="space-y-2 w-full md:w-auto">
            <div class="text-[11px] font-mono font-bold uppercase tracking-wider text-secondary flex items-center gap-1.5">
              <span>🎛️</span> {{ t('music.keypad') }}
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <button
                v-for="song in songsWithCodes"
                :key="song.id"
                type="button"
                class="min-w-12 min-h-11 px-3.5 py-2 rounded-xl font-mono font-bold text-xs sm:text-sm border-2 transition-all shadow active:scale-90 cursor-pointer"
                :class="
                  activeSongId === song.id
                    ? 'bg-primary text-neutral border-primary ring-2 ring-primary/50 shadow-primary/40 font-black'
                    : 'bg-base-200 text-base-content border-primary/30 hover:bg-primary hover:text-neutral hover:border-primary'
                "
                @click="playByCode(song.code)"
              >
                {{ song.code }}
              </button>
            </div>
          </div>

          <!-- Right: Interactive Coin Slot & Playful Non-Blocking Credit Status -->
          <div class="flex items-center gap-4 bg-base-200/95 dark:bg-neutral/90 px-4 py-3 rounded-2xl border border-primary/30 shadow-inner">
            <div class="flex flex-col items-end gap-1 text-right">
              <span class="text-[9px] font-mono uppercase tracking-widest text-secondary font-bold">
                {{ credits === 0 ? t('music.coin_nudge_free') : t('music.free_play') }}
              </span>
              <div class="flex items-center gap-1.5" data-testid="jukebox-credits-count">
                <span class="text-[10px] font-mono font-bold text-primary/80 uppercase">{{ t('music.credits') }}</span>
                <span class="gunget-odo-box" :aria-label="`${t('music.credits')}: ${credits}`">
                  <span v-for="(digit, dIdx) in creditDigits" :key="dIdx" class="gunget-odo-digit">{{ digit }}</span>
                </span>
              </div>
            </div>

            <button
              type="button"
              class="btn btn-secondary btn-sm rounded-full font-bold shadow hover:scale-105 active:scale-95 transition-transform flex items-center gap-1.5 cursor-pointer"
              :class="[
                coinAnimation ? 'ring-4 ring-secondary animate-bounce' : '',
                (credits === 0 || (!isAudioPlaying && !coinAnimation)) ? 'gunget-amber-aura' : '',
              ]"
              @click="insertCoin"
            >
              <span>🪙</span>
              <span>{{ t('music.insert_coin') }}</span>
            </button>
          </div>
        </div>

        <!-- JUKEBOX TITLE STRIPS (TITELREMSOR) -->
        <MusicJukeboxTitleStrips
          v-model:song-filter="songFilter"
          :songs="filteredSongs"
          :active-song-id="activeSongId"
          :is-audio-playing="isAudioPlaying"
          :queued-counts="queuedCounts"
          @select="selectSong"
          @toggle-play="togglePlay"
          @enqueue="addSongToQueue"
        />
      </div>

      <!-- AUTHENTIC GAFFER-TAPED STAGE SETLIST & REPERTOIRE (Lazy-loaded component) -->
      <LazyStageFloorSetlist :grouped-setlist="groupedSetlist" />
    </div>

    <!-- Contextual Mobile Dock (Option A + Menu) -->
    <nav
      :aria-label="locale === 'en' ? 'Jukebox controls' : 'Jukeboxkontroller'"
      class="dock dock-sm fixed inset-x-0 bottom-0 z-50 border-t border-primary/25 bg-base-100/95 backdrop-blur-md text-base-content/80 lg:hidden shadow-2xl"
    >
      <button type="button" class="hover:text-primary cursor-pointer" @click="prevTrack">
        <span class="text-base leading-none" aria-hidden="true">⏮</span>
        <span class="dock-label font-bold">{{ locale === 'en' ? 'Prev' : 'Föreg.' }}</span>
      </button>
      <button
        type="button"
        class="hover:text-primary cursor-pointer"
        :class="isAudioPlaying ? 'dock-active text-primary!' : ''"
        :aria-pressed="isAudioPlaying"
        @click="togglePlay()"
      >
        <span class="text-base leading-none" aria-hidden="true">{{ isAudioPlaying ? '⏸' : '▶' }}</span>
        <span class="dock-label font-bold">
          {{ isAudioPlaying ? (locale === 'en' ? 'Pause' : 'Pausa') : (locale === 'en' ? 'Play' : 'Spela') }}
        </span>
      </button>
      <button type="button" class="hover:text-primary cursor-pointer" @click="nextTrack">
        <span class="text-base leading-none" aria-hidden="true">⏭</span>
        <span class="dock-label font-bold">{{ locale === 'en' ? 'Next' : 'Nästa' }}</span>
      </button>
      <button
        type="button"
        class="hover:text-primary cursor-pointer"
        :class="playerViewTab === 'lyrics' ? 'dock-active text-primary!' : ''"
        :aria-pressed="playerViewTab === 'lyrics'"
        @click="toggleMobileLyricsDock"
      >
        <span class="text-base leading-none" aria-hidden="true">📜</span>
        <span class="dock-label font-bold">{{ locale === 'en' ? 'Lyrics' : 'Text' }}</span>
      </button>
      <button
        type="button"
        class="hover:text-primary cursor-pointer"
        :class="isMobileMenuOpen ? 'dock-active text-primary!' : ''"
        :aria-expanded="isMobileMenuOpen"
        @click="isMobileMenuOpen = !isMobileMenuOpen"
      >
        <span class="text-base leading-none" aria-hidden="true">☰</span>
        <span class="dock-label font-bold">{{ locale === 'en' ? 'Menu' : 'Meny' }}</span>
      </button>
    </nav>
  </div>
</template>

