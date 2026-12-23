<script setup lang="ts">
definePageMeta({
  layout: 'admin',
  middleware: 'admin-auth',
})

useSeoMeta({
  title: 'Schemalagda jobb | Det 7:e Gunget Admin',
})

type JobKey =
  | 'sync-merch'
  | 'sync-youtube-videos'
  | 'sync-youtube-stats'
  | 'evaluate-milestones'
  | 'dispatch-reports'

type JobStatus =
  | 'running'
  | 'success'
  | 'partial'
  | 'skipped'
  | 'busy'
  | 'failed'
  | 'timeout'
  | 'uncertain'
  | 'abandoned'

interface ScheduleInfo {
  cronExpression: string
  utcTime: string
  stockholmCurrentTime: string
  stockholmTimeZoneAbbr: string
  stockholmWinterTime: string
  stockholmSummerTime: string
  labelSv: string
}

interface JobRunItem {
  id: string
  jobKey: JobKey
  trigger: 'cron' | 'manual' | 'public_fallback'
  triggeredBy: string | null
  status: JobStatus
  startedAt: number
  finishedAt: number | null
  durationMs: number | null
  summarySv: string | null
  counters: Record<string, number | string | boolean | null> | null
  errorCode: string | null
  errorMessage: string | null
}

interface AdminJobOverviewItem {
  key: JobKey
  titleSv: string
  descriptionSv: string
  cronPath: string
  cronSchedule: string
  scheduleLabelSv: string
  scheduleInfo: ScheduleInfo
  timeoutMs: number
  supportsAutoToggle: boolean
  autoEnabled: boolean
  isRunning: boolean
  activeLock: {
    trigger: string
    acquiredAt: number
    expiresAt: number
  } | null
  latestRun: JobRunItem | null
  recentAttentionCount: number
  needsAttention: boolean
  settingsPath: string
  settingsLabelSv: string
}

interface AdminJobsResponse {
  generatedAt: number
  scheduleMode: string
  summary: {
    totalJobs: number
    enabledJobs: number
    runningJobs: number
    attentionJobs: number
  }
  jobs: AdminJobOverviewItem[]
  history: JobRunItem[]
}

const { showToast } = useAdminToast()

const selectedHistoryJob = ref<'all' | JobKey>('all')
const runningJobKey = ref<JobKey | null>(null)
const togglingJobKeys = ref<Partial<Record<JobKey, boolean>>>({})
const isRefreshing = ref(false)
const liveAnnouncement = ref('')
const pendingConfirmJob = ref<AdminJobOverviewItem | null>(null)

const { data: jobsData, refresh } = await useFetch<AdminJobsResponse>('/api/admin/jobs', {
  key: 'admin-jobs-overview',
  default: () => ({
    generatedAt: Date.now(),
    scheduleMode: 'vercel_native_fixed',
    summary: { totalJobs: 5, enabledJobs: 0, runningJobs: 0, attentionJobs: 0 },
    jobs: [],
    history: [],
  }),
})

const refreshJobsAndNavBadge = async () => {
  await Promise.all([refresh(), refreshNuxtData('admin-jobs-nav-summary')])
}

const JOB_ICONS: Record<JobKey, string> = {
  'sync-merch': '👕',
  'sync-youtube-videos': '🎬',
  'sync-youtube-stats': '📈',
  'evaluate-milestones': '🏆',
  'dispatch-reports': '📊',
}

const JOB_SHORT_LABELS: Record<JobKey, string> = {
  'sync-merch': 'Merch',
  'sync-youtube-videos': 'YouTube-videor',
  'sync-youtube-stats': 'YouTube-statistik',
  'evaluate-milestones': 'Milstolpar',
  'dispatch-reports': 'Discord-rapport',
}

const attentionJobs = computed(() =>
  (jobsData.value?.jobs ?? []).filter((j) => j.needsAttention),
)

const filteredHistory = computed(() => {
  const all = jobsData.value?.history ?? []
  if (selectedHistoryJob.value === 'all') return all
  return all.filter((item) => item.jobKey === selectedHistoryJob.value)
})

const getJobTitle = (key: JobKey) => {
  return jobsData.value?.jobs.find((j) => j.key === key)?.titleSv ?? key
}

