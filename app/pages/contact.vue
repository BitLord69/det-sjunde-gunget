<script setup lang="ts">
const { t, locale } = useI18n()
const localePath = useLocalePath()
const { contactEmail } = useSiteSettings()

const bookingFormSection = ref<HTMLElement | null>(null)

const focusBookingSection = () => {
  if (import.meta.server) return
  requestAnimationFrame(() => {
    bookingFormSection.value?.focus({ preventScroll: true })
  })
}

onMounted(() => {
  if (window.location.hash === '#booking-form') {
    focusBookingSection()
  }
})

useSeoMeta({
  title: () => `${t('seo.contact_title')}`,
  description: () => t('seo.contact_desc'),
  ogTitle: () => `${t('seo.contact_og_title')}`,
  ogDescription: () => t('seo.contact_og_desc'),
  ogImage: '/media/og/og-share.jpg',
})
</script>

<template>
  <div class="mx-auto max-w-7xl px-6 pt-4 sm:pt-6 pb-12 lg:px-10 space-y-6 sm:space-y-8">
    <!-- Header -->
    <PageHeader :title="t('contact.title')" :description="t('contact.desc')" />

    <!-- BOOK-01: Mobile Quick Jump to Booking Form (preserves desktop 2-col layout & avoids auto-opening keyboard) -->
    <div class="lg:hidden">
      <a
        href="#booking-form"
        class="btn btn-primary w-full rounded-full font-bold text-sm shadow-lg shadow-primary/25 flex items-center justify-center gap-2"
        @click="focusBookingSection"
      >
        <span aria-hidden="true">✉️</span>
        <span>{{ locale === 'en' ? 'Jump to booking form' : 'Gå direkt till bokningsförfrågan' }}</span>
        <span aria-hidden="true">↓</span>
      </a>
    </div>

    <!-- Promoter & Tech Rider Alert Banner -->
    <div class="rounded-2xl p-4 sm:p-5 bg-linear-to-r from-base-200 via-primary/10 to-base-200 border-2 border-primary/40 shadow-lg flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
      <div class="flex items-center gap-3">
        <span class="text-3xl shrink-0">🎛️</span>
        <div>
          <h2 class="font-heading text-base sm:text-lg text-primary font-bold">{{ t('contact.epk_banner_title') }}</h2>
          <p class="text-xs text-base-content/80 mt-0.5">
            {{ t('contact.epk_banner_desc') }}
          </p>
        </div>
      </div>
      <NuxtLink
        :to="localePath('/epk')"
        class="btn btn-sm btn-primary rounded-full font-bold gap-1 text-xs shadow self-stretch sm:self-auto shrink-0"
      >
        <span>🎤</span>
        <span>{{ t('contact.epk_banner_btn') }}</span>
      </NuxtLink>
    </div>

    <div class="grid lg:grid-cols-[1fr_1.1fr] gap-8 lg:gap-12 items-start">
      <!-- Left: Contact Details & Tech Rider -->
      <div class="space-y-8 min-w-0">
        <div class="rounded-2xl p-5 sm:p-8 bg-linear-to-b from-[#231710] via-[#150e09] to-[#0b0705] text-[#f4ead8] border-3 sm:border-4 border-[#9e631b]/80 dark:border-primary/40 shadow-xl space-y-6">
          <h2 class="font-heading text-2xl text-[#ebd29c] font-bold">{{ t('contact.details_title') }}</h2>
          
          <div class="space-y-4 text-sm font-medium text-[#f4ead8]">
            <div class="flex items-start gap-3">
              <span class="text-xl" aria-hidden="true">✉️</span>
              <div class="min-w-0">
                <span class="text-xs text-[#d6a25e] uppercase font-bold tracking-wide block">{{ t('contact.booking_email_label') }}</span>
                <a :href="`mailto:${contactEmail}`" class="text-[#ebd29c] font-bold hover:underline break-all">{{ contactEmail }}</a>
              </div>
            </div>

            <div class="flex items-start gap-3">
              <IconMapPin class="w-6 h-6 text-[#ebd29c] shrink-0 mt-0.5" />
              <div class="min-w-0">
                <span class="text-xs text-[#d6a25e] uppercase font-bold tracking-wide block">{{ t('contact.area_label') }}</span>
                <span class="text-[#f4ead8]">{{ t('contact.area_val') }}</span>
              </div>
            </div>

            <div class="flex items-start gap-3">
              <span class="text-xl" aria-hidden="true">🎸</span>
              <div class="min-w-0">
                <span class="text-xs text-[#d6a25e] uppercase font-bold tracking-wide block">{{ t('contact.lineup_label') }}</span>
                <span class="text-[#f4ead8]">{{ t('contact.lineup_val') }}</span>
              </div>
            </div>

            <!-- Social channels -->
            <div class="pt-4 border-t border-[#ebd29c]/20">
              <span class="text-xs text-[#d6a25e] uppercase font-bold tracking-wide block mb-2.5">{{ t('contact.follow_listen') }}</span>
              <div class="flex flex-wrap items-center gap-3">
                <a
                  href="https://www.facebook.com/Detsjundegunget"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="tooltip tooltip-top w-9 h-9 rounded-full bg-white/5 border border-[#ebd29c]/35 flex items-center justify-center text-[#f4ead8]/90 hover:text-[#ebd29c] hover:border-[#ebd29c] hover:scale-110 transition-all"
                  data-tip="Facebook"
                  aria-label="Facebook"
                >
                  <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>
                </a>
                <a
                  href="https://www.instagram.com/det7egunget/"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="tooltip tooltip-top w-9 h-9 rounded-full bg-white/5 border border-[#ebd29c]/35 flex items-center justify-center text-[#f4ead8]/90 hover:text-[#d6a25e] hover:border-[#d6a25e] hover:scale-110 transition-all"
                  data-tip="Instagram"
                  aria-label="Instagram"
                >
                  <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zM12 0C8.741 0 8.333.014 7.053.072 2.695.272.273 2.69.073 7.052.014 8.333 0 8.741 0 12c0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98C8.333 23.986 8.741 24 12 24c3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98C15.668.014 15.259 0 12 0zm0 5.838a6.162 6.162 0 100 12.324 6.162 6.162 0 000-12.324zM12 16a4 4 0 110-8 4 4 0 010 8zm6.406-11.845a1.44 1.44 0 100 2.881 1.44 1.44 0 000-2.881z"/></svg>
                </a>
                <a
                  href="https://open.spotify.com/search/Det%207%3Ae%20Gunget"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="tooltip tooltip-top w-9 h-9 rounded-full bg-white/5 border border-[#ebd29c]/35 flex items-center justify-center text-[#f4ead8]/90 hover:text-emerald-400 hover:border-emerald-500/50 hover:scale-110 transition-all"
                  :data-tip="t('contact.spotify_soon')"
                  :aria-label="t('contact.spotify_soon')"
                >
                  <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z"/></svg>
                </a>
                <a
                  href="https://www.youtube.com/@det7egunget"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="tooltip tooltip-top w-9 h-9 rounded-full bg-white/5 border border-[#ebd29c]/35 flex items-center justify-center text-[#f4ead8]/90 hover:text-red-400 hover:border-red-500/50 hover:scale-110 transition-all"
                  data-tip="YouTube"
                  aria-label="YouTube"
                >
                  <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg>
                </a>
              </div>
            </div>
          </div>
        </div>

        <!-- Technical rider teaser with direct EPK Link -->
        <div class="stage-card p-6 rounded-2xl border border-primary/20 space-y-4">
          <div class="flex items-center justify-between gap-2">
            <h3 class="font-heading text-xl text-primary font-bold">{{ t('contact.simple_band_title') }}</h3>
            <span class="badge badge-sm badge-neutral border-primary/30 text-[10px] font-mono">STAGE RIDER</span>
          </div>
          <p class="text-xs text-base-content/80 leading-relaxed">
            {{ t('contact.simple_band_desc') }}
          </p>
          <ul class="space-y-1.5 text-xs text-base-content/75 list-disc list-inside">
            <li>{{ t('contact.req_power') }}</li>
            <li>{{ t('contact.req_stage') }}</li>
            <li>{{ t('contact.req_vibe') }}</li>
          </ul>

          <div class="pt-3 border-t border-primary/15 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            <span class="text-[11px] text-base-content/60 font-medium">
              {{ locale === 'en' ? 'Stage plot, input list & press photos for promoters:' : 'Scenplot, kanallista & pressfoton för arrangörer:' }}
            </span>
            <NuxtLink
              :to="localePath('/epk')"
              class="group btn btn-xs sm:btn-sm btn-primary rounded-full font-bold px-4 inline-flex items-center gap-1.5 text-xs shadow self-start sm:self-auto"
            >
              <span>🎤</span>
              <span>{{ locale === 'en' ? 'Press Kit & Rider (EPK)' : 'Presskit & Rider (EPK)' }}</span>
              <SectionArrow />
            </NuxtLink>
          </div>
        </div>
      </div>

      <!-- Right: Reusable Booking Form -->
      <section
        id="booking-form"
        ref="bookingFormSection"
        tabindex="-1"
        :aria-label="locale === 'en' ? 'Booking enquiry form' : 'Bokningsförfrågan'"
        class="scroll-mt-24 rounded-3xl focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-base-100"
      >
        <BookingForm />
      </section>
    </div>
  </div>
</template>
