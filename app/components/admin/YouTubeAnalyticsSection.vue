<script setup lang="ts">
import {
  formatYouTubeCount,
  sortAdminYouTubeVideos,
  type AdminYouTubeSortKey,
} from '~/utils/youtubeStats'
import { DEFAULT_TIMELINE_TIMEZONE, formatCalendarIsoDate } from '~/utils/timelineGroups'

interface YouTubeChannelStats {
  channelId: string
  subscriberCount: number | null
  hiddenSubscriberCount: boolean
  viewCount: number | null
  videoCount: number | null
  syncedAt: number
}

interface YouTubeSyncSummary {
  status: 'updated' | 'partial' | 'missing_api_key' | 'quota_exceeded' | 'invalid_api_key' | 'failed' | 'in_progress' | 'cooldown'
  trigger: 'cron' | 'manual'
  lastAttemptedAt: number
  lastSucceededAt: number | null
  updatedCount: number
  unavailableCount: number
  failedCount: number
  totalEligible: number
  batchCount: number
  channelUpdated: boolean
  messageSv: string
  errorCode: string | null
}

interface YouTubeAdminVideoRow {
  id: string
  youtubeId: string
  categoryId: string | null
  title: string
  url: string
  thumbnailUrl: string | null
  publishedAt: string | number | Date | null
  isActive: boolean
  sortOrder: number
  youtubeViewCount: number | null
  youtubeLikeCount: number | null
  youtubeCommentCount: number | null
  youtubeStatsSyncedAt: string | number | Date | null
}

interface YouTubeAdminStatsResponse {
  channel: YouTubeChannelStats | null
  sync: {
    hasApiKey: boolean
    syncInProgress: boolean
    cooldownUntil: number | null
    cooldownRemainingMs: number
    lastSync: YouTubeSyncSummary | null
  }
  categories: Array<{ id: string; slug: string; nameSv: string; nameEn: string }>
  videos: YouTubeAdminVideoRow[]
}

const emit = defineEmits<{
  (e: 'notify', message: string): void
}>()

const INITIAL_LOAD_TIMEOUT_MS = 10000
const SYNC_POLL_INTERVAL_MS = 2500
const STATUS_POLL_TIMEOUT_MS = 8000
const MANUAL_REFRESH_TIMEOUT_MS = 35000
const MAX_SYNC_POLL_ATTEMPTS = 60
const MAX_CONSECUTIVE_POLL_ERRORS = 5

let activeInitialAbortController: AbortController | null = null
let activePollAbortController: AbortController | null = null
let activeRefreshAbortController: AbortController | null = null

class RequestTimeoutError extends Error {
  readonly isTimeout = true
  constructor(message = 'Förfrågan överskred tidsgränsen.') {
    super(message)
    this.name = 'RequestTimeoutError'
  }
}

async function fetchWithBoundedTimeout<T>(
  url: string,
  options: { method?: 'GET' | 'POST'; headers?: Record<string, string> },
  timeoutMs: number,
  slot: 'initial' | 'poll' | 'refresh',
): Promise<T> {
  const controller = new AbortController()
  if (slot === 'initial') {
    activeInitialAbortController?.abort()
    activeInitialAbortController = controller
  } else if (slot === 'poll') {
    activePollAbortController?.abort()
    activePollAbortController = controller
  } else {
    activeRefreshAbortController?.abort()
    activeRefreshAbortController = controller
  }

  let timedOut = false
  const timeoutId = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  try {
    return await $fetch<T>(url, {
      ...options,
      signal: controller.signal,
      retry: 0,
    })
  } catch (err: unknown) {
    if (timedOut) {
      throw new RequestTimeoutError()
    }
    throw err
  } finally {
    clearTimeout(timeoutId)
    if (slot === 'initial' && activeInitialAbortController === controller) {
      activeInitialAbortController = null
    } else if (slot === 'poll' && activePollAbortController === controller) {
      activePollAbortController = null
    } else if (slot === 'refresh' && activeRefreshAbortController === controller) {
      activeRefreshAbortController = null
    }
  }
}

const {
  data: ytData,
  status: loadStatus,
} = await useAsyncData<YouTubeAdminStatsResponse>('admin-youtube-stats', () =>
  fetchWithBoundedTimeout<YouTubeAdminStatsResponse>(
    '/api/admin/youtube/stats',
    { headers: { 'Cache-Control': 'no-cache' } },
    INITIAL_LOAD_TIMEOUT_MS,
    'initial',
  ),
)