const getStatusMeta = (status: JobStatus | null | undefined) => {
  switch (status) {
    case 'success':
      return { label: 'Lyckades', badgeClass: 'badge-success/20 text-success border-success/40' }
    case 'partial':
      return { label: 'Delvis klar', badgeClass: 'badge-warning/20 text-warning border-warning/40' }
    case 'running':
      return { label: 'Pågår', badgeClass: 'badge-info/20 text-info border-info/40' }
    case 'skipped':
      return { label: 'Hoppad över', badgeClass: 'bg-base-300/70 text-base-content/75 border-base-content/20' }
    case 'busy':
      return { label: 'Upptagen', badgeClass: 'badge-warning/20 text-warning border-warning/40' }
    case 'timeout':
      return { label: 'Tidsgräns', badgeClass: 'badge-error/20 text-error border-error/45' }
    case 'uncertain':
      return { label: 'Osäker leverans', badgeClass: 'badge-error/20 text-error border-error/45' }
    case 'abandoned':
      return { label: 'Avbruten', badgeClass: 'badge-error/20 text-error border-error/45' }
    case 'failed':
      return { label: 'Misslyckades', badgeClass: 'badge-error/20 text-error border-error/45' }
    default:
      return { label: 'Aldrig körd', badgeClass: 'bg-base-300/70 text-base-content/70 border-base-content/20' }
  }
}

