<script setup lang="ts">
const { locale, t } = useI18n()
const { getGoogleCalendarUrl, downloadIcsFile } = useCalendarExport()
const { trackPublicEvent } = usePublicAnalytics()

export interface GigSetlistTrack {
  id?: string
  songId?: string | null
  title: string
  artist?: string | null
  isOriginal?: boolean
  setName?: string | null
  notes?: string | null
}

export interface GigItem {
  id: string
  date: number | string | Date
  venue: string
  city: string
  ticketUrl?: string | null
  status?: 'upcoming' | 'sold_out' | 'free' | 'cancelled' | 'completed' | string | null
  isFree?: boolean | null
  notesSv?: string | null
  notesEn?: string | null
  posterUrl?: string | null
  setlist?: string | GigSetlistTrack[] | null
}

interface Props {
  gig: GigItem
  index?: number
}

const props = withDefaults(defineProps<Props>(), {
  index: 0,
})

const emit = defineEmits<{
  (e: 'openPoster' | 'openSouvenir', gig: GigItem): void
}>()

const isTorn = ref(false)
const isSetlistOpen = ref(false)
const showOfficialPosterModal = ref(false)

const tearTicket = () => {
  isTorn.value = true
}

const toggleSetlist = () => {
  isSetlistOpen.value = !isSetlistOpen.value
}

const formatGigDate = (dateVal: number | string | Date) => formatGigDateInStockholm(dateVal, locale.value)

const parseGigSetlist = (setlistRaw: GigItem['setlist']): GigSetlistTrack[] => {
  if (!setlistRaw) return []
  if (Array.isArray(setlistRaw)) return setlistRaw
  try {
    const parsed: unknown = JSON.parse(setlistRaw)
    return Array.isArray(parsed) ? (parsed as GigSetlistTrack[]) : []
  } catch {
    return []
  }
}

const groupGigSetlist = (setlistRaw: GigItem['setlist']): Record<string, GigSetlistTrack[]> => {
  const tracks = parseGigSetlist(setlistRaw)
  if (!tracks.length) return {}
  const groups: Record<string, GigSetlistTrack[]> = {}
  for (const track of tracks) {
    const setName = track.setName || 'Set 1'
    if (!groups[setName]) {
      groups[setName] = []
    }
    groups[setName].push(track)
  }
  return groups
}

const ticketSerial = computed(() => {
  const parts = getCalendarDateParts(props.gig.date)
  if (!parts) return `D7G-0000-0000-${String(props.index + 1).padStart(3, '0')}`
  return `D7G-${parts.year}-${String(parts.month).padStart(2, '0')}${String(parts.day).padStart(2, '0')}-${String(props.index + 1).padStart(3, '0')}`
})