const isRefreshing = ref(false)
const isReconciling = ref(false)
const cooldownUntilMs = ref<number | null>(null)
const cooldownSecondsLeft = ref(0)
const isPollingSync = ref(false)
const pollTimedOut = ref(false)
const wasWaitingForExternalSync = ref(false)
const actionFeedback = ref<{ type: 'success' | 'warning' | 'error' | 'info'; text: string } | null>(null)

let cooldownTimer: ReturnType<typeof setInterval> | null = null
let pollTimer: ReturnType<typeof setTimeout> | null = null
let pollRequestInFlight = false
let pollAttempts = 0
let consecutivePollErrors = 0
let isUnmounted = false

const fetchLatestStatsBounded = (slot: 'poll' | 'refresh' = 'poll') =>
  fetchWithBoundedTimeout<YouTubeAdminStatsResponse>(
    '/api/admin/youtube/stats',
    { headers: { 'Cache-Control': 'no-cache' } },
    STATUS_POLL_TIMEOUT_MS,
    slot,
  )

const updateCooldownSecondsLeft = () => {
  if (!cooldownUntilMs.value) {
    cooldownSecondsLeft.value = 0
    return
  }
  const remaining = Math.ceil((cooldownUntilMs.value - Date.now()) / 1000)
  if (remaining <= 0) {
    cooldownUntilMs.value = null
    cooldownSecondsLeft.value = 0
  } else {
    cooldownSecondsLeft.value = remaining
  }
}

const syncCooldownFromData = () => {
  const remainingMs = ytData.value?.sync?.cooldownRemainingMs ?? 0
  cooldownUntilMs.value = remainingMs > 0 ? Date.now() + remainingMs : null
  updateCooldownSecondsLeft()
}

const stopSyncPolling = () => {
  isPollingSync.value = false
  if (pollTimer) {
    clearTimeout(pollTimer)
    pollTimer = null
  }
  if (activePollAbortController) {
    activePollAbortController.abort()
    activePollAbortController = null
  }
}

const scheduleNextPoll = () => {
  if (isUnmounted || !isPollingSync.value) return
  if (pollTimer) {
    clearTimeout(pollTimer)
    pollTimer = null
  }
  if (typeof document !== 'undefined' && document.hidden) {
    return
  }
  pollTimer = setTimeout(() => {
    pollTimer = null
    void pollSyncStatusOnce()
  }, SYNC_POLL_INTERVAL_MS)
}

const applyCompletedSyncFeedback = (fresh: YouTubeAdminStatsResponse) => {
  const status = fresh.sync.lastSync?.status
  const msg = fresh.sync.lastSync?.messageSv || 'YouTube-statistik har uppdaterats.'
  const type = status === 'updated'
    ? 'success'
    : status === 'partial' || status === 'missing_api_key'
      ? 'warning'
      : status
        ? 'error'
        : 'info'
  actionFeedback.value = { type, text: msg }
  emit('notify', msg)
}

const pollSyncStatusOnce = async () => {
  if (isUnmounted || !isPollingSync.value || pollRequestInFlight || isRefreshing.value) return
  if (typeof document !== 'undefined' && document.hidden) return

  pollRequestInFlight = true
  try {
    const fresh = await fetchLatestStatsBounded()
    if (isUnmounted) return

    ytData.value = fresh
    consecutivePollErrors = 0

    if (!fresh.sync.syncInProgress) {
      stopSyncPolling()
      pollTimedOut.value = false
      if (wasWaitingForExternalSync.value) {
        wasWaitingForExternalSync.value = false
        applyCompletedSyncFeedback(fresh)
      }
      return
    }

    pollAttempts += 1
    if (pollAttempts >= MAX_SYNC_POLL_ATTEMPTS) {
      stopSyncPolling()
      pollTimedOut.value = true
      wasWaitingForExternalSync.value = false
      actionFeedback.value = {
        type: 'warning',
        text: 'Synkroniseringen tog längre tid än väntat. Du kan försöka uppdatera igen.',
      }
      return
    }

    scheduleNextPoll()
  } catch {
    if (isUnmounted || !isPollingSync.value) return
    consecutivePollErrors += 1
    if (consecutivePollErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
      stopSyncPolling()
      pollTimedOut.value = true
      wasWaitingForExternalSync.value = false
      actionFeedback.value = {
        type: 'error',
        text: 'Kunde inte kontrollera synkroniseringsstatus just nu. Försök uppdatera igen om en stund.',
      }
      return
    }
    scheduleNextPoll()
  } finally {
    pollRequestInFlight = false
  }
}