const formatStockholmDateTime = (ts?: number | null) => {
  if (!ts) return 'Aldrig körd'
  return new Date(ts).toLocaleString('sv-SE', {
    timeZone: 'Europe/Stockholm',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

const formatDuration = (ms?: number | null) => {
  if (ms === null || ms === undefined) return '–'
  if (ms < 1000) return `${ms} ms`
  return `${(ms / 1000).toFixed(1).replace('.', ',')} s`
}

const formatTrigger = (run: JobRunItem) => {
  if (run.trigger === 'cron') return 'Cron'
  if (run.trigger === 'public_fallback') return 'Publik fallback'
  return run.triggeredBy ? `Manuell (${run.triggeredBy})` : 'Manuell'
}

const isErrorStatus = (status?: JobStatus | null) => {
  return status === 'failed' || status === 'timeout' || status === 'uncertain' || status === 'abandoned'
}

const handleRefresh = async () => {
  isRefreshing.value = true
  try {
    await refreshJobsAndNavBadge()
    liveAnnouncement.value = 'Status och körhistorik uppdaterades.'
  } finally {
    isRefreshing.value = false
  }
}

const handleToggleAuto = async (job: AdminJobOverviewItem, event: Event) => {
  const inputEl = event.target as HTMLInputElement
  const nextEnabled = inputEl.checked

  if (togglingJobKeys.value[job.key]) {
    inputEl.checked = job.autoEnabled
    return
  }

  togglingJobKeys.value = { ...togglingJobKeys.value, [job.key]: true }
  try {
    const res = await $fetch<{
      success: boolean
      enabled: boolean
      baselineSeeded?: number
    }>(`/api/admin/jobs/${job.key}`, {
      method: 'PATCH',
      body: { enabled: nextEnabled },
    })
    await refreshJobsAndNavBadge()
    inputEl.checked = Boolean(res.enabled)
    const baselineNote =
      res.baselineSeeded && res.baselineSeeded > 0
        ? ` (${res.baselineSeeded} historiska milstolpar registrerades utan utskick)`
        : ''
    const msg = `${job.titleSv}: automatisk körning ${res.enabled ? 'aktiverad' : 'avstängd'}${baselineNote}.`
    liveAnnouncement.value = msg
    showToast(`✓ ${msg}`)
  } catch (err: unknown) {
    inputEl.checked = job.autoEnabled
    await refreshJobsAndNavBadge().catch(() => {})
    const latestJob = jobsData.value?.jobs.find((item) => item.key === job.key)
    inputEl.checked = latestJob ? latestJob.autoEnabled : job.autoEnabled
    const msg = getErrorMessage(err, 'Kunde inte uppdatera automatisk körning.')
    liveAnnouncement.value = msg
    showToast(`⚠️ ${msg}`)
  } finally {
    togglingJobKeys.value = { ...togglingJobKeys.value, [job.key]: false }
  }
}

const executeManualRun = async (job: AdminJobOverviewItem) => {
  if (runningJobKey.value || job.isRunning) return
  runningJobKey.value = job.key
  try {
    const res = await $fetch<{
      success: boolean
      run: JobRunItem
    }>(`/api/admin/jobs/${job.key}/run`, {
      method: 'POST',
    })
    await refreshJobsAndNavBadge()
    const summary = res.run.summarySv || `${job.titleSv} slutfördes.`
    liveAnnouncement.value = summary
    if (res.success) {
      showToast(`✓ ${summary}`)
    } else {
      showToast(`⚠️ ${summary}`)
    }
  } catch (err: unknown) {
    await refreshJobsAndNavBadge()
    const msg = getErrorMessage(err, `Kunde inte köra ${job.titleSv}.`)
    liveAnnouncement.value = msg
    showToast(`⚠️ ${msg}`)
  } finally {
    runningJobKey.value = null
  }
}

const handleRunNow = async (job: AdminJobOverviewItem) => {
  if (runningJobKey.value || job.isRunning) return
  if (job.key === 'dispatch-reports') {
    pendingConfirmJob.value = job
    return
  }
  await executeManualRun(job)
}

const cancelConfirmRun = () => {
  pendingConfirmJob.value = null
}

const confirmManualRun = async () => {
  const job = pendingConfirmJob.value
  pendingConfirmJob.value = null
  if (!job) return
  await executeManualRun(job)
}
</script>

<template>
  <div class="mx-auto max-w-7xl px-3 sm:px-6 pt-3 pb-10 lg:px-10 space-y-6 font-sans">
    <!-- CMS Tab Navigation -->
    <AdminNavBar />

    <!-- Screen reader live updates -->
    <div class="sr-only" role="status" aria-live="polite">
      {{ liveAnnouncement }}
    </div>

    <!-- Header -->
    <div class="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
      <div class="space-y-1">
        <h1 class="font-heading text-2xl sm:text-3xl text-primary font-bold flex items-center gap-2">
          <span aria-hidden="true">⏱️</span>
          <span>Schemalagda jobb</span>
        </h1>
        <p class="text-xs sm:text-sm text-base-content/75 max-w-2xl">
          Översikt över webbplatsens fem oberoende Vercel Cron-jobb, automatisk aktivering, manuell körning och körhistorik (sparas i 90 dagar).
        </p>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <button
          type="button"
          class="btn btn-outline btn-primary btn-sm rounded-full font-bold min-h-10 px-4"
          :disabled="isRefreshing"
          @click="handleRefresh"
        >
          <span v-if="isRefreshing" class="loading loading-spinner loading-xs" aria-hidden="true" />
          <span v-else aria-hidden="true">↻</span>
          <span>Uppdatera status</span>
        </button>
      </div>
    </div>

    <!-- Attention / Failure Visibility Banner -->
    <div
      v-if="attentionJobs.length > 0"
      role="alert"
      class="rounded-2xl border border-error/45 bg-error/10 p-4 flex items-start gap-3 text-xs sm:text-sm"
    >
      <span class="text-lg shrink-0" aria-hidden="true">⚠️</span>
      <div class="space-y-1 min-w-0">
        <p class="font-bold text-error">
          {{ attentionJobs.length === 1 ? '1 jobb kräver uppmärksamhet' : `${attentionJobs.length} jobb kräver uppmärksamhet` }}
        </p>
        <p class="text-base-content/85 leading-relaxed">
          <span v-for="(job, idx) in attentionJobs" :key="job.key">
            <strong>{{ job.titleSv }}</strong> ({{ getStatusMeta(job.latestRun?.status).label.toLowerCase() }})<span v-if="idx < attentionJobs.length - 1">, </span>
          </span>.
          Osäkra utskick skickas aldrig om automatiskt — kontrollera berörd kanal innan manuell omkörning.
        </p>
      </div>
    </div>

    <!-- KPI Summary Strip -->
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <div class="stage-card rounded-2xl border border-primary/25 bg-base-200/75 p-4">
        <p class="text-[11px] uppercase tracking-wider text-base-content/60 font-semibold">Oberoende jobb</p>
        <p class="font-heading text-2xl font-bold text-primary mt-1">{{ jobsData?.summary.totalJobs ?? 5 }}</p>
        <p class="text-xs text-base-content/65 mt-0.5">Fasta scheman i vercel.json</p>
      </div>
      <div class="stage-card rounded-2xl border border-primary/25 bg-base-200/75 p-4">
        <p class="text-[11px] uppercase tracking-wider text-base-content/60 font-semibold">Automatiskt aktiva</p>
        <p class="font-heading text-2xl font-bold text-accent mt-1">
          {{ jobsData?.summary.enabledJobs ?? 0 }} / {{ jobsData?.summary.totalJobs ?? 5 }}
        </p>
        <p class="text-xs text-base-content/65 mt-0.5">Styrs per jobb nedan</p>
      </div>
      <div class="stage-card rounded-2xl border border-primary/25 bg-base-200/75 p-4">
        <p class="text-[11px] uppercase tracking-wider text-base-content/60 font-semibold">Körs just nu</p>
        <p class="font-heading text-2xl font-bold text-primary mt-1">{{ jobsData?.summary.runningJobs ?? 0 }}</p>
        <p class="text-xs text-base-content/65 mt-0.5">Aktiva körningslås</p>
      </div>
      <div class="stage-card rounded-2xl border border-primary/25 bg-base-200/75 p-4">
        <p class="text-[11px] uppercase tracking-wider text-base-content/60 font-semibold">Kräver tillsyn</p>
        <p
          class="font-heading text-2xl font-bold mt-1"
          :class="(jobsData?.summary.attentionJobs ?? 0) > 0 ? 'text-error' : 'text-accent'"
        >
          {{ jobsData?.summary.attentionJobs ?? 0 }}
        </p>
        <p class="text-xs text-base-content/65 mt-0.5">Senaste utfallet per jobb</p>
      </div>
    </div>

    <!-- Read-only Schedule Notice -->
    <div class="rounded-xl border border-primary/25 bg-primary/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm">
      <p class="text-base-content/85">
        <span aria-hidden="true">📌</span>
        <strong class="text-primary"> Fasta körscheman:</strong>
        Tiderna styrs av native Vercel Cron-jobb och är skrivskyddade här. Ändring av tider kräver ny driftsättning.
      </p>
      <span class="font-mono text-xs px-2.5 py-1 rounded-lg bg-base-100/80 border border-primary/25 text-primary">
        vercel.json • 04:00–08:00 UTC
      </span>
    </div>

    <!-- 5 Independent Job Cards -->
    <section aria-label="Översikt över schemalagda jobb" class="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <article
        v-for="job in jobsData?.jobs ?? []"
        :key="job.key"
        class="stage-card rounded-2xl border bg-base-200/75 p-4 sm:p-5 flex flex-col justify-between gap-4 transition-colors"
        :class="job.needsAttention ? 'border-error/55' : 'border-primary/25'"
      >
        <div class="space-y-3">
          <!-- Title & Status -->
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <h2 class="font-heading text-lg font-bold text-primary flex items-center gap-2">
                <span aria-hidden="true">{{ JOB_ICONS[job.key] }}</span>
                <span>{{ job.titleSv }}</span>
              </h2>
              <p class="text-xs text-base-content/75 mt-1 leading-relaxed">
                {{ job.descriptionSv }}
              </p>
            </div>
            <span
              class="badge badge-sm border font-bold shrink-0 py-2.5 px-2.5"
              :class="getStatusMeta(job.isRunning ? 'running' : job.latestRun?.status).badgeClass"
            >
              {{ getStatusMeta(job.isRunning ? 'running' : job.latestRun?.status).label }}
            </span>
          </div>

          <!-- Read-only Schedule & Last Run -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 rounded-xl bg-base-100/65 border border-primary/15 p-3 text-xs">
            <div>
              <p class="text-[10px] uppercase tracking-wider text-base-content/55 font-semibold">
                Fast schema (skrivskyddat)
              </p>
              <p class="font-semibold text-base-content mt-0.5">
                {{ job.scheduleInfo.stockholmCurrentTime }} {{ job.scheduleInfo.stockholmTimeZoneAbbr }}
                <span class="text-base-content/70 font-normal">({{ job.scheduleInfo.utcTime }})</span>
              </p>
              <p class="text-[11px] text-base-content/65 mt-0.5">
                {{ job.scheduleInfo.stockholmWinterTime }} vintertid / {{ job.scheduleInfo.stockholmSummerTime }} sommartid
              </p>
            </div>
            <div>
              <p class="text-[10px] uppercase tracking-wider text-base-content/55 font-semibold">
                Senaste körning
              </p>
              <p class="font-semibold text-base-content mt-0.5">
                {{ formatStockholmDateTime(job.latestRun?.startedAt) }}
              </p>
              <p v-if="job.latestRun" class="text-[11px] text-base-content/65 mt-0.5">
                {{ formatDuration(job.latestRun.durationMs) }} • {{ formatTrigger(job.latestRun) }}
              </p>
            </div>
          </div>

          <!-- Latest Summary / Failure Box -->
          <div
            class="rounded-xl px-3 py-2.5 text-xs leading-relaxed border"
            :class="isErrorStatus(job.latestRun?.status)
              ? 'bg-error/10 border-error/35 text-base-content'
              : 'bg-base-300/45 border-primary/10 text-base-content/85'"
          >
            <p v-if="job.latestRun?.summarySv">
              {{ job.latestRun.summarySv }}
            </p>
            <p v-else class="text-base-content/60">
              Ingen körning registrerad ännu.
            </p>
            <p
              v-if="job.latestRun?.errorMessage && job.latestRun.errorMessage !== job.latestRun.summarySv"
              class="mt-1 text-[11px] text-error font-medium"
            >
              Detalj: {{ job.latestRun.errorMessage }}
            </p>
          </div>
        </div>

        <!-- Card Controls -->
        <div class="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-primary/15">
          <label
            class="inline-flex items-center gap-2.5 cursor-pointer select-none min-h-10"
            :for="`toggle-${job.key}`"
          >
            <input
              :id="`toggle-${job.key}`"
              type="checkbox"
              class="toggle toggle-accent toggle-sm"
              :checked="job.autoEnabled"
              :disabled="Boolean(togglingJobKeys[job.key])"
              @change="handleToggleAuto(job, $event)"
            >
            <span class="text-xs font-semibold text-base-content">
              Automatisk: {{ job.autoEnabled ? 'På' : 'Av' }}
            </span>
          </label>

          <div class="flex items-center gap-2">
            <NuxtLink
              :to="job.settingsPath"
              class="btn btn-ghost btn-sm rounded-full border border-primary/20 text-xs font-semibold min-h-9"
            >
              {{ job.settingsLabelSv }}
            </NuxtLink>
            <button
              type="button"
              class="btn btn-primary btn-sm rounded-full text-xs font-bold min-h-9 px-4"
              :disabled="runningJobKey !== null || job.isRunning"
              @click="handleRunNow(job)"
            >
              <span
                v-if="runningJobKey === job.key || job.isRunning"
                class="loading loading-spinner loading-xs"
                aria-hidden="true"
              />
              <span v-else aria-hidden="true">▶</span>
              <span>{{ runningJobKey === job.key || job.isRunning ? 'Körs…' : 'Kör nu' }}</span>
            </button>
          </div>
        </div>
      </article>
    </section>

    <!-- Durable Execution History -->
    <section
      aria-label="Körhistorik"
      class="stage-card rounded-2xl border border-primary/25 bg-base-200/75 p-4 sm:p-5 space-y-4"
    >
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <h2 class="font-heading text-xl font-bold text-primary flex items-center gap-2">
          <span aria-hidden="true">📜</span>
          <span>Körhistorik</span>
        </h2>

        <div class="flex flex-wrap gap-1.5" role="group" aria-label="Filtrera körhistorik per jobb">
          <button
            type="button"
            class="btn btn-xs rounded-full font-semibold min-h-8 px-3"
            :class="selectedHistoryJob === 'all' ? 'btn-primary' : 'btn-ghost border border-primary/20'"
            :aria-pressed="selectedHistoryJob === 'all'"
            @click="selectedHistoryJob = 'all'"
          >
            Alla jobb
          </button>
          <button
            v-for="job in jobsData?.jobs ?? []"
            :key="`filter-${job.key}`"
            type="button"
            class="btn btn-xs rounded-full font-semibold min-h-8 px-3"
            :class="selectedHistoryJob === job.key ? 'btn-primary' : 'btn-ghost border border-primary/20'"
            :aria-pressed="selectedHistoryJob === job.key"
            @click="selectedHistoryJob = job.key"
          >
            {{ JOB_SHORT_LABELS[job.key] }}
          </button>
        </div>
      </div>

      <div v-if="filteredHistory.length === 0" class="rounded-xl bg-base-100/50 border border-primary/15 p-6 text-center text-xs text-base-content/65">
        Inga körningar registrerade för valt filter ännu.
      </div>

      <!-- Desktop Table -->
      <div v-else class="hidden md:block overflow-x-auto">
        <table class="table table-sm w-full">
          <thead>
            <tr class="text-[11px] uppercase tracking-wider text-base-content/60 border-b border-primary/20">
              <th>Tidpunkt (SE)</th>
              <th>Jobb</th>
              <th>Källa</th>
              <th>Status</th>
              <th>Tid</th>
              <th>Sammanfattning</th>
            </tr>
          </thead>
          <tbody class="text-xs">
            <tr
              v-for="run in filteredHistory"
              :key="run.id"
              class="border-b border-primary/10 hover:bg-base-100/40"
            >
              <td class="whitespace-nowrap font-mono text-[11px]">
                {{ formatStockholmDateTime(run.startedAt) }}
              </td>
              <td class="font-semibold text-base-content whitespace-nowrap">
                {{ getJobTitle(run.jobKey) }}
              </td>
              <td class="whitespace-nowrap text-base-content/75">
                {{ formatTrigger(run) }}
              </td>
              <td class="whitespace-nowrap">
                <span
                  class="badge badge-xs border font-bold py-2 px-2"
                  :class="getStatusMeta(run.status).badgeClass"
                >
                  {{ getStatusMeta(run.status).label }}
                </span>
              </td>
              <td class="whitespace-nowrap font-mono text-[11px]">
                {{ formatDuration(run.durationMs) }}
              </td>
              <td class="text-base-content/85 max-w-md">
                <p>{{ run.summarySv || '–' }}</p>
                <p
                  v-if="run.errorMessage && run.errorMessage !== run.summarySv"
                  class="text-[11px] text-error mt-0.5"
                >
                  {{ run.errorMessage }}
                </p>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Mobile Stacked History Cards -->
      <div v-if="filteredHistory.length > 0" class="md:hidden space-y-2.5">
        <div
          v-for="run in filteredHistory"
          :key="`mob-${run.id}`"
          class="rounded-xl bg-base-100/65 border border-primary/15 p-3 space-y-1.5 text-xs"
        >
          <div class="flex items-center justify-between gap-2">
            <strong class="text-base-content">{{ getJobTitle(run.jobKey) }}</strong>
            <span
              class="badge badge-xs border font-bold py-2 px-2 shrink-0"
              :class="getStatusMeta(run.status).badgeClass"
            >
              {{ getStatusMeta(run.status).label }}
            </span>
          </div>
          <p class="text-[11px] text-base-content/60 font-mono">
            {{ formatStockholmDateTime(run.startedAt) }} • {{ formatTrigger(run) }} • {{ formatDuration(run.durationMs) }}
          </p>
          <p class="text-base-content/85 leading-relaxed">
            {{ run.summarySv || '–' }}
          </p>
          <p
            v-if="run.errorMessage && run.errorMessage !== run.summarySv"
            class="text-[11px] text-error"
          >
            {{ run.errorMessage }}
          </p>
        </div>
      </div>
    </section>

    <!-- Confirmation Dialog for Manual Discord Dispatch -->
    <AdminDiscordDispatchConfirmModal
      :open="Boolean(pendingConfirmJob)"
      :uncertain-delivery="pendingConfirmJob?.latestRun?.status === 'uncertain'"
      :busy="runningJobKey === 'dispatch-reports'"
      @cancel="cancelConfirmRun"
      @confirm="confirmManualRun"
    />
  </div>
</template>
