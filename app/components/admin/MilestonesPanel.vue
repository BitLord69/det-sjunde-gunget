<script setup lang="ts">
interface MilestonesConfig {
  enabled: boolean
  baselineInitializedAt: number | null
  categories: {
    completed_gigs: boolean
    unique_venues: boolean
    published_photos: boolean
    release_anniversary: boolean
    first_gig_anniversary: boolean
  }
  thresholds: {
    completed_gigs: number[]
    unique_venues: number[]
    published_photos: number[]
  }
  maxPerRun: number
}

interface MilestoneMetrics {
  completedGigCount: number
  cancelledGigCount: number
  uniqueVenueCount: number
  publishedPhotoCount: number
  firstGigDate: string | null
  firstGigVenue: string | null
  firstGigCity: string | null
  songsWithReleaseDateCount: number
}

interface MilestonePreview {
  category: string
  label: string
  title: string
  message: string
}

interface MilestoneHistoryRow {
  id: string
  milestoneKey: string
  category: string
  thresholdOrYear: number
  title: string
  message: string
  deliveryStatus: string
  statusReason: string | null
  evaluatedDate: string
  attemptCount: number
  deliveredAt: string | number | null
  createdAt: string | number
}

interface MilestonesApiResponse {
  config: MilestonesConfig
  metrics: MilestoneMetrics
  stockholmToday: string
  hasDiscordWebhook: boolean
  previews: MilestonePreview[]
  history: MilestoneHistoryRow[]
}

const { showToast } = useAdminToast()

const { data, pending, refresh } = await useFetch<MilestonesApiResponse>('/api/admin/milestones')

const form = reactive({
  enabled: false,
  categories: {
    completed_gigs: true,
    unique_venues: true,
    published_photos: true,
    release_anniversary: true,
    first_gig_anniversary: true,
  },
  gigsThresholdsText: '25, 50, 100, 150, 200',
  venuesThresholdsText: '10, 25, 50, 100',
  photosThresholdsText: '50, 100, 250, 500',
  maxPerRun: 3,
})

watch(
  data,
  (val) => {
    if (!val?.config) return
    form.enabled = val.config.enabled
    form.categories.completed_gigs = val.config.categories.completed_gigs
    form.categories.unique_venues = val.config.categories.unique_venues
    form.categories.published_photos = val.config.categories.published_photos
    form.categories.release_anniversary = val.config.categories.release_anniversary
    form.categories.first_gig_anniversary = val.config.categories.first_gig_anniversary
    form.gigsThresholdsText = val.config.thresholds.completed_gigs.join(', ')
    form.venuesThresholdsText = val.config.thresholds.unique_venues.join(', ')
    form.photosThresholdsText = val.config.thresholds.published_photos.join(', ')
    form.maxPerRun = val.config.maxPerRun
  },
  { immediate: true },
)

const isSaving = ref(false)
const showPreviews = ref(false)

const parseThresholds = (raw: string): number[] =>
  raw
    .split(/[,\s;]+/)
    .map((s) => Number.parseInt(s.trim(), 10))
    .filter((n) => Number.isFinite(n) && n >= 1 && n <= 100000)

const saveMilestonesConfig = async () => {
  isSaving.value = true
  try {
    const res = await $fetch<{ success: boolean; baselineSeeded?: number }>('/api/admin/milestones', {
      method: 'PUT',
      body: {
        enabled: form.enabled,
        categories: { ...form.categories },
        thresholds: {
          completed_gigs: parseThresholds(form.gigsThresholdsText),
          unique_venues: parseThresholds(form.venuesThresholdsText),
          published_photos: parseThresholds(form.photosThresholdsText),
        },
        maxPerRun: form.maxPerRun,
      },
    })
    await refresh()
    const baselineNote =
      res.baselineSeeded && res.baselineSeeded > 0
        ? ` (${res.baselineSeeded} historiska milstolpar sparades som baslinje utan att skickas)`
        : ''
    showToast(`Milstolpsinställningar sparade${baselineNote}`)
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Kunde inte spara milstolpsinställningar'
    showToast(`⚠️ ${msg}`)
  } finally {
    isSaving.value = false
  }
}