const startSyncPolling = () => {
  if (isUnmounted || isPollingSync.value) return
  isPollingSync.value = true
  pollTimedOut.value = false
  pollAttempts = 0
  consecutivePollErrors = 0
  wasWaitingForExternalSync.value = true
  scheduleNextPoll()
}

const reconcileStatusAfterUncertainRefresh = async () => {
  if (isUnmounted) return
  isReconciling.value = true
  actionFeedback.value = {
    type: 'info',
    text: 'Förfrågan tog längre tid än väntat. Kontrollerar om uppdateringen fortfarande pågår på servern...',
  }
  try {
    const fresh = await fetchLatestStatsBounded()
    if (isUnmounted) return
    ytData.value = fresh
    if (fresh.sync.syncInProgress) {
      startSyncPolling()
    } else {
      pollTimedOut.value = false
      applyCompletedSyncFeedback(fresh)
    }
  } catch {
    if (isUnmounted) return
    // Start bounded polling to recover safely without triggering a duplicate POST refresh
    startSyncPolling()
  } finally {
    isReconciling.value = false
  }
}

const handleVisibilityOrFocus = () => {
  updateCooldownSecondsLeft()
  if (typeof document !== 'undefined' && document.hidden) {
    if (pollTimer) {
      clearTimeout(pollTimer)
      pollTimer = null
    }
    return
  }
  if (isPollingSync.value && !pollRequestInFlight) {
    void pollSyncStatusOnce()
  }
}

watch(
  ytData,
  (next) => {
    syncCooldownFromData()
    if (!import.meta.client) return
    if (next?.sync?.syncInProgress) {
      if (!isRefreshing.value && !pollTimedOut.value) {
        startSyncPolling()
      }
    } else {
      stopSyncPolling()
      pollTimedOut.value = false
    }
  },
  { immediate: true },
)

onMounted(() => {
  isUnmounted = false
  updateCooldownSecondsLeft()
  cooldownTimer = setInterval(updateCooldownSecondsLeft, 1000)
  document.addEventListener('visibilitychange', handleVisibilityOrFocus)
  window.addEventListener('focus', handleVisibilityOrFocus)
  if (ytData.value?.sync?.syncInProgress && !isRefreshing.value) {
    startSyncPolling()
  }
})

onBeforeUnmount(() => {
  isUnmounted = true
  stopSyncPolling()
  if (activeInitialAbortController) {
    activeInitialAbortController.abort()
    activeInitialAbortController = null
  }
  if (activeRefreshAbortController) {
    activeRefreshAbortController.abort()
    activeRefreshAbortController = null
  }
  if (cooldownTimer) {
    clearInterval(cooldownTimer)
    cooldownTimer = null
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleVisibilityOrFocus)
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('focus', handleVisibilityOrFocus)
  }
})

const isSyncBusy = computed(() =>
  isRefreshing.value
  || isReconciling.value
  || (Boolean(ytData.value?.sync?.syncInProgress) && !pollTimedOut.value),
)

