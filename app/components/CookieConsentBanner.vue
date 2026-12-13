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
  <ClientOnly>
    <div>
      <!-- 1. Floating Bottom Banner (Shown only if not answered yet) -->
      <Transition
        enter-active-class="transition duration-400 ease-out"
        enter-from-class="opacity-0 translate-y-8"
        enter-to-class="opacity-100 translate-y-0"
        leave-active-class="transition duration-300 ease-in"
        leave-from-class="opacity-100 translate-y-0"
        leave-to-class="opacity-0 translate-y-8"
      >
        <div
          v-if="!hasAnswered"
          role="region"
          :aria-label="t('cookies.banner_title')"
          class="fixed bottom-18 lg:bottom-4 inset-x-0 z-50 px-3 sm:px-6 pb-[env(safe-area-inset-bottom)] pointer-events-none"
        >
          <div class="max-w-4xl mx-auto bg-neutral/95 backdrop-blur-xl border-2 border-primary/45 rounded-2xl px-3.5 py-3 sm:px-5 sm:py-3.5 shadow-[0_8px_32px_rgba(0,0,0,0.8)] pointer-events-auto text-neutral-content">
            <div class="flex flex-col md:flex-row items-start md:items-center justify-between gap-2.5 md:gap-4">
              <!-- Compact Text Info -->
              <div class="flex items-start gap-2 min-w-0 flex-1">
                <span class="text-base sm:text-lg leading-none mt-0.5 shrink-0" aria-hidden="true">🍪</span>
                <p class="text-[11px] sm:text-xs text-neutral-content/85 leading-snug font-sans">
                  <strong class="font-heading text-xs sm:text-sm text-primary font-bold mr-1">{{ t('cookies.banner_title') }}:</strong>
                  <span>{{ t('cookies.banner_desc') }}</span>
                  <NuxtLink
                    :to="localePath('/privacy')"
                    class="text-primary hover:underline font-semibold ml-1 inline-flex items-center gap-0.5 whitespace-nowrap"
                  >
                    {{ t('cookies.read_policy') }} →
                  </NuxtLink>
                </p>
              </div>

              <!-- Equal-Weight Action Buttons -->
              <div class="flex flex-wrap items-center gap-1.5 sm:gap-2 w-full md:w-auto shrink-0 justify-end">
                <button
                  type="button"
                  class="btn btn-ghost btn-xs sm:btn-sm text-neutral-content/75 hover:text-primary hover:bg-base-200/20 text-[11px] sm:text-xs font-semibold rounded-full px-2.5 cursor-pointer"
                  @click="openSettings"
                >
                  <span aria-hidden="true">⚙️</span>
                  <span>{{ t('cookies.btn_customize') }}</span>
                </button>

                <button
                  type="button"
                  class="btn btn-outline btn-primary btn-xs sm:btn-sm rounded-full text-[11px] sm:text-xs font-bold px-3 sm:px-3.5 cursor-pointer"
                  @click="acceptNecessaryOnly"
                >
                  {{ t('cookies.btn_necessary_only') }}
                </button>

                <button
                  type="button"
                  class="btn btn-primary btn-xs sm:btn-sm rounded-full text-[11px] sm:text-xs font-bold px-3.5 sm:px-4 shadow-md shadow-primary/30 hover:scale-105 transition-transform cursor-pointer"
                  @click="acceptAll"
                >
                  ✓ {{ t('cookies.btn_accept_all') }}
                </button>
              </div>
            </div>
          </div>
        </div>
      </Transition>

      <!-- 2. Interactive Cookie Settings Modal -->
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
    </div>
  </ClientOnly>
</template>