const statusBadgeMeta = (status: string) => {
  switch (status) {
    case 'delivered':
      return { label: 'Levererad', cls: 'badge-success text-success-content' }
    case 'pending_delivery':
      return { label: 'Skickar (pågår)', cls: 'badge-info text-info-content' }
    case 'suppressed_baseline':
      return { label: 'Baslinje (ej skickad)', cls: 'badge-ghost border-base-content/25 text-base-content/75' }
    case 'skipped':
      return { label: 'Överhoppad', cls: 'badge-warning text-warning-content' }
    case 'ambiguous_delivery':
      return { label: 'Osäker leverans (kontrollera)', cls: 'badge-warning text-warning-content' }
    case 'failed':
      return { label: 'Misslyckad', cls: 'badge-error text-error-content' }
    default:
      return { label: status, cls: 'badge-neutral' }
  }
}
</script>

<template>
  <section
    class="stage-card p-6 rounded-3xl border border-primary/30 shadow-xl space-y-5 bg-base-100/95"
    data-testid="admin-milestones-panel"
  >
    <div class="flex flex-wrap items-center justify-between gap-3 border-b border-primary/20 pb-3">
      <div class="flex items-center gap-2.5 min-w-0">
        <span class="text-xl shrink-0" aria-hidden="true">🏆</span>
        <div class="min-w-0">
          <h3 class="font-heading text-base text-primary font-bold">
            Automatiska milstolpar (Discord)
          </h3>
          <p class="text-[11px] text-base-content/70">
            Firar genomförda spelningar, unika scener, foton och jubileer via dygnscron (Stockholmstid).
          </p>
        </div>
      </div>

      <span
        class="badge badge-sm font-mono font-bold text-[11px] px-2.5 py-1"
        :class="form.enabled ? 'badge-success text-success-content' : 'badge-ghost border-base-content/25 text-base-content/70'"
      >
        {{ form.enabled ? '● Aktiverad' : '○ Avstängd (standard)' }}
      </span>
    </div>

    <div v-if="pending && !data" class="py-6 text-center text-xs text-base-content/60">
      Laddar milstolpsdata...
    </div>

    <template v-else-if="data">
      <!-- Webhook status notice (never exposes webhook URL) -->
      <div
        v-if="!data.hasDiscordWebhook"
        class="p-3 rounded-xl bg-warning/15 border border-warning/40 text-xs text-base-content/85"
      >
        Ingen Discord Webhook är konfigurerad ännu ovan. Milstolpar loggas som överhoppade tills en webhook sparats.
      </div>

      <!-- Current first-party metrics snapshot -->
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
        <div class="p-3 rounded-xl bg-base-200/80 border border-primary/15">
          <div class="text-lg font-mono font-black text-primary">
            {{ data.metrics.completedGigCount }}
          </div>
          <div class="text-[10px] font-bold uppercase tracking-wider text-base-content/70">
            Genomförda gig
          </div>
          <div v-if="data.metrics.cancelledGigCount > 0" class="text-[10px] text-base-content/50 mt-0.5">
            ({{ data.metrics.cancelledGigCount }} inställda räknas ej)
          </div>
        </div>

        <div class="p-3 rounded-xl bg-base-200/80 border border-primary/15">
          <div class="text-lg font-mono font-black text-primary">
            {{ data.metrics.uniqueVenueCount }}
          </div>
          <div class="text-[10px] font-bold uppercase tracking-wider text-base-content/70">
            Unika scener
          </div>
        </div>

        <div class="p-3 rounded-xl bg-base-200/80 border border-primary/15">
          <div class="text-lg font-mono font-black text-primary">
            {{ data.metrics.publishedPhotoCount }}
          </div>
          <div class="text-[10px] font-bold uppercase tracking-wider text-base-content/70">
            Publicerade foton
          </div>
        </div>

        <div class="p-3 rounded-xl bg-base-200/80 border border-primary/15">
          <div class="text-sm font-mono font-black text-primary truncate">
            {{ data.metrics.firstGigDate || '—' }}
          </div>
          <div class="text-[10px] font-bold uppercase tracking-wider text-base-content/70">
            Första dok. gig
          </div>
          <div class="text-[10px] text-base-content/55 mt-0.5">
            {{ data.metrics.songsWithReleaseDateCount }} låtar med släppdatum
          </div>
        </div>
      </div>

      <!-- Master enable toggle -->
      <label class="flex items-start justify-between gap-4 p-3.5 rounded-2xl bg-base-200/80 border border-primary/20 cursor-pointer hover:border-primary/40 transition-all">
        <div class="space-y-1">
          <span class="font-bold text-base-content block text-sm">
            Aktivera automatiska milstolpsnotiser till Discord
          </span>
          <p class="text-[11px] text-base-content/75 leading-relaxed">
            Vid första aktivering sparas alla redan uppnådda historiska milstolpar tyst som <strong>baslinje</strong> utan att skicka retroaktiva meddelanden. Inställda spelningar räknas aldrig.
          </p>
        </div>
        <input
          v-model="form.enabled"
          type="checkbox"
          data-testid="milestones-enabled-toggle"
          class="toggle toggle-primary toggle-md shrink-0 mt-1"
        >
      </label>

      <!-- Categories & Thresholds -->
      <div class="grid md:grid-cols-2 gap-4">
        <div class="space-y-2">
          <h4 class="text-[11px] font-bold uppercase tracking-wider text-secondary">
            Aktiva kategorier
          </h4>

          <label class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-base-200/60 border border-primary/10 cursor-pointer text-xs">
            <span class="font-bold">🎸 Genomförda spelningar</span>
            <input v-model="form.categories.completed_gigs" type="checkbox" class="toggle toggle-primary toggle-xs">
          </label>

          <label class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-base-200/60 border border-primary/10 cursor-pointer text-xs">
            <span class="font-bold">🗺️ Unika spelplatser</span>
            <input v-model="form.categories.unique_venues" type="checkbox" class="toggle toggle-primary toggle-xs">
          </label>

          <label class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-base-200/60 border border-primary/10 cursor-pointer text-xs">
            <span class="font-bold">📸 Publicerade foton i galleriet</span>
            <input v-model="form.categories.published_photos" type="checkbox" class="toggle toggle-primary toggle-xs">
          </label>

          <label class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-base-200/60 border border-primary/10 cursor-pointer text-xs">
            <span class="font-bold">💿 Låtsläppsjubileum (Stockholmstid)</span>
            <input v-model="form.categories.release_anniversary" type="checkbox" class="toggle toggle-primary toggle-xs">
          </label>

          <label class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-base-200/60 border border-primary/10 cursor-pointer text-xs">
            <span class="font-bold">🎂 Årsdag för första dokumenterade giget</span>
            <input v-model="form.categories.first_gig_anniversary" type="checkbox" class="toggle toggle-primary toggle-xs">
          </label>
        </div>

        <div class="space-y-3">
          <h4 class="text-[11px] font-bold uppercase tracking-wider text-secondary">
            Tröskelvärden &amp; skydd
          </h4>

          <div>
            <label class="block text-[11px] font-bold text-base-content/85 mb-1">
              Spelningar (komma-separerade tal)
            </label>
            <input
              v-model="form.gigsThresholdsText"
              type="text"
              class="input input-bordered input-sm w-full bg-base-200 font-mono text-xs"
            >
          </div>

          <div>
            <label class="block text-[11px] font-bold text-base-content/85 mb-1">
              Unika spelplatser
            </label>
            <input
              v-model="form.venuesThresholdsText"
              type="text"
              class="input input-bordered input-sm w-full bg-base-200 font-mono text-xs"
            >
          </div>

          <div>
            <label class="block text-[11px] font-bold text-base-content/85 mb-1">
              Publicerade foton
            </label>
            <input
              v-model="form.photosThresholdsText"
              type="text"
              class="input input-bordered input-sm w-full bg-base-200 font-mono text-xs"
            >
          </div>

          <div>
            <label class="block text-[11px] font-bold text-base-content/85 mb-1">
              Max antal Discord-notiser per körning (1–5)
            </label>
            <input
              v-model.number="form.maxPerRun"
              type="number"
              min="1"
              max="5"
              class="input input-bordered input-sm w-28 bg-base-200 font-mono text-xs"
            >
          </div>
        </div>
      </div>

      <!-- Policy transparency note -->
      <p class="text-[11px] text-base-content/65 leading-relaxed bg-base-200/50 p-3 rounded-xl border border-base-content/10">
        <strong>Notera:</strong> Alla milstolpar beräknas enbart på bandets egen databas utan extern AI. YouTube-milstolpar är medvetet avvaktade p.g.a. YouTube API Services policybegränsningar kring 30-dagars lagring och vidarebefordran till tredjepartstjänster; Spotify-milstolpar ingår inte.
      </p>

      <!-- Action bar: Save + Local Message Preview toggle -->
      <div class="flex flex-wrap items-center justify-between gap-3 pt-1">
        <button
          type="button"
          class="btn btn-outline btn-sm rounded-xl font-bold text-xs cursor-pointer"
          data-testid="milestones-preview-toggle"
          @click="showPreviews = !showPreviews"
        >
          {{ showPreviews ? 'Dölj meddelandeförhandsvisning' : '👀 Förhandsgranska Discord-texter lokalt' }}
        </button>

        <button
          type="button"
          class="btn btn-primary btn-sm rounded-full font-bold px-6 cursor-pointer"
          data-testid="milestones-save-btn"
          :disabled="isSaving"
          @click="saveMilestonesConfig"
        >
          <span v-if="isSaving" class="loading loading-spinner loading-xs" />
          <span>💾 Spara milstolpsinställningar</span>
        </button>
      </div>

      <!-- Local Message Previews (never sends to Discord) -->
      <div v-if="showPreviews" class="space-y-2.5 pt-2 border-t border-primary/15" data-testid="milestones-local-previews">
        <h4 class="text-xs font-bold text-primary uppercase tracking-wider">
          Lokal förhandsvisning (skickar inget till Discord)
        </h4>
        <div class="grid md:grid-cols-2 gap-3">
          <div
            v-for="preview in data.previews"
            :key="preview.category"
            class="p-3.5 rounded-2xl bg-[#2b2d31] text-[#dbdee1] border-l-4 border-[#e2bd72] space-y-1.5 text-xs"
          >
            <div class="text-[10px] font-mono uppercase tracking-wider text-[#e2bd72]">
              {{ preview.label }}
            </div>
            <div class="font-bold text-white">
              {{ preview.title }}
            </div>
            <p class="whitespace-pre-line text-[11px] leading-relaxed text-[#dbdee1]/90">
              {{ preview.message }}
            </p>
          </div>
        </div>
      </div>

      <!-- Recorded Milestones Ledger / History -->
      <div class="space-y-2 pt-2 border-t border-primary/15">
        <div class="flex items-center justify-between">
          <h4 class="text-xs font-bold text-secondary uppercase tracking-wider">
            Registrerade milstolpar &amp; leveransstatus ({{ data.history.length }})
          </h4>
        </div>

        <div v-if="data.history.length === 0" class="text-xs text-base-content/60 italic py-2">
          Inga milstolpar registrerade ännu. När funktionen aktiveras registreras redan uppnådda trösklar tyst som baslinje här.
        </div>

        <div v-else class="overflow-x-auto max-h-72 overflow-y-auto rounded-xl border border-primary/15">
          <table class="table table-xs w-full">
            <thead>
              <tr class="bg-base-200/80 text-[10px] uppercase">
                <th>Milstolpe</th>
                <th>Datum</th>
                <th>Status</th>
                <th>Orsak / Detalj</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in data.history" :key="row.id">
                <td class="font-bold text-xs">
                  <div>{{ row.title }}</div>
                  <div class="text-[10px] font-mono text-base-content/55">
                    {{ row.milestoneKey }}
                  </div>
                </td>
                <td class="font-mono text-[11px] whitespace-nowrap">
                  {{ row.evaluatedDate }}
                </td>
                <td>
                  <span class="badge badge-xs font-bold whitespace-nowrap" :class="statusBadgeMeta(row.deliveryStatus).cls">
                    {{ statusBadgeMeta(row.deliveryStatus).label }}
                  </span>
                </td>
                <td class="text-[11px] text-base-content/75">
                  {{ row.statusReason || '—' }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>
  </section>
</template>