const triggerManualRefresh = async () => {
  if (isSyncBusy.value || cooldownSecondsLeft.value > 0) return

  isRefreshing.value = true
  pollTimedOut.value = false
  wasWaitingForExternalSync.value = false
  stopSyncPolling()
  actionFeedback.value = null
  let timedOutLocally = false
  try {
    const res = await fetchWithBoundedTimeout<{ success: boolean; result: YouTubeSyncSummary }>(
      '/api/admin/youtube/stats/refresh',
      { method: 'POST' },
      MANUAL_REFRESH_TIMEOUT_MS,
      'refresh',
    )
    if (isUnmounted) return
    let reloaded = false
    try {
      const fresh = await fetchLatestStatsBounded('refresh')
      if (!isUnmounted) {
        ytData.value = fresh
        reloaded = true
      }
    } catch {
      if (!isUnmounted) {
        try {
          const fallbackFresh = await fetchLatestStatsBounded('refresh')
          if (!isUnmounted) {
            ytData.value = fallbackFresh
            reloaded = true
          }
        } catch {
          // Bounded fallback also failed; preserve existing cached UI data without misreporting sync failure
        }
      }
    }
    if (isUnmounted) return
    if (!reloaded && ytData.value) {
      ytData.value = {
        ...ytData.value,
        sync: {
          ...ytData.value.sync,
          syncInProgress: false,
          lastSync: res.result ?? ytData.value.sync.lastSync,
        },
      }
    }
    const syncMsg = res.result?.messageSv || 'YouTube-statistik har uppdaterats.'
    const syncSucceeded = res.result?.status === 'updated'
      || res.result?.status === 'partial'
      || res.result?.status === 'missing_api_key'
    const msg = reloaded
      ? syncMsg
      : syncSucceeded
        ? `${syncMsg} De uppdaterade siffrorna kunde dock inte läsas in i vyn just nu – tidigare visad statistik behålls.`
        : syncMsg
    const type = !reloaded && syncSucceeded
      ? 'warning'
      : res.result?.status === 'updated'
        ? 'success'
        : res.result?.status === 'partial' || res.result?.status === 'missing_api_key'
          ? 'warning'
          : 'error'
    actionFeedback.value = { type, text: msg }
    emit('notify', msg)
  } catch (err: unknown) {
    if (isUnmounted) return
    if (err instanceof RequestTimeoutError) {
      timedOutLocally = true
      isRefreshing.value = false
      await reconcileStatusAfterUncertainRefresh()
      return
    }
    const fetchErr = err as { statusCode?: number; data?: { message?: string; data?: { retryAfterMs?: number } }; message?: string }
    const retryAfterMs = fetchErr?.data?.data?.retryAfterMs
    if (fetchErr?.statusCode === 429 && typeof retryAfterMs === 'number') {
      cooldownUntilMs.value = Date.now() + retryAfterMs
      updateCooldownSecondsLeft()
    }
    const msg = fetchErr?.data?.message || fetchErr?.message || 'Kunde inte uppdatera YouTube-statistik just nu.'
    actionFeedback.value = {
      type: fetchErr?.statusCode === 429 || fetchErr?.statusCode === 409 ? 'warning' : 'error',
      text: msg,
    }
    emit('notify', `⚠️ ${msg}`)
    try {
      const fresh = await fetchLatestStatsBounded()
      if (!isUnmounted) {
        ytData.value = fresh
      }
    } catch {
      // Ignore secondary refresh error; polling below will handle recovery if 409
    }
    if (!isUnmounted && (fetchErr?.statusCode === 409 || ytData.value?.sync?.syncInProgress)) {
      startSyncPolling()
    }
  } finally {
    if (!timedOutLocally) {
      isRefreshing.value = false
    }
  }
}

const statusPresentation = computed(() => {
  const sync = ytData.value?.sync
  if (isSyncBusy.value) {
    return {
      label: 'Uppdatering pågår',
      dotClass: 'status-info animate-pulse',
      badgeClass: 'badge-info',
      alertClass: 'alert-info',
    }
  }
  if (sync && !sync.hasApiKey) {
    return {
      label: 'API-nyckel saknas',
      dotClass: 'status-warning',
      badgeClass: 'badge-warning',
      alertClass: 'alert-warning',
    }
  }
  const code = sync?.lastSync?.status
  if (code === 'updated') {
    return {
      label: 'Uppdaterad',
      dotClass: 'status-success',
      badgeClass: 'badge-success',
      alertClass: 'alert-success',
    }
  }
  if (code === 'partial') {
    return {
      label: 'Delvis uppdaterad',
      dotClass: 'status-warning',
      badgeClass: 'badge-warning',
      alertClass: 'alert-warning',
    }
  }
  if (code === 'quota_exceeded') {
    return {
      label: 'Kvoten är förbrukad',
      dotClass: 'status-error',
      badgeClass: 'badge-error',
      alertClass: 'alert-error',
    }
  }
  if (code === 'missing_api_key') {
    return {
      label: 'API-nyckel saknas',
      dotClass: 'status-warning',
      badgeClass: 'badge-warning',
      alertClass: 'alert-warning',
    }
  }
  if (code === 'invalid_api_key' || code === 'failed') {
    return {
      label: 'Kunde inte hämta statistiken',
      dotClass: 'status-error',
      badgeClass: 'badge-error',
      alertClass: 'alert-error',
    }
  }
  return {
    label: 'Inte synkad ännu',
    dotClass: 'status-neutral',
    badgeClass: 'badge-ghost',
    alertClass: 'alert-info',
  }
})

const formatSvCount = (val: number | null | undefined) => formatYouTubeCount(val, 'sv') ?? '–'

const formatSvDateTime = (ts: string | number | Date | null | undefined) => {
  if (!ts) return '–'
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return '–'
  return d.toLocaleString('sv-SE', {
    dateStyle: 'short',
    timeStyle: 'short',
  })
}

const formatSvDate = (ts: string | number | Date | null | undefined) => {
  if (!ts) return '–'
  return formatCalendarIsoDate(ts, DEFAULT_TIMELINE_TIMEZONE) || '–'
}

