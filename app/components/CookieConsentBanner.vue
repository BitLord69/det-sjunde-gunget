<script setup lang="ts">
import { useCookieConsent } from '~/composables/useCookieConsent'

const { t, locale } = useI18n()
const localePath = useLocalePath()
const cookieModalTitleId = useId()
const mediaToggleId = useId()
const {
  consent,
  hasAnswered,
  isSettingsOpen,
  acceptAll,
  acceptNecessaryOnly,
  savePreferences,
  openSettings,
  closeSettings,
} = useCookieConsent()

// Local modal state for toggling
const mediaToggle = ref(true)

watch(
  () => consent.value?.media,
  (val) => {
    mediaToggle.value = val ?? true
  },
  { immediate: true },
)

const handleSaveCustom = () => {
  savePreferences(mediaToggle.value)
}

const onKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Escape' && isSettingsOpen.value) {
    closeSettings()
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <div class="contents">
    <!-- 1. In-Flow Top Banner (Shown directly below header before page content when unanswered; scrolls away with page) -->
    <section
      v-if="!hasAnswered"
      role="region"
      :aria-label="t('cookies.banner_title')"
      data-testid="cookie-consent-banner"
      class="w-full px-3 sm:px-6 pt-3 pb-1"
    >
      <div class="max-w-5xl mx-auto rounded-2xl bg-linear-to-b from-[#231912] via-[#18110c] to-[#120d09] text-[#f4ead8] border border-[#c89a4b]/65 px-4 py-4 sm:px-6 sm:py-4 shadow-xl">
        <div class="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <!-- Text Info & Customize Trigger -->
          <div class="min-w-0 flex-1 space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2 min-w-0">
                <span class="text-base sm:text-lg leading-none shrink-0" aria-hidden="true">🍪</span>
                <h2 class="font-heading text-base sm:text-lg text-[#ebd29c] font-bold leading-snug">
                  {{ t('cookies.banner_title') }}
                </h2>
              </div>

              <button
                type="button"
                class="text-xs font-bold text-[#ebd29c] hover:text-white underline underline-offset-4 decoration-[#ebd29c]/65 inline-flex items-center gap-1 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ebd29c] rounded px-1 py-0.5 shrink-0"
                @click="openSettings"
              >
                <span aria-hidden="true">⚙️</span>
                <span>{{ t('cookies.btn_customize') }}</span>
              </button>
            </div>

            <p class="text-xs sm:text-sm text-[#f4ead8]/90 leading-relaxed font-sans">
              <span>{{ t('cookies.banner_desc') }}</span>
              <NuxtLink
                :to="localePath('/privacy')"
                class="text-[#ebd29c] hover:text-white underline underline-offset-4 decoration-[#ebd29c]/70 font-bold ml-1 inline-flex items-center gap-0.5"
              >
                {{ t('cookies.read_policy') }} →
              </NuxtLink>
            </p>
          </div>

          <!-- Two Equally Prominent Gold Choice Buttons Side by Side (Wrapping Permitted on Narrow Screens) -->
          <div class="grid grid-cols-1 min-[340px]:grid-cols-2 lg:flex lg:flex-nowrap items-stretch gap-2.5 sm:gap-3 shrink-0">
            <button
              type="button"
              class="btn rounded-full bg-[#ebd29c] hover:bg-[#f3dfb3] text-[#24190c] border border-[#f5e3ba]/60 font-bold text-xs sm:text-sm px-4 sm:px-5 h-auto min-h-10 py-2 whitespace-normal leading-tight shadow-md transition-transform hover:scale-102 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#18110c]"
              @click="acceptNecessaryOnly"
            >
              {{ t('cookies.btn_necessary_only') }}
            </button>

            <button
              type="button"
              class="btn rounded-full bg-[#ebd29c] hover:bg-[#f3dfb3] text-[#24190c] border border-[#f5e3ba]/60 font-bold text-xs sm:text-sm px-4 sm:px-5 h-auto min-h-10 py-2 whitespace-normal leading-tight shadow-md transition-transform hover:scale-102 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#18110c]"
              @click="acceptAll"
            >
              {{ t('cookies.btn_accept_all') }}
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- 2. Interactive Cookie Settings Modal -->
    <ClientOnly>
      <Transition
        enter-active-class="transition duration-200 ease-out"
        enter-from-class="opacity-0 scale-95"
        enter-to-class="opacity-100 scale-100"
        leave-active-class="transition duration-150 ease-in"
        leave-from-class="opacity-100 scale-100"
        leave-to-class="opacity-0 scale-95"
      >
        <div
          v-if="isSettingsOpen"
          class="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
          @click="closeSettings"
        >
          <div
            role="dialog"
            aria-modal="true"
            :aria-labelledby="cookieModalTitleId"
            class="bg-neutral text-neutral-content border border-primary/40 rounded-3xl p-6 sm:p-8 max-w-xl w-full shadow-2xl space-y-6 relative"
            @click.stop
          >
            <!-- Header -->
            <div class="flex items-center justify-between border-b border-primary/20 pb-4">
              <div class="flex items-center gap-2.5">
                <span class="text-2xl" aria-hidden="true">⚙️</span>
                <h3 :id="cookieModalTitleId" class="font-heading text-xl sm:text-2xl text-primary font-bold">
                  {{ t('cookies.modal_title') }}
                </h3>
              </div>
              <button
                type="button"
                class="btn btn-circle btn-sm btn-ghost hover:bg-base-200 text-neutral-content/70 hover:text-primary cursor-pointer"
                :aria-label="locale === 'en' ? 'Close cookie settings' : 'Stäng kakinställningar'"
                @click="closeSettings"
              >
                ✕
              </button>
            </div>

            <p class="text-xs sm:text-sm text-neutral-content/75 leading-relaxed">
              {{ t('cookies.modal_desc') }}
            </p>

            <!-- Cookie Categories List -->
            <div class="space-y-4">
              <!-- 1. Necessary (Always on) -->
              <div class="p-4 rounded-2xl bg-base-200/50 border border-primary/20 flex items-start justify-between gap-4">
                <div class="space-y-1">
                  <div class="flex items-center gap-2">
                    <span class="font-bold text-sm text-primary">{{ t('cookies.cat_necessary_title') }}</span>
                    <span class="badge badge-xs badge-primary font-mono font-bold">{{ t('cookies.always_active') }}</span>
                  </div>
                  <p class="text-xs text-neutral-content/70">
                    {{ t('cookies.cat_necessary_desc') }}
                  </p>
                </div>
                <div class="pt-1 text-primary">
                  <span class="text-lg">🔒</span>
                </div>
              </div>

              <!-- 2. Third-party Media (YouTube & Spotify) -->
              <div class="p-4 rounded-2xl bg-base-200/50 border border-primary/20 flex items-start justify-between gap-4">
                <div class="space-y-1">
                  <div class="flex items-center gap-2">
                    <label :for="mediaToggleId" class="font-bold text-sm text-primary cursor-pointer">{{ t('cookies.cat_media_title') }}</label>
                    <span class="text-xs text-secondary font-semibold">(YouTube & Spotify)</span>
                  </div>
                  <p class="text-xs text-neutral-content/70">
                    {{ t('cookies.cat_media_desc') }}
                  </p>
                </div>
                <div class="pt-1">
                  <input
                    :id="mediaToggleId"
                    v-model="mediaToggle"
                    type="checkbox"
                    class="toggle toggle-primary"
                  >
                </div>
              </div>
            </div>

            <!-- Footer Actions -->
            <div class="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-primary/20">
              <NuxtLink
                :to="localePath('/privacy')"
                class="text-xs text-secondary hover:underline"
                @click="closeSettings"
              >
                {{ t('cookies.read_policy') }} →
              </NuxtLink>

              <div class="flex items-center gap-2">
                <button
                  type="button"
                  class="btn btn-outline btn-primary btn-sm rounded-full text-xs font-bold"
                  @click="handleSaveCustom"
                >
                  {{ t('cookies.btn_save_choices') }}
                </button>
                <button
                  type="button"
                  class="btn btn-primary btn-sm rounded-full text-xs font-bold"
                  @click="acceptAll"
                >
                  {{ t('cookies.btn_accept_all') }}
                </button>
              </div>
            </div>
          </div>
        </div>
      </Transition>
    </ClientOnly>
  </div>
</template>