const exportGigSetlistAsTxt = () => {
  if (import.meta.server) return

  const dateStr = formatCalendarIsoDate(props.gig.date)

  let output = '============================================================\r\n'
  output += `DET 7:e GUNGET — SETLISTA @ ${props.gig.venue.toUpperCase()} (${props.gig.city.toUpperCase()})\r\n`
  output += `Speldatum: ${dateStr}\r\n`
  output += 'Webb: https://www.sjundegunget.se\r\n'
  output += '============================================================\r\n\r\n'

  const groups = groupGigSetlist(props.gig.setlist)
  const setNames = Object.keys(groups)

  if (!setNames.length) {
    output += 'Inga låtar i låtlistan för denna spelning.\r\n'
  } else {
    for (const sName of setNames) {
      const tracks = groups[sName] || []
      output += `------------------------------------------------------------\r\n`
      output += `[${sName.toUpperCase()}] (${tracks.length} låtar)\r\n`
      output += `------------------------------------------------------------\r\n`

      tracks.forEach((track, idx: number) => {
        const num = String(idx + 1).padStart(2, '0')
        const originalTag = track.isOriginal ? ' [Egen låt]' : (track.artist ? ` (${track.artist})` : '')
        output += `${num}. ${track.title}${originalTag}\r\n`
        if (track.notes) {
          output += `    * Notering: ${track.notes}\r\n`
        }
      })
      output += '\r\n'
    }
  }

  output += '============================================================\r\n'
  output += 'Det 7:e Gunget • Blues & rock med glimt i ögat\r\n'
  output += '============================================================\r\n'

  const blob = new Blob([output], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  const cleanVenue = props.gig.venue.toLowerCase().replace(/[^a-z0-9]/g, '-')
  link.download = `det-7e-gunget-setlista-${cleanVenue}-${dateStr}.txt`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}
</script>

<template>
  <div
    class="relative rounded-2xl sm:rounded-3xl border-2 transition-all duration-300 overflow-hidden shadow-xl"
    :class="[
      isTorn
        ? 'border-accent/40 bg-base-200/90 shadow-accent/10 translate-x-1'
        : 'border-[#c89d5c] bg-[#fbf8f1] hover:border-primary hover:shadow-2xl hover:-translate-y-0.5',
      index === 0 && !isTorn ? 'gunget-amber-aura' : '',
    ]"
  >
    <div class="flex flex-col md:flex-row items-stretch">
      <!-- LEFT STUB: Date Perforation & Calendar Stamp (subtle printed-ticket cardboard Hover 3D) -->
      <Hover3DCard
        material="ticket"
        light-surface
        class="w-full md:w-36 shrink-0"
        :inner-class="[
          'w-full h-full p-5 sm:p-6 flex flex-col items-center justify-center text-center relative border-b-2 md:border-b-0 md:border-r-2 border-dashed select-none',
          isTorn
            ? 'border-accent/30 bg-accent/10'
            : 'border-primary/30 bg-linear-to-b from-primary via-primary/90 to-amber-700',
        ].join(' ')"
      >
        <!-- Perforation holes -->
        <div class="absolute right-0 top-0 bottom-0 flex flex-col justify-between py-3">
          <div v-for="hole in 6" :key="hole" class="w-3 h-3 rounded-full bg-base-100/80 -mr-1.5" />
        </div>

        <template v-if="!isTorn">
          <span class="text-4xl sm:text-5xl font-heading font-black text-neutral leading-none">
            {{ formatGigDate(gig.date).day }}
          </span>
          <span class="text-xs sm:text-sm font-mono font-bold text-neutral/90 tracking-wider mt-1">
            {{ formatGigDate(gig.date).month }}
          </span>
          <span class="text-[10px] font-mono text-neutral/70 mt-0.5">
            {{ formatGigDate(gig.date).year }}
          </span>
          <div class="mt-3 w-full border-t border-neutral/30 pt-2">
            <span class="text-[9px] font-mono font-bold text-neutral/80 uppercase tracking-wider">
              {{ t('gigs.at_time') }} {{ formatGigDate(gig.date).time }}
            </span>
          </div>
        </template>
        <template v-else>
          <span class="text-2xl">✅</span>
          <span class="text-[10px] font-mono font-bold text-accent mt-1">{{ t('gigs.saved') }}</span>
        </template>
      </Hover3DCard>

      <!-- RIGHT STUB: Venue, Details, Actions -->
      <div
        class="grow p-5 sm:p-6 flex flex-col justify-between relative"
        :class="isTorn ? '' : 'text-stone-900'"
      >
        <!-- Status stamp -->
        <div
          class="absolute top-3 right-3 sm:top-4 sm:right-4 font-mono font-black text-[10px] uppercase px-3 py-1 rounded-full border-2 transform -rotate-6"
          :class="
            gig.status === 'cancelled'
              ? 'text-red-800 border-red-700 bg-red-100'
              : gig.status === 'sold_out'
                ? 'text-red-700 border-red-600 bg-red-50'
                : (gig.isFree || gig.status === 'free')
                  ? 'text-emerald-700 border-emerald-600 bg-emerald-50'
                  : 'text-amber-700 border-amber-600 bg-amber-50'
          "
        >
          {{
            gig.status === 'cancelled'
              ? t('gigs.status_cancelled')
              : gig.status === 'sold_out'
                ? t('gigs.sold_out')
                : (gig.isFree || gig.status === 'free')
                  ? t('gigs.free_entry')
                  : t('gigs.tickets_available')
          }}
        </div>

        <!-- Venue & City -->
        <div>
          <div class="flex items-center gap-2 mb-1">
            <span
              class="text-[10px] font-mono font-bold uppercase tracking-wider"
              :class="isTorn ? 'text-secondary' : 'text-amber-700'"
            >
              {{ formatGigDate(gig.date).weekday }}
            </span>
          </div>
          <h2
            class="font-heading text-xl sm:text-2xl font-black leading-tight pr-24"
            :class="isTorn ? 'text-primary' : 'text-stone-900'"
          >
            {{ gig.venue }}
          </h2>
          <div class="flex items-center gap-1.5 mt-1">
            <IconMapPin class="w-4 h-4 text-primary shrink-0" />
            <span
              class="text-sm font-medium"
              :class="isTorn ? 'text-base-content/80' : 'text-stone-700'"
            >
              {{ gig.city }}
            </span>
          </div>

          <!-- Band banter / notes -->
          <p
            v-if="gig.notesSv || gig.notesEn"
            class="text-xs italic mt-3 leading-relaxed max-w-md"
            :class="isTorn ? 'text-base-content/70' : 'text-stone-600'"
          >
            "{{ locale === 'en' && gig.notesEn ? gig.notesEn : gig.notesSv }}"
          </p>
        </div>

        <!-- Ticket Footer: Serial, Actions -->
        <div
          class="mt-5 pt-4 border-t flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3"
          :class="isTorn ? 'border-base-content/10' : 'border-stone-300'"
        >
          <!-- Serial Number -->
          <div
            class="font-mono text-[10px] tracking-wider"
            :class="isTorn ? 'text-base-content/40' : 'text-stone-400'"
          >
            {{ ticketSerial }} • DET 7:e GUNGET • ADMIT ONE
          </div>

          <!-- Action Buttons -->
          <div class="flex items-center gap-2 flex-wrap">
            <button
              v-if="parseGigSetlist(gig.setlist).length > 0"
              type="button"
              class="btn btn-sm rounded-full text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer"
              :class="
                isSetlistOpen
                  ? 'bg-secondary text-secondary-content shadow'
                  : 'btn-outline border-primary/30 hover:bg-primary/20 text-stone-800'
              "
              :aria-expanded="isSetlistOpen"
              @click="toggleSetlist"
            >
              <span class="swap swap-rotate" :class="isSetlistOpen ? 'swap-active' : ''" aria-hidden="true">
                <span class="swap-on">▴</span>
                <span class="swap-off">▾</span>
              </span>
              <span>{{ isSetlistOpen ? t('gigs.hide_setlist') : t('gigs.show_setlist', { count: parseGigSetlist(gig.setlist).length }) }}</span>
            </button>

            <span
              v-if="gig.status === 'cancelled'"
              class="text-xs font-bold text-rose-700 px-3 py-1 bg-rose-50 rounded-full border border-rose-200"
            >
              ✕ {{ t('gigs.status_cancelled') }}
            </span>
            <a
              v-else-if="gig.ticketUrl && gig.ticketUrl !== '#'"
              :href="gig.ticketUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="btn btn-sm rounded-full font-bold px-5 shadow-md text-xs"
              :class="gig.status === 'sold_out' ? 'btn-ghost border border-rose-300 text-rose-700' : 'btn-primary'"
              @click="trackPublicEvent('gig_ticket_click', { targetId: gig.id, targetLabel: `${gig.venue}, ${gig.city}` })"
            >
              <template v-if="gig.status === 'sold_out'">
                {{ t('gigs.sold_out_info') }} →
              </template>
              <template v-else-if="gig.isFree || gig.status === 'free'">
                ✓ {{ t('gigs.free_registration') }} →
              </template>
              <template v-else>
                🎫 {{ t('gigs.buy_ticket') }} →
              </template>
            </a>
            <span v-else-if="gig.status === 'sold_out'" class="text-xs font-bold text-rose-700 px-3 py-1 bg-rose-50 rounded-full border border-rose-200">
              {{ t('gigs.sold_out') }}
            </span>
            <span v-else-if="gig.isFree || gig.status === 'free'" class="text-xs font-bold text-emerald-600 px-3 py-1 bg-emerald-50 rounded-full border border-emerald-200">
              ✓ {{ t('gigs.free_entry') }}
            </span>

            <!-- Official Poster Button (if exists) -->
            <button
              v-if="gig.posterUrl"
              type="button"
              class="tooltip tooltip-top btn btn-warning btn-sm rounded-full text-xs font-bold border border-warning/30 hover:bg-warning/20 flex items-center gap-1.5 cursor-pointer text-stone-900 shadow-sm"
              data-tip="Visa officiell affisch"
              @click="showOfficialPosterModal = true; trackPublicEvent('gig_poster_view', { targetId: gig.id, targetLabel: `${gig.venue}, ${gig.city}` })"
            >
              <span>🖼️</span>
              <span>Officiell affisch</span>
            </button>

            <!-- Vintage Poster Button -->
            <button
              type="button"
              class="tooltip tooltip-top btn btn-ghost btn-sm rounded-full text-xs font-bold border border-primary/20 hover:bg-primary/10 flex items-center gap-1 cursor-pointer"
              :class="isTorn ? 'text-primary' : 'text-stone-700'"
              :data-tip="t('gigs.poster_btn') || 'Affisch'"
              @click="emit('openPoster', gig); trackPublicEvent('gig_poster_view', { targetId: gig.id, targetLabel: `${gig.venue}, ${gig.city}` })"
            >
              <span>🎨</span>
              <span>{{ gig.posterUrl ? 'Egen affisch' : (t('gigs.poster_btn') || 'Affisch') }}</span>
            </button>

            <!-- Digital Souvenir Ticket Button -->
            <button
              type="button"
              class="btn btn-ghost btn-sm rounded-full text-xs font-bold border border-primary/25 hover:bg-primary/10 flex items-center gap-1 cursor-pointer"
              :class="isTorn ? 'text-primary' : 'text-stone-700'"
              data-testid="upcoming-gig-souvenir-btn"
              @click="emit('openSouvenir', gig)"
            >
              <span aria-hidden="true">🎟️</span>
              <span>{{ t('gigs.souvenir_btn') }}</span>
            </button>

            <!-- Calendar Save Dropdown (suppressed for cancelled gigs) -->
            <div v-if="gig.status !== 'cancelled'" class="dropdown dropdown-end">
              <button
                tabindex="0"
                role="button"
                type="button"
                class="btn btn-ghost btn-sm rounded-full text-xs font-bold border border-primary/20 hover:bg-primary/10 flex items-center gap-1 cursor-pointer"
                :class="isTorn ? 'text-primary' : 'text-stone-700'"
              >
                <span>📅</span>
                <span>{{ t('gigs.save_date') }}</span>
                <span class="text-[9px] opacity-70">▼</span>
              </button>
              <ul tabindex="0" class="dropdown-content z-20 menu p-2 shadow-2xl bg-base-100 rounded-box w-52 text-xs border border-primary/30 mt-1 space-y-1">
                <li>
                  <a
                    :href="getGoogleCalendarUrl(gig)"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="font-bold flex items-center gap-2"
                    @click="tearTicket(); trackPublicEvent('gig_calendar_export', { targetId: gig.id, targetLabel: `${gig.venue}, ${gig.city}` })"
                  >
                    <span class="text-base">📅</span>
                    <span>{{ t('gigs.google_calendar') }}</span>
                  </a>
                </li>
                <li>
                  <button
                    type="button"
                    class="font-bold flex items-center gap-2 cursor-pointer"
                    @click="downloadIcsFile(gig); tearTicket()"
                  >
                    <span class="text-base">📲</span>
                    <span>Apple / Outlook (.ics)</span>
                  </button>
                </li>
              </ul>
            </div>

            <a
              :href="`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(gig.venue + ' ' + gig.city)}`"
              target="_blank"
              rel="noopener noreferrer"
              class="btn btn-ghost btn-sm rounded-full text-xs font-bold border border-primary/20 hover:bg-primary/10"
              :class="isTorn ? 'text-primary' : 'text-stone-700'"
            >
              🗺️ {{ t('gigs.directions') }}
            </a>
          </div>
        </div>

        <!-- EXPANDABLE GIG SETLIST DRAWER -->
        <Transition
          enter-active-class="transition duration-200 ease-out"
          enter-from-class="opacity-0 -translate-y-2"
          enter-to-class="opacity-100 translate-y-0"
          leave-active-class="transition duration-150 ease-in"
          leave-from-class="opacity-100 translate-y-0"
          leave-to-class="opacity-0 -translate-y-2"
        >
          <div
            v-if="isSetlistOpen && parseGigSetlist(gig.setlist).length > 0"
            class="mt-4 p-5 rounded-2xl bg-[#faf6ed] border-2 border-[#dfd2be] shadow-inner space-y-4 select-text"
          >
            <div class="flex flex-col sm:flex-row sm:items-center justify-between border-b border-[#8c765c]/30 pb-2 gap-2">
              <div class="font-mono text-xs font-black uppercase text-[#801b1c] flex items-center gap-1.5">
                <span>📋</span> {{ t('gigs.planned_setlist', { venue: gig.venue }) }}
              </div>
              
              <div class="flex items-center gap-3">
                <span class="text-[10px] font-mono text-[#735e47] font-bold">{{ t('gigs.total_songs', { count: parseGigSetlist(gig.setlist).length }) }}</span>
                <button
                  type="button"
                  class="tooltip tooltip-left btn btn-xs rounded-full bg-[#ede0c8] hover:bg-primary hover:text-neutral text-[#735e47] border border-[#a8957e]/40 font-mono text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                  :data-tip="t('gigs.download_setlist_txt')"
                  @click="exportGigSetlistAsTxt"
                >
                  <span>📄</span>
                  <span>.txt</span>
                </button>
              </div>
            </div>

            <!-- Multi-Set Sections (Set 1, Set 2, Set 3, Extranummer) -->
            <div class="space-y-4">
              <div
                v-for="(setTracks, sName) in groupGigSetlist(gig.setlist)"
                :key="sName"
                class="space-y-2"
              >
                <!-- Set Section Header -->
                <div class="flex items-center gap-2 border-b border-[#8c765c]/25 pb-1">
                  <span class="font-mono text-xs font-black uppercase tracking-wider text-[#801b1c]">
                    ▶ {{ sName }}
                  </span>
                  <span class="text-[10px] font-mono text-[#735e47]">{{ t('gigs.songs_count', { count: setTracks.length }) }}</span>
                </div>

                <div class="grid sm:grid-cols-2 gap-2 text-xs font-mono">
                  <div
                    v-for="(track, tIdx) in setTracks"
                    :key="tIdx"
                    class="flex items-center justify-between p-2 rounded-lg bg-[#f3ebd9]/75 hover:bg-[#ede0c8] transition-colors"
                  >
                    <div class="flex items-center gap-2 min-w-0 pr-2">
                      <span class="font-bold text-[#801b1c] text-[11px]">{{ tIdx + 1 }}.</span>
                      <span class="truncate font-semibold text-stone-900">{{ track.title }}</span>
                      <span v-if="track.artist" class="text-[10px] text-stone-500 truncate">({{ track.artist }})</span>
                    </div>

                    <div class="flex items-center gap-1 shrink-0">
                      <span
                        v-if="track.isOriginal"
                        class="badge badge-xs bg-[#801b1c] text-white border-none font-bold"
                      >
                        {{ t('lyrics.original_badge') }}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </Transition>
      </div>
    </div>

    <!-- OFFICIAL POSTER LIGHTBOX MODAL -->
    <Teleport to="body">
      <div
        v-if="showOfficialPosterModal && gig.posterUrl"
        class="fixed inset-0 z-60 bg-black/85 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto"
        @click.self="showOfficialPosterModal = false"
      >
        <div class="stage-card p-5 sm:p-7 rounded-3xl border border-primary/40 shadow-2xl max-w-lg w-full bg-base-100 space-y-4 my-auto flex flex-col items-center">
          <div class="flex items-center justify-between w-full border-b border-primary/20 pb-3">
            <div>
              <h3 class="font-heading text-lg font-bold text-primary flex items-center gap-2">
                <span>🖼️</span>
                <span>Officiell Konsertaffisch</span>
              </h3>
              <p class="text-xs text-base-content/70">
                {{ gig.venue }} i {{ gig.city }}
              </p>
            </div>
            <button
              type="button"
              class="btn btn-ghost btn-sm btn-circle text-lg"
              @click="showOfficialPosterModal = false"
            >
              ✕
            </button>
          </div>

          <div class="max-h-[65vh] overflow-hidden rounded-xl border border-primary/40 shadow-2xl bg-black/40 flex items-center justify-center">
            <img
              :src="gig.posterUrl"
              :alt="'Konsertaffisch för ' + gig.venue"
              class="w-auto h-auto max-h-[65vh] max-w-full object-contain"
            >
          </div>

          <div class="flex items-center justify-between w-full pt-2 border-t border-primary/20 flex-wrap gap-2">
            <a
              :href="gig.posterUrl"
              download
              target="_blank"
              class="btn btn-primary btn-sm rounded-xl font-bold flex items-center gap-1.5 shadow-md shadow-primary/20"
            >
              <span>📥</span>
              <span>Ladda ner</span>
            </a>
            <button
              type="button"
              class="btn btn-outline btn-secondary btn-sm rounded-xl font-bold flex items-center gap-1.5"
              @click="showOfficialPosterModal = false; emit('openPoster', gig)"
            >
              <span>🎨</span>
              <span>Gör egen i Studion</span>
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>