// Table search, category filter, and sorting
const searchQuery = ref('')
const selectedCategory = ref<string>('all')
type TableSortKey = AdminYouTubeSortKey
const sortKey = ref<TableSortKey>('views')
const sortDir = ref<'desc' | 'asc'>('desc')

const toggleSort = (key: TableSortKey) => {
  if (sortKey.value === key) {
    sortDir.value = sortDir.value === 'desc' ? 'asc' : 'desc'
  } else {
    sortKey.value = key
    sortDir.value = key === 'title' ? 'asc' : 'desc'
  }
}

const categoryNameById = computed(() => {
  const map = new Map<string, string>()
  for (const cat of ytData.value?.categories || []) {
    map.set(cat.id, cat.nameSv)
  }
  return map
})

const filteredAndSortedVideos = computed(() => {
  let list = [...(ytData.value?.videos || [])]

  if (selectedCategory.value === 'uncategorized') {
    list = list.filter((v) => !v.categoryId)
  } else if (selectedCategory.value !== 'all') {
    list = list.filter((v) => v.categoryId === selectedCategory.value)
  }

  const q = searchQuery.value.trim().toLowerCase()
  if (q) {
    list = list.filter(
      (v) => v.title.toLowerCase().includes(q) || v.youtubeId.toLowerCase().includes(q),
    )
  }

  return sortAdminYouTubeVideos(list, sortKey.value, sortDir.value)
})

const sortIndicator = (key: TableSortKey) => {
  if (sortKey.value !== key) return '↕'
  return sortDir.value === 'desc' ? '↓' : '↑'
}
</script>

