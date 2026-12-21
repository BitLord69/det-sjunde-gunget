<script setup lang="ts">
const { t } = useI18n()

const isOpen = ref(false)
const copied = ref(false)
let copiedTimer: ReturnType<typeof setTimeout> | null = null

const feedHttpsUrl = computed(() => {
  if (import.meta.client && window.location.origin) {
    return `${window.location.origin}/api/gigs/calendar.ics`
  }
  return 'https://www.sjundegunget.se/api/gigs/calendar.ics'
})

const webcalUrl = computed(() => feedHttpsUrl.value.replace(/^https?:\/\//i, 'webcal://'))

const googleSubscribeUrl = computed(
  () => `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcalUrl.value)}`,
)

const copyFeedUrl = async () => {
  if (!import.meta.client) return
  try {
    await navigator.clipboard.writeText(feedHttpsUrl.value)
    copied.value = true
    if (copiedTimer) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
      copied.value = false
    }, 2400)
  } catch {
    // Fallback: user can copy directly from the readonly input field
  }
}

onBeforeUnmount(() => {
  if (copiedTimer) clearTimeout(copiedTimer)
})
</script>

<template>
  <div class="space-y-3" data-testid="gig-calendar-subscribe">
    <div class="flex flex-wrap items-center justify-end gap-2">
      <button
        type="button"
        class="btn btn-sm rounded-full font-bold border border-primary/40 bg-base-200/80 hover:bg-primary hover:text-primary-content text-primary inline-flex items-center gap-2 cursor-pointer transition-colors"
        :aria-expanded="isOpen"
        aria-controls="gig-calendar-subscribe-panel"
        data-testid="gig-calendar-subscribe-toggle"
        @click="isOpen = !isOpen"
      >
        <span aria-hidden="true">📅</span>
        <span>{{ t('gigs.subscribe_button') }}</span>
        <span class="text-[10px] opacity-80" aria-hidden="true">{{ isOpen ? '▴' : '▾' }}</span>
      </button>
    </div>

    <div
      v-if="isOpen"
      id="gig-calendar-subscribe-panel"
      class="p-4 sm:p-5 rounded-2xl bg-base-200/85 border border-primary/30 shadow-lg space-y-4 text-sm"
      data-testid="gig-calendar-subscribe-panel"
    >
      <div class="space-y-1">
        <h3 class="font-heading text-base sm:text-lg font-bold text-primary">
          📅 {{ t('gigs.subscribe_title') }}
        </h3>
        <p class="text-xs sm:text-sm text-base-content/75">
          {{ t('gigs.subscribe_desc') }}
        </p>
      </div>

      <!-- Direct Client Buttons -->
      <div class="flex flex-wrap items-center gap-2">
        <a
          :href="webcalUrl"
          class="btn btn-sm btn-primary rounded-full font-bold inline-flex items-center gap-1.5"
          data-testid="gig-subscribe-webcal"
        >
          <span aria-hidden="true">🍎</span>
          <span>{{ t('gigs.subscribe_apple_outlook') }}</span>
        </a>

        <a
          :href="googleSubscribeUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="btn btn-sm btn-outline btn-secondary rounded-full font-bold inline-flex items-center gap-1.5"
          data-testid="gig-subscribe-google"
        >
          <span aria-hidden="true">📆</span>
          <span>{{ t('gigs.subscribe_google') }}</span>
        </a>
      </div>

      <!-- Copyable Subscription URL -->
      <div class="space-y-1.5">
        <label for="gig-calendar-feed-url" class="block text-[11px] font-mono uppercase tracking-wider text-secondary font-bold">
          {{ t('gigs.subscribe_url_label') }}
        </label>
        <div class="flex flex-col sm:flex-row gap-2">
          <input
            id="gig-calendar-feed-url"
            :value="feedHttpsUrl"
            type="text"
            readonly
            class="input input-bordered input-sm bg-base-100 font-mono text-xs flex-1 select-all"
            @focus="($event.target as HTMLInputElement).select()"
          >
          <button
            type="button"
            class="btn btn-sm btn-outline btn-primary rounded-lg font-bold shrink-0 cursor-pointer"
            data-testid="gig-subscribe-copy-btn"
            @click="copyFeedUrl"
          >
            {{ copied ? `✓ ${t('gigs.subscribe_copied')}` : `📋 ${t('gigs.subscribe_copy')}` }}
          </button>
        </div>
      </div>

      <!-- Client Instructions & Honest Refresh Note -->
      <div class="grid sm:grid-cols-2 gap-3 text-xs text-base-content/75 pt-1 border-t border-primary/15">
        <div>
          <strong class="text-base-content/90 block mb-0.5">{{ t('gigs.subscribe_google_help_title') }}</strong>
          <p>{{ t('gigs.subscribe_google_help_body') }}</p>
        </div>
        <div>
          <strong class="text-base-content/90 block mb-0.5">{{ t('gigs.subscribe_outlook_help_title') }}</strong>
          <p>{{ t('gigs.subscribe_outlook_help_body') }}</p>
        </div>
      </div>

      <p class="text-[11px] font-mono text-base-content/60">
        ℹ️ {{ t('gigs.subscribe_refresh_note') }}
      </p>
    </div>
  </div>
</template>
