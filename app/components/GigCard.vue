<script setup lang="ts">
const { locale, t } = useI18n()
const { getGoogleCalendarUrl, downloadIcsFile } = useCalendarExport()

interface Gig {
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
}

interface Props {
  gig: Gig
  featured?: boolean
}

withDefaults(defineProps<Props>(), {
  featured: false,
})

const emit = defineEmits<{
  (e: 'openPoster', gig: Gig): void
}>()

const showOfficialPosterModal = ref(false)

const formatGigDate = (dateVal: number | string | Date) => {
  const parts = formatGigDateInStockholm(dateVal, locale.value)
  return {
    day: parts.day,
    month: parts.month,
    weekday: parts.shortWeekday,
    time: parts.time,
  }
}
</script>

<template>
  <div
    class="stage-card p-6 rounded-2xl relative flex flex-col justify-between transition-all duration-300 hover:-translate-y-1 hover:border-primary/50 group"
    :class="featured ? 'ring-2 ring-primary/40' : ''"
  >
    <!-- Gaffer tape badge on the corner -->
    <div class="absolute -top-3 -right-2 bg-secondary/80 text-neutral font-mono font-black text-[10px] uppercase px-3 py-1 rounded shadow transform rotate-3">
      {{
        gig.status === 'cancelled'
          ? t('gigs.status_cancelled')
          : gig.status === 'sold_out'
            ? (locale === 'en' ? 'Sold Out' : 'Utsålt')
            : (gig.isFree || gig.status === 'free')
              ? (locale === 'en' ? 'Free Entry' : 'Fri Entré')
              : (locale === 'en' ? 'Upcoming' : 'Kommande')
      }}
    </div>

    <div>
      <!-- Date Banner -->
      <div class="flex items-center gap-4 mb-4 pb-4 border-b border-white/10">
        <div class="bg-primary text-neutral text-center px-3.5 py-2 rounded-xl font-heading font-black shadow leading-none flex flex-col items-center justify-center shrink-0">
          <span class="text-2xl leading-none">{{ formatGigDate(gig.date).day }}</span>
          <span class="text-[10px] tracking-wider">{{ formatGigDate(gig.date).month }}</span>
        </div>
        <div class="min-w-0">
          <span class="text-xs font-bold uppercase text-secondary block truncate">
            {{ formatGigDate(gig.date).weekday }} • {{ t('gigs.at_time') }} {{ formatGigDate(gig.date).time }}
          </span>
          <h3 class="text-xl font-heading text-primary font-bold leading-tight group-hover:text-secondary transition-colors truncate">
            {{ gig.venue }}
          </h3>
          <span class="text-sm font-medium text-base-content/80 truncate block">{{ gig.city }}</span>
        </div>
      </div>

      <!-- Notes -->
      <p v-if="gig.notesSv || gig.notesEn" class="text-sm text-base-content/75 italic leading-relaxed mb-6">
        "{{ locale === 'en' && gig.notesEn ? gig.notesEn : (gig.notesSv || gig.notesEn) }}"
      </p>
    </div>

    <!-- Actions -->
    <div class="pt-4 border-t border-white/5 flex items-center justify-between flex-wrap gap-2">
      <div class="flex items-center gap-2">
        <span v-if="gig.status === 'cancelled'" class="text-xs font-bold text-error">
          ✕ {{ t('gigs.status_cancelled') }}
        </span>
        <a
          v-else-if="gig.ticketUrl && gig.ticketUrl !== '#'"
          :href="gig.ticketUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="group btn btn-sm rounded-full font-bold px-4 text-xs inline-flex items-center gap-1.5"
          :class="gig.status === 'sold_out' ? 'btn-ghost border border-error/40 text-error' : 'btn-primary'"
        >
          <span>
            {{
              gig.status === 'sold_out'
                ? t('gigs.sold_out_info')
                : (gig.isFree || gig.status === 'free')
                  ? t('gigs.free_registration')
                  : t('gigs.buy_ticket')
            }}
          </span>
          <SectionArrow />
        </a>
        <span v-else-if="gig.status === 'sold_out'" class="text-xs font-bold text-error">
          {{ t('gigs.sold_out') }}
        </span>
        <span v-else-if="gig.isFree || gig.status === 'free'" class="text-xs font-bold text-accent">
          {{ t('gigs.free_entry') }}
        </span>
        <span v-else class="text-xs font-medium text-base-content/60">
          {{ t('gigs.door_ticket') }}
        </span>

        <!-- Official Poster Button (if exists) -->
        <button
          v-if="gig.posterUrl"
          type="button"
          class="tooltip tooltip-top btn btn-warning btn-xs rounded-full font-mono text-[11px] font-bold border border-warning/30 hover:bg-warning/20 flex items-center gap-1 cursor-pointer text-stone-900 shadow-xs"
          data-tip="Visa officiell affisch"
          @click="showOfficialPosterModal = true"
        >
          <span>🖼️</span>
          <span class="hidden sm:inline">Affisch</span>
        </button>

        <!-- Vintage Poster Button (Generator) -->
        <button
          type="button"
          class="tooltip tooltip-top btn btn-ghost btn-xs rounded-full font-mono text-[11px] font-bold border border-primary/20 hover:bg-primary/20 flex items-center gap-1 cursor-pointer"
          :data-tip="gig.posterUrl ? 'Skapa egen affisch' : (t('gigs.poster_btn') || 'Affisch')"
          @click="emit('openPoster', gig)"
        >
          <span>🎨</span>
          <span class="hidden sm:inline">{{ gig.posterUrl ? 'Egen' : (t('gigs.poster_btn') || 'Affisch') }}</span>
        </button>

        <!-- Calendar Dropdown (suppressed for cancelled gigs) -->
        <div v-if="gig.status !== 'cancelled'" class="dropdown dropdown-top sm:dropdown-end">
          <button
            tabindex="0"
            role="button"
            type="button"
            class="tooltip tooltip-top btn btn-ghost btn-xs rounded-full font-mono text-[11px] font-bold border border-primary/20 hover:bg-primary/20 flex items-center gap-1 cursor-pointer"
            :data-tip="t('gigs.calendar_save')"
          >
            <span>📅</span>
            <span class="hidden sm:inline">{{ t('gigs.save_date') }}</span>
          </button>
          <ul tabindex="0" class="dropdown-content z-20 menu p-2 shadow-2xl bg-base-200 rounded-box w-48 text-xs border border-primary/30 mb-1 space-y-1">
            <li>
              <a
                :href="getGoogleCalendarUrl(gig)"
                target="_blank"
                rel="noopener noreferrer"
                class="font-bold flex items-center gap-2"
              >
                <span>📅</span>
                <span>{{ t('gigs.google_calendar') }}</span>
              </a>
            </li>
            <li>
              <button
                type="button"
                class="font-bold flex items-center gap-2 cursor-pointer"
                @click="downloadIcsFile(gig)"
              >
                <span>📲</span>
                <span>iCal / Outlook (.ics)</span>
              </button>
            </li>
          </ul>
        </div>
      </div>

      <a href="#contact" class="text-xs font-bold text-secondary hover:text-primary transition-colors underline decoration-secondary/30">
        {{ t('gigs.questions_about_gig') }}
      </a>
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