<template>
  <section
    class="bg-base-200/60 p-5 sm:p-6 rounded-3xl border border-primary/25 shadow-lg space-y-5"
    aria-labelledby="youtube-analytics-heading"
    data-testid="youtube-analytics-section"
  >
    <!-- Section Header + Manual Refresh -->
    <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-primary/15 pb-4">
      <div class="space-y-1">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="badge badge-outline badge-primary font-mono text-[11px] font-bold uppercase tracking-wider">
            Statistik från YouTube
          </span>
          <span
            class="badge badge-sm font-mono font-bold gap-1.5"
            :class="statusPresentation.badgeClass"
            data-testid="youtube-sync-status-badge"
          >
            <span class="status status-xs" :class="statusPresentation.dotClass" aria-hidden="true" />
            <span>{{ statusPresentation.label }}</span>
          </span>
        </div>
        <h2 id="youtube-analytics-heading" class="font-heading text-xl sm:text-2xl font-bold text-primary">
          YouTube-statistik &amp; Kanalöversikt
        </h2>
        <p class="text-xs text-base-content/70 max-w-2xl">
          Officiell statistik hämtad via YouTube Data API v3 (synkas automatiskt en gång per dygn). Siffrorna nedan är separata från hemsidans egen besöksstatistik.
        </p>
      </div>

      <div class="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          class="btn btn-primary btn-sm rounded-xl font-bold flex items-center gap-2 cursor-pointer"
          :disabled="isSyncBusy || cooldownSecondsLeft > 0"
          data-testid="youtube-manual-refresh-btn"
          @click="triggerManualRefresh"
        >
          <span v-if="isSyncBusy" class="loading loading-spinner loading-xs" />
          <span v-else aria-hidden="true">↻</span>
          <span v-if="isSyncBusy">Uppdaterar...</span>
          <span v-else-if="cooldownSecondsLeft > 0">Vänta {{ cooldownSecondsLeft }}s</span>
          <span v-else>Uppdatera YouTube-statistik</span>
        </button>
      </div>
    </div>

    <!-- Loading Skeleton -->
    <div v-if="loadStatus === 'pending' && !ytData" class="space-y-4" role="status" aria-label="Hämtar YouTube-statistik">
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div v-for="n in 4" :key="n" class="skeleton h-24 rounded-2xl" />
      </div>
      <div class="skeleton h-40 rounded-2xl" />
    </div>

    <!-- Load Error -->
    <div v-else-if="loadStatus === 'error'" class="alert alert-error text-xs" role="alert">
      <span>Kunde inte hämta YouTube-statistiken från servern. Försök igen om en stund.</span>
    </div>

    <template v-else-if="ytData">
      <!-- Missing API Key Alert -->
      <div
        v-if="!ytData.sync.hasApiKey"
        class="alert alert-warning text-xs rounded-2xl border border-warning/40"
        role="status"
        data-testid="youtube-missing-api-key-alert"
      >
        <div class="space-y-1">
          <div class="font-bold">YouTube API-nyckel saknas i servermiljön</div>
          <p class="opacity-90">
            Lägg till miljövariabeln <code class="font-mono font-bold">YOUTUBE_API_KEY</code> i driftmiljön (t.ex. Vercel) för att aktivera automatisk och manuell hämtning av visningar, gilla-markeringar, kommentarer och kanalstatistik. Vanlig import av nya videor via YouTubes XML-flöde påverkas inte.
          </p>
        </div>
      </div>

      <!-- Manual Refresh Action Feedback -->
      <div
        v-if="actionFeedback"
        class="alert text-xs rounded-2xl"
        :class="{
          'alert-success': actionFeedback.type === 'success',
          'alert-warning': actionFeedback.type === 'warning',
          'alert-error': actionFeedback.type === 'error',
          'alert-info': actionFeedback.type === 'info',
        }"
        role="status"
        data-testid="youtube-action-feedback"
      >
        <span>{{ actionFeedback.text }}</span>
      </div>

      <!-- 1. Official Channel Overview (Customized DaisyUI Stats) -->
      <div class="space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="font-heading text-sm sm:text-base font-bold text-primary">
            Officiell kanalöversikt (YouTube)
          </h3>
          <span class="text-[11px] font-mono text-base-content/60">
            Gäller hela YouTube-kanalen – inte bara videor listade på hemsidan
          </span>
        </div>

        <div
          class="stats stats-vertical sm:stats-horizontal w-full bg-base-100/80 border border-primary/20 rounded-2xl shadow-sm"
          data-testid="youtube-channel-stats"
        >
          <div class="stat py-3.5 px-4">
            <div class="stat-title text-xs font-mono uppercase text-base-content/65">Prenumeranter</div>
            <div class="stat-value font-heading text-2xl sm:text-3xl text-primary tabular-nums" data-testid="yt-channel-subscribers">
              <template v-if="ytData.channel?.hiddenSubscriberCount">
                Dold
              </template>
              <template v-else>
                {{ formatSvCount(ytData.channel?.subscriberCount) }}
              </template>
            </div>
            <div class="stat-desc text-[11px] font-mono">
              {{ ytData.channel?.hiddenSubscriberCount ? 'Dold i kanalens inställningar' : 'Avrundas av YouTube' }}
            </div>
          </div>

          <div class="stat py-3.5 px-4">
            <div class="stat-title text-xs font-mono uppercase text-base-content/65">Totala kanalvisningar</div>
            <div class="stat-value font-heading text-2xl sm:text-3xl text-secondary tabular-nums" data-testid="yt-channel-views">
              {{ formatSvCount(ytData.channel?.viewCount) }}
            </div>
            <div class="stat-desc text-[11px] font-mono">Hela kanalen på YouTube</div>
          </div>

          <div class="stat py-3.5 px-4">
            <div class="stat-title text-xs font-mono uppercase text-base-content/65">Offentliga videor</div>
            <div class="stat-value font-heading text-2xl sm:text-3xl text-primary tabular-nums" data-testid="yt-channel-videos">
              {{ formatSvCount(ytData.channel?.videoCount) }}
            </div>
            <div class="stat-desc text-[11px] font-mono">
              {{ ytData.videos.length }} registrerade på hemsidan
            </div>
          </div>

          <div class="stat py-3.5 px-4">
            <div class="stat-title text-xs font-mono uppercase text-base-content/65">Senast uppdaterad</div>
            <div class="stat-value font-mono text-base sm:text-lg text-base-content tabular-nums pt-1" data-testid="yt-channel-synced-at">
              {{ formatSvDateTime(ytData.channel?.syncedAt ?? ytData.sync.lastSync?.lastSucceededAt) }}
            </div>
            <div class="stat-desc text-[11px] font-mono">Källa: YouTube Data API v3</div>
          </div>
        </div>
      </div>

      <!-- 2. Synchronization Status Summary -->
      <div
        class="p-4 rounded-2xl bg-base-100/70 border border-primary/15 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs"
        data-testid="youtube-sync-details"
      >
        <div class="space-y-1">
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px]">
            <span>
              <strong>Senast lyckad:</strong> {{ formatSvDateTime(ytData.sync.lastSync?.lastSucceededAt) }}
            </span>
            <span>
              <strong>Senaste försök:</strong> {{ formatSvDateTime(ytData.sync.lastSync?.lastAttemptedAt) }}
            </span>
            <span v-if="ytData.sync.lastSync">
              <strong>Uppdaterade:</strong> {{ ytData.sync.lastSync.updatedCount }} / {{ ytData.sync.lastSync.totalEligible }}
            </span>
            <span v-if="ytData.sync.lastSync && (ytData.sync.lastSync.unavailableCount > 0 || ytData.sync.lastSync.failedCount > 0)" class="text-warning font-bold">
              Otillgängliga/misslyckade: {{ ytData.sync.lastSync.unavailableCount + ytData.sync.lastSync.failedCount }}
            </span>
          </div>
          <p v-if="ytData.sync.lastSync?.messageSv" class="text-base-content/75">
            {{ ytData.sync.lastSync.messageSv }}
          </p>
        </div>

        <NuxtLink to="/admin/videos" class="btn btn-ghost btn-xs text-primary font-bold shrink-0">
          Hantera videor →
        </NuxtLink>
      </div>

      <!-- 3. Registered Videos Performance Table -->
      <div class="space-y-3">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 class="font-heading text-base font-bold text-primary">
              Videostatistik för hemsidans registrerade videor
            </h3>
            <p class="text-[11px] text-base-content/65">
              Visar sparad YouTube-statistik per registrerad video. Tomt streck (–) innebär att statistiken saknas eller är dold på YouTube.
            </p>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <input
              v-model="searchQuery"
              type="text"
              aria-label="Sök bland registrerade videor"
              placeholder="Sök titel eller ID..."
              class="input input-bordered input-xs bg-base-100 text-xs w-44"
              data-testid="yt-table-search"
            >
            <select
              v-if="ytData.categories.length > 0"
              v-model="selectedCategory"
              aria-label="Filtrera tabell efter videokategori"
              class="select select-bordered select-xs bg-base-100 text-xs"
              data-testid="yt-table-category-filter"
            >
              <option value="all">Alla kategorier</option>
              <option value="uncategorized">Okategoriserade</option>
              <option v-for="cat in ytData.categories" :key="cat.id" :value="cat.id">
                {{ cat.nameSv }}
              </option>
            </select>
          </div>
        </div>

        <!-- Empty State -->
        <div
          v-if="filteredAndSortedVideos.length === 0"
          class="p-6 rounded-2xl bg-base-100/60 border border-dashed border-primary/25 text-center text-xs text-base-content/65"
        >
          Inga videor matchar filtret.
        </div>

        <!-- Desktop / Tablet Table -->
        <div v-else class="hidden md:block overflow-x-auto rounded-2xl border border-primary/15 bg-base-100/80">
          <table class="table table-xs sm:table-sm w-full" data-testid="yt-performance-table">
            <thead>
              <tr class="font-mono text-[11px] text-secondary border-b border-primary/15">
                <th>
                  <button type="button" class="cursor-pointer hover:text-primary font-bold" @click="toggleSort('title')">
                    Video {{ sortIndicator('title') }}
                  </button>
                </th>
                <th>
                  <button type="button" class="cursor-pointer hover:text-primary font-bold" @click="toggleSort('publishedAt')">
                    Publicerad {{ sortIndicator('publishedAt') }}
                  </button>
                </th>
                <th class="text-right">
                  <button type="button" class="cursor-pointer hover:text-primary font-bold" data-testid="yt-sort-views" @click="toggleSort('views')">
                    Visningar {{ sortIndicator('views') }}
                  </button>
                </th>
                <th class="text-right">
                  <button type="button" class="cursor-pointer hover:text-primary font-bold" data-testid="yt-sort-likes" @click="toggleSort('likes')">
                    Gilla {{ sortIndicator('likes') }}
                  </button>
                </th>
                <th class="text-right">
                  <button type="button" class="cursor-pointer hover:text-primary font-bold" data-testid="yt-sort-comments" @click="toggleSort('comments')">
                    Kommentarer {{ sortIndicator('comments') }}
                  </button>
                </th>
                <th class="text-right">
                  <button type="button" class="cursor-pointer hover:text-primary font-bold" @click="toggleSort('syncedAt')">
                    Uppdaterad {{ sortIndicator('syncedAt') }}
                  </button>
                </th>
                <th class="text-right">Åtgärd</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="video in filteredAndSortedVideos"
                :key="video.id"
                class="hover:bg-base-200/60 border-b border-primary/10"
                data-testid="yt-performance-row"
              >
                <td>
                  <div class="flex items-center gap-3 min-w-0 max-w-xs">
                    <img
                      :src="video.thumbnailUrl || `https://i.ytimg.com/vi/${video.youtubeId}/hqdefault.jpg`"
                      :alt="video.title"
                      class="w-14 aspect-video object-cover rounded-lg border border-primary/20 shrink-0"
                      loading="lazy"
                    >
                    <div class="min-w-0">
                      <div class="font-bold text-xs text-base-content truncate" :title="video.title">
                        {{ video.title }}
                      </div>
                      <div class="flex items-center gap-1.5 mt-0.5">
                        <span v-if="!video.isActive" class="badge badge-ghost badge-xs text-[10px]">Dold</span>
                        <span
                          v-if="video.categoryId && categoryNameById.get(video.categoryId)"
                          class="badge badge-outline badge-primary badge-xs text-[10px]"
                        >
                          {{ categoryNameById.get(video.categoryId) }}
                        </span>
                      </div>
                    </div>
                  </div>
                </td>
                <td class="font-mono text-[11px] text-base-content/75 whitespace-nowrap">
                  {{ formatSvDate(video.publishedAt) }}
                </td>
                <td class="text-right font-mono font-bold text-primary tabular-nums whitespace-nowrap">
                  {{ formatSvCount(video.youtubeViewCount) }}
                </td>
                <td class="text-right font-mono tabular-nums whitespace-nowrap">
                  {{ formatSvCount(video.youtubeLikeCount) }}
                </td>
                <td class="text-right font-mono tabular-nums whitespace-nowrap">
                  {{ formatSvCount(video.youtubeCommentCount) }}
                </td>
                <td class="text-right font-mono text-[11px] text-base-content/65 whitespace-nowrap">
                  {{ formatSvDateTime(video.youtubeStatsSyncedAt) }}
                </td>
                <td class="text-right whitespace-nowrap">
                  <NuxtLink
                    :to="`/admin/videos?edit=${encodeURIComponent(video.id)}`"
                    class="btn btn-ghost btn-xs text-primary font-bold"
                  >
                    Redigera →
                  </NuxtLink>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <!-- Mobile Responsive Cards -->
        <div v-if="filteredAndSortedVideos.length > 0" class="md:hidden space-y-2.5" data-testid="yt-performance-mobile-list">
          <div class="flex items-center justify-between gap-2 text-xs">
            <label for="yt-mobile-sort" class="font-mono text-base-content/70">Sortera:</label>
            <select
              id="yt-mobile-sort"
              v-model="sortKey"
              class="select select-bordered select-xs bg-base-100 text-xs"
            >
              <option value="views">Visningar</option>
              <option value="likes">Gilla-markeringar</option>
              <option value="comments">Kommentarer</option>
              <option value="publishedAt">Publicerad</option>
              <option value="title">Titel</option>
            </select>
          </div>

          <div
            v-for="video in filteredAndSortedVideos"
            :key="video.id"
            class="p-3 rounded-2xl bg-base-100/85 border border-primary/15 space-y-2"
          >
            <div class="flex items-center gap-3">
              <img
                :src="video.thumbnailUrl || `https://i.ytimg.com/vi/${video.youtubeId}/hqdefault.jpg`"
                :alt="video.title"
                class="w-20 aspect-video object-cover rounded-lg border border-primary/20 shrink-0"
                loading="lazy"
              >
              <div class="min-w-0 grow">
                <div class="font-bold text-xs text-primary line-clamp-2">{{ video.title }}</div>
                <div class="text-[10px] font-mono text-base-content/60 mt-0.5">
                  {{ formatSvDate(video.publishedAt) }}
                  <span v-if="!video.isActive"> • Dold</span>
                </div>
              </div>
            </div>

            <div class="grid grid-cols-3 gap-2 pt-2 border-t border-primary/10 text-center font-mono text-[11px] tabular-nums">
              <div>
                <div class="text-[10px] text-base-content/60">Visningar</div>
                <div class="font-bold text-primary">{{ formatSvCount(video.youtubeViewCount) }}</div>
              </div>
              <div>
                <div class="text-[10px] text-base-content/60">Gilla</div>
                <div class="font-bold">{{ formatSvCount(video.youtubeLikeCount) }}</div>
              </div>
              <div>
                <div class="text-[10px] text-base-content/60">Kommentarer</div>
                <div class="font-bold">{{ formatSvCount(video.youtubeCommentCount) }}</div>
              </div>
            </div>

            <div class="flex items-center justify-between pt-1 text-[10px] font-mono text-base-content/60">
              <span>Uppd: {{ formatSvDateTime(video.youtubeStatsSyncedAt) }}</span>
              <NuxtLink
                :to="`/admin/videos?edit=${encodeURIComponent(video.id)}`"
                class="btn btn-ghost btn-xs text-primary font-bold"
              >
                Redigera →
              </NuxtLink>
            </div>
          </div>
        </div>
      </div>
    </template>
  </section>
</template>
