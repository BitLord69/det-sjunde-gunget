<script setup lang="ts">
const { locale, setLocale, t } = useI18n()
const localePath = useLocalePath()
const colorMode = useColorMode()
const { isSfxMuted, toggleSfxMute } = useMechanicalSwitchSfx()

const sfxTooltip = computed(() => {
  if (locale.value === 'en') {
    return isSfxMuted.value
      ? 'Switch clicks OFF — quiet as an unplugged amp (click to turn on)'
      : 'Switch clicks ON — click to spare your ears (mute mechanical clicks)'
  }
  return isSfxMuted.value
    ? 'Knappklick AV — tyst som en urkopplad rörstärkare (klicka för att slå på)'
    : 'Knappklick PÅ — klicka för att skona öronen (tysta brytarna)'
})

const toggleColorMode = () => {
  colorMode.preference = colorMode.value === 'dark' ? 'light' : 'dark'
}

// Mobile Menu Drawer state (shared with mobile dock Meny button)
const isMobileMenuOpen = useState('mobile-menu-open', () => false)
const mobileMenuToggleRef = ref<HTMLButtonElement | null>(null)
const route = useRoute()

const closeMobileMenu = (restoreFocus = false) => {
  if (!isMobileMenuOpen.value) return
  isMobileMenuOpen.value = false
  if (restoreFocus) {
    nextTick(() => {
      mobileMenuToggleRef.value?.focus()
    })
  }
}

const handleDrawerKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Escape' && isMobileMenuOpen.value) {
    e.preventDefault()
    closeMobileMenu(true)
  }
}

watch(
  () => route.fullPath,
  () => {
    isMobileMenuOpen.value = false
  },
)

// Reading glasses mode
const isGlassesMode = ref(false)

onMounted(() => {
  const saved = localStorage.getItem('gunget-glasses-mode')
  if (saved === 'true') {
    isGlassesMode.value = true
    document.body.classList.add('reading-glasses-mode')
  }
  window.addEventListener('keydown', handleDrawerKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleDrawerKeydown)
})

const toggleGlassesMode = () => {
  isGlassesMode.value = !isGlassesMode.value
  if (isGlassesMode.value) {
    document.body.classList.add('reading-glasses-mode')
    localStorage.setItem('gunget-glasses-mode', 'true')
  } else {
    document.body.classList.remove('reading-glasses-mode')
    localStorage.setItem('gunget-glasses-mode', 'false')
  }
}

// Master volume knob (0 to 11)
const volume = ref(8)
const showVolumeToast = ref(false)

const increaseVolume = () => {
  if (volume.value < 11) {
    volume.value++
    if (volume.value === 11) {
      showVolumeToast.value = true
      setTimeout(() => {
        showVolumeToast.value = false
      }, 3500)
    }
  } else {
    volume.value = 0
  }
}

const { data: gigsData } = await useFetch<{
  upcoming: Array<{ venue?: string; city?: string; date: string; status?: string | null }>
  past: unknown[]
  all: unknown[]
}>('/api/gigs')
const nextGig = computed(
  () => gigsData.value?.upcoming?.find((g) => (g.status || '').toLowerCase() !== 'cancelled') || null,
)
</script>

<template>
  <div class="contents">
    <!-- Top Announcement / Next Gig Ticker Bar (Seamless with Header background) -->
    <div class="bg-base-100/95 text-xs text-base-content/75 border-b border-primary/10 py-2 px-2.5 min-[360px]:px-4 sm:px-8 relative z-50">
      <div class="mx-auto max-w-7xl flex items-center justify-between gap-2 min-[360px]:gap-4">
        <!-- Left: Live Next Gig Ticker -->
        <div class="flex items-center gap-2 font-mono text-[11px] min-w-0 truncate">
          <span class="inline-block w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
          <NuxtLink v-if="nextGig" :to="localePath('/gigs')" class="hover:text-primary transition-colors flex items-center gap-1.5 min-w-0 truncate">
            <span class="text-secondary font-bold uppercase tracking-wider shrink-0">{{ t('ticker.next_gig') }}</span>
            <span class="text-primary font-bold truncate">{{ nextGig.venue }}, {{ nextGig.city }}</span>
            <span class="text-base-content/60 hidden md:inline font-sans shrink-0">
              ({{ formatCalendarDate(nextGig.date, locale, { day: 'numeric', month: 'short' }) }})
            </span>
            <span class="text-secondary font-bold shrink-0">→</span>
          </NuxtLink>
          <span v-else class="text-base-content/80 truncate">
            <span class="text-primary font-bold">Det 7:e Gunget</span> • {{ t('tagline') }}
          </span>
        </div>

        <div class="flex items-center gap-1.5 min-[360px]:gap-3 sm:gap-4 shrink-0">
          <!-- Light / Dark Mode Sun/Moon Toggle (DaisyUI Swap) -->
          <ClientOnly>
            <button
              type="button"
              class="tooltip tooltip-bottom swap swap-rotate flex items-center justify-center w-7 h-7 rounded-full transition-colors hover:text-primary hover:bg-base-200 focus-visible:ring-2 focus-visible:ring-primary focus:outline-none cursor-pointer text-sm"
              :class="colorMode.value === 'dark' ? 'swap-active' : ''"
              :data-tip="colorMode.value === 'dark' ? t('common.toggle_light_mode') : t('common.toggle_dark_mode')"
              :aria-label="colorMode.value === 'dark' ? t('common.toggle_light_mode') : t('common.toggle_dark_mode')"
              :aria-pressed="colorMode.value === 'dark'"
              @click="toggleColorMode"
            >
              <span class="swap-on" aria-hidden="true">🌙</span>
              <span class="swap-off" aria-hidden="true">☀️</span>
            </button>
            <template #fallback>
              <div class="w-7 h-7 flex items-center justify-center text-sm">🌙</div>
            </template>
          </ClientOnly>

          <!-- Mechanical Switch Click SFX Mute Toggle (Option A: matches Reading Glasses style) -->
          <ClientOnly>
            <button
              type="button"
              class="tooltip tooltip-bottom flex items-center gap-1.5 transition-colors hover:text-primary focus-visible:ring-2 focus-visible:ring-primary focus:outline-none cursor-pointer text-xs py-0.5 px-1.5 rounded hover:bg-base-200"
              :class="isSfxMuted ? 'opacity-70' : ''"
              :data-tip="sfxTooltip"
              :aria-label="sfxTooltip"
              :aria-pressed="isSfxMuted"
              @click="toggleSfxMute"
            >
              <span class="swap swap-rotate text-sm leading-none" :class="isSfxMuted ? 'swap-active' : ''" aria-hidden="true">
                <span class="swap-off">🔊</span>
                <span class="swap-on">🔇</span>
              </span>
              <span class="hidden sm:inline font-medium whitespace-nowrap">
                {{ locale === 'en' ? (isSfxMuted ? 'Clicks: OFF' : 'Clicks: ON') : (isSfxMuted ? 'Knappklick: AV' : 'Knappklick: PÅ') }}
              </span>
            </button>
            <template #fallback>
              <div class="flex items-center gap-1.5 text-xs py-0.5 px-1.5">
                <span class="text-sm leading-none">🔊</span>
                <span class="hidden sm:inline font-medium">{{ locale === 'en' ? 'Clicks: ON' : 'Knappklick: PÅ' }}</span>
              </div>
            </template>
          </ClientOnly>

          <!-- Reading Glasses Quick Switch -->
          <button
            type="button"
            class="tooltip tooltip-bottom flex items-center gap-1.5 transition-colors hover:text-primary focus-visible:ring-2 focus-visible:ring-primary focus:outline-none cursor-pointer text-xs py-0.5 px-1.5 rounded hover:bg-base-200"
            :data-tip="t('glasses_mode.tooltip')"
            :aria-label="t('glasses_mode.tooltip')"
            :aria-pressed="isGlassesMode"
            @click="toggleGlassesMode"
          >
            <span>👓</span>
            <span class="hidden sm:inline font-medium">
              {{ isGlassesMode ? t('glasses_mode.active') : t('glasses_mode.inactive') }}
            </span>
          </button>

          <!-- Admin Login Shortcut -->
          <NuxtLink
            to="/admin/login"
            class="tooltip tooltip-bottom flex items-center gap-1 text-[11px] font-mono text-base-content/60 hover:text-primary transition-colors py-0.5 px-2 rounded hover:bg-base-200"
            data-tip="Band Admin (Janis, Bosse, Marcus, Jonas)"
            aria-label="Band Admin (Janis, Bosse, Marcus, Jonas)"
          >
            <span>🔒</span>
            <span class="hidden sm:inline">Admin</span>
          </NuxtLink>

          <!-- Language Switcher (Compact Mechanical Join) -->
          <div class="join gunget-join font-mono text-[11px] p-0.5!" role="group" :aria-label="locale === 'en' ? 'Language' : 'Språk'">
            <button
              type="button"
              class="join-item gunget-join-btn tooltip tooltip-bottom px-2 py-0.5 text-[11px] leading-tight"
              :class="locale === 'sv' ? 'gunget-join-active' : ''"
              :aria-pressed="locale === 'sv'"
              data-tip="Byt till svenska"
              aria-label="Byt till svenska"
              @click="setLocale('sv')"
            >
              SV
            </button>
            <button
              type="button"
              class="join-item gunget-join-btn tooltip tooltip-left px-2 py-0.5 text-[11px] leading-tight"
              :class="locale === 'en' ? 'gunget-join-active' : ''"
              :aria-pressed="locale === 'en'"
              data-tip="Switch to English"
              aria-label="Switch to English"
              @click="setLocale('en')"
            >
              EN
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Main Navigation Header -->
    <header class="sticky top-0 z-40 bg-base-100/95 backdrop-blur-md border-b border-primary/15 shadow-xl">
      <div class="mx-auto flex max-w-7xl items-center justify-between gap-1.5 min-[360px]:gap-2 lg:gap-4 px-2.5 min-[360px]:px-4 sm:px-6 py-4 lg:px-6 xl:px-10">
        <!-- Wordmark -->
        <NuxtLink
          :to="localePath('/')"
          class="tooltip tooltip-bottom group flex items-center gap-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded cursor-guitar min-w-0 shrink sm:shrink-0"
          data-tip="There's no place like 127.0.0.1"
          aria-label="Det 7:e Gunget — Till startsidan"
        >
          <div class="flex flex-col min-w-0">
            <span class="font-heading text-lg min-[360px]:text-xl sm:text-3xl lg:text-2xl xl:text-3xl text-primary tracking-wide drop-shadow transition-transform group-hover:scale-102 whitespace-nowrap">
              Det 7:e Gunget
            </span>
            <span class="text-[9.5px] min-[360px]:text-[10px] uppercase font-bold tracking-[0.12em] min-[360px]:tracking-[0.2em] xl:tracking-[0.25em] text-secondary -mt-1 font-sans whitespace-nowrap">
              Blues & Rock 'n' Roll
            </span>
          </div>
        </NuxtLink>

        <!-- Desktop Navigation to Dedicated Pages -->
        <nav
          aria-label="Huvudmeny"
          class="hidden items-center gap-3 xl:gap-5 2xl:gap-7 text-xs xl:text-sm font-semibold tracking-wide lg:flex font-sans min-w-0"
        >
          <NuxtLink
            class="tooltip tooltip-bottom transition-colors hover:text-primary py-1 border-b-2 border-transparent hover:border-primary whitespace-nowrap"
            active-class="text-primary! border-primary!"
            :to="localePath('/news')"
            :data-tip="t('nav.hints.news')"
          >
            {{ t('nav.news') }}
          </NuxtLink>
          <NuxtLink
            class="tooltip tooltip-bottom transition-colors hover:text-primary py-1 border-b-2 border-transparent hover:border-primary whitespace-nowrap"
            active-class="text-primary! border-primary!"
            :to="localePath('/gigs')"
            :data-tip="t('nav.hints.gigs')"
          >
            {{ t('nav.gigs') }}
          </NuxtLink>
          <NuxtLink
            class="tooltip tooltip-bottom transition-colors hover:text-primary py-1 border-b-2 border-transparent hover:border-primary whitespace-nowrap"
            active-class="text-primary! border-primary!"
            :to="localePath('/music')"
            :data-tip="t('nav.hints.music')"
          >
            {{ t('nav.music') }}
          </NuxtLink>
          <NuxtLink
            class="tooltip tooltip-bottom transition-colors hover:text-primary py-1 border-b-2 border-transparent hover:border-primary whitespace-nowrap"
            active-class="text-primary! border-primary!"
            :to="localePath('/lyrics')"
            :data-tip="t('nav.hints.lyrics')"
          >
            {{ t('nav.lyrics') }}
          </NuxtLink>
          <NuxtLink
            class="tooltip tooltip-bottom transition-colors hover:text-primary py-1 border-b-2 border-transparent hover:border-primary whitespace-nowrap"
            active-class="text-primary! border-primary!"
            :to="localePath('/about')"
            :data-tip="t('nav.hints.band')"
          >
            {{ t('nav.band') }}
          </NuxtLink>
          <NuxtLink
            class="tooltip tooltip-bottom transition-colors hover:text-primary py-1 border-b-2 border-transparent hover:border-primary whitespace-nowrap"
            active-class="text-primary! border-primary!"
            :to="localePath('/gallery')"
            :data-tip="t('nav.hints.gallery')"
          >
            {{ t('nav.gallery') }}
          </NuxtLink>
          <NuxtLink
            class="tooltip tooltip-bottom transition-colors hover:text-primary py-1 border-b-2 border-transparent hover:border-primary whitespace-nowrap"
            active-class="text-primary! border-primary!"
            :to="localePath('/videos')"
            :data-tip="t('nav.hints.videos')"
          >
            {{ t('nav.videos') }}
          </NuxtLink>
          <NuxtLink
            class="tooltip tooltip-bottom group transition-colors hover:text-primary py-1 border-b-2 border-transparent hover:border-primary cursor-fan inline-flex items-center whitespace-nowrap"
            active-class="text-primary! border-primary!"
            :to="localePath('/fancentral')"
            :data-tip="t('nav.hints.fan_central')"
          >
            {{ t('nav.fan_central') }}
            <svg class="h-4 w-0 group-hover:w-4 group-hover:ml-1.5 overflow-hidden opacity-0 group-hover:opacity-100 transition-all duration-300 fan-spin" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 13a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"/><path d="M14.167 10.5c.722 -1.538 1.156 -3.043 1.303 -4.514c.22 -1.63 -.762 -2.986 -3.47 -2.986s-3.69 1.357 -3.47 2.986c.147 1.471 .581 2.976 1.303 4.514"/><path d="M13.169 16.751c.97 1.395 2.057 2.523 3.257 3.386c1.3 1 2.967 .833 4.321 -1.512c1.354 -2.345 .67 -3.874 -.85 -4.498c-1.348 -.608 -2.868 -.985 -4.562 -1.128"/><path d="M8.664 13c-1.693 .143 -3.213 .52 -4.56 1.128c-1.522 .623 -2.206 2.153 -.852 4.498s3.02 2.517 4.321 1.512c1.2 -.863 2.287 -1.991 3.258 -3.386"/></svg>
          </NuxtLink>
          <a
            href="https://det-7e-gunget.myspreadshop.se"
            target="_blank"
            rel="noopener noreferrer"
            class="tooltip tooltip-bottom group transition-colors hover:text-primary py-1 border-b-2 border-transparent hover:border-primary inline-flex items-center gap-1 whitespace-nowrap"
            :data-tip="t('nav.hints.merch')"
          >
            <span>{{ t('nav.merch') }}</span>
            <SectionArrow external />
          </a>
        </nav>

        <!-- Interactive Volume Knob, Booking CTA, and Hamburger Button -->
        <div class="flex items-center gap-1.5 min-[360px]:gap-2 sm:gap-2.5 xl:gap-3.5 shrink-0">
          <!-- Master Volume Knob (exact same h-8 height & px/text-xs weight as Boka oss) -->
          <div class="inline-flex items-center gap-1 min-[360px]:gap-1.5 sm:gap-2 bg-base-200 dark:bg-neutral h-8 px-2 min-[360px]:px-2.5 sm:px-3.5 rounded-full border border-primary/50 shadow-sm box-border">
            <div class="flex items-baseline gap-1">
              <span class="text-[10px] font-mono uppercase tracking-wider text-secondary font-bold leading-none">{{ t('volume_knob.short_label') }}</span>
              <span class="text-xs font-mono font-bold text-primary leading-none">{{ volume }}</span>
            </div>
            <span class="tooltip tooltip-left inline-flex items-center" :data-tip="t('common.volume_knob_hint')">
              <button
                type="button"
                class="relative w-5 h-5 rounded-full bg-linear-to-br from-base-300 via-base-200 to-base-300 dark:from-[#332b24] dark:via-[#1a1512] dark:to-[#0d0a08] border border-primary/80 shadow flex items-center justify-center transition-transform hover:scale-110 active:scale-95 focus:outline-none cursor-pointer"
                :aria-label="t('common.volume_knob_hint')"
                @click="increaseVolume"
              >
                <!-- Notch indicator that rotates based on volume -->
                <div
                  class="absolute w-0.5 h-2.5 bg-primary rounded-full top-0.5 transition-transform duration-200"
                  :style="{ transform: `rotate(${(volume / 11) * 270 - 135}deg)`, transformOrigin: 'bottom center' }"
                />
                <span class="text-[8px] font-extrabold text-primary/80 z-10">{{ volume === 11 ? '⚡' : '' }}</span>
              </button>
            </span>
          </div>

          <!-- Book Us button (Desktop) -->
          <NuxtLink
            class="tooltip tooltip-left btn btn-primary btn-sm h-8 min-h-0 py-0 rounded-full px-3 xl:px-4 text-xs font-bold shadow-sm hover:scale-105 transition-transform hidden sm:inline-flex items-center leading-none whitespace-nowrap"
            :to="localePath('/contact')"
            :data-tip="t('nav.hints.book')"
          >
            {{ t('nav.book') }}
          </NuxtLink>

          <!-- Mobile Hamburger Toggle Button (DaisyUI Swap) -->
          <button
            ref="mobileMenuToggleRef"
            type="button"
            class="swap swap-rotate p-2 rounded-lg bg-base-200 text-primary border border-primary/30 hover:bg-base-300 dark:bg-neutral dark:hover:bg-neutral/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary lg:hidden flex items-center justify-center cursor-pointer shrink-0 w-9 h-9"
            :class="isMobileMenuOpen ? 'swap-active' : ''"
            :aria-label="t('common.menu')"
            :aria-expanded="isMobileMenuOpen"
            aria-controls="mobile-nav-drawer"
            @click="isMobileMenuOpen = !isMobileMenuOpen"
          >
            <span class="swap-off text-lg leading-none" aria-hidden="true">☰</span>
            <span class="swap-on text-lg leading-none font-bold" aria-hidden="true">✕</span>
          </button>
        </div>
      </div>

      <!-- Mobile Hamburger Dropdown Drawer -->
      <Transition
        enter-active-class="transition duration-200 ease-out"
        enter-from-class="opacity-0 -translate-y-4"
        enter-to-class="opacity-100 translate-y-0"
        leave-active-class="transition duration-150 ease-in"
        leave-from-class="opacity-100 translate-y-0"
        leave-to-class="opacity-0 -translate-y-4"
      >
        <div
          v-if="isMobileMenuOpen"
          id="mobile-nav-drawer"
          class="lg:hidden bg-base-100/98 border-b border-primary/25 px-4 py-3.5 shadow-2xl backdrop-blur-lg max-h-[calc(100dvh-9.5rem-env(safe-area-inset-bottom))] overflow-y-auto overscroll-contain"
        >
          <nav
            :aria-label="locale === 'en' ? 'Mobile navigation' : 'Mobilnavigering'"
            class="flex flex-col gap-2"
          >
            <!-- 1. Prominent Gold Booking CTA -->
            <NuxtLink
              :to="localePath('/contact')"
              class="w-full flex items-center justify-center gap-2 rounded-full bg-primary text-primary-content font-bold text-sm py-2.5 px-4 shadow-md hover:brightness-105 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-base-100"
              :title="t('nav.hints.book')"
              @click="closeMobileMenu()"
            >
              <span aria-hidden="true">✉️</span>
              <span>{{ t('nav.book') }}</span>
              <span class="text-xs" aria-hidden="true">›</span>
            </NuxtLink>

            <!-- 2. Full-width EPK link -->
            <NuxtLink
              :to="localePath('/epk')"
              class="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-base-200/80 border border-primary/35 text-primary font-bold text-sm hover:bg-base-200 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              @click="closeMobileMenu()"
            >
              <span class="flex items-center gap-2 min-w-0">
                <span aria-hidden="true">🎤</span>
                <span class="truncate">{{ locale === 'en' ? 'Press Kit & Rider (EPK)' : 'Presskit & Rider (EPK)' }}</span>
              </span>
              <span class="text-xs text-base-content/50 shrink-0" aria-hidden="true">›</span>
            </NuxtLink>

            <!-- 3. Eight main links in 2 columns (visual order = DOM/focus order) -->
            <div class="grid grid-cols-2 gap-2">
              <NuxtLink
                :to="localePath('/news')"
                class="flex items-center justify-between gap-1.5 px-3 py-2 rounded-xl bg-base-200/75 border border-primary/20 text-base-content hover:text-primary hover:border-primary/45 text-sm font-semibold min-w-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                :title="t('nav.hints.news')"
                @click="closeMobileMenu()"
              >
                <span class="flex items-center gap-1.5 min-w-0">
                  <span aria-hidden="true">📰</span>
                  <span class="truncate">{{ t('nav.news') }}</span>
                </span>
                <span class="text-xs text-base-content/40 shrink-0" aria-hidden="true">›</span>
              </NuxtLink>

              <NuxtLink
                :to="localePath('/gigs')"
                class="flex items-center justify-between gap-1.5 px-3 py-2 rounded-xl bg-base-200/75 border border-primary/20 text-base-content hover:text-primary hover:border-primary/45 text-sm font-semibold min-w-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                :title="t('nav.hints.gigs')"
                @click="closeMobileMenu()"
              >
                <span class="flex items-center gap-1.5 min-w-0">
                  <span aria-hidden="true">📅</span>
                  <span class="truncate">{{ t('nav.gigs') }}</span>
                </span>
                <span class="text-xs text-base-content/40 shrink-0" aria-hidden="true">›</span>
              </NuxtLink>

              <NuxtLink
                :to="localePath('/music')"
                class="flex items-center justify-between gap-1.5 px-3 py-2 rounded-xl bg-base-200/75 border border-primary/20 text-base-content hover:text-primary hover:border-primary/45 text-sm font-semibold min-w-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                :title="t('nav.hints.music')"
                @click="closeMobileMenu()"
              >
                <span class="flex items-center gap-1.5 min-w-0">
                  <span aria-hidden="true">🎵</span>
                  <span class="truncate">{{ t('nav.music') }}</span>
                </span>
                <span class="text-xs text-base-content/40 shrink-0" aria-hidden="true">›</span>
              </NuxtLink>

              <NuxtLink
                :to="localePath('/lyrics')"
                class="flex items-center justify-between gap-1.5 px-3 py-2 rounded-xl bg-base-200/75 border border-primary/20 text-base-content hover:text-primary hover:border-primary/45 text-sm font-semibold min-w-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                :title="t('nav.hints.lyrics')"
                @click="closeMobileMenu()"
              >
                <span class="flex items-center gap-1.5 min-w-0">
                  <span aria-hidden="true">📜</span>
                  <span class="truncate">{{ t('nav.lyrics') }}</span>
                </span>
                <span class="text-xs text-base-content/40 shrink-0" aria-hidden="true">›</span>
              </NuxtLink>

              <NuxtLink
                :to="localePath('/about')"
                class="flex items-center justify-between gap-1.5 px-3 py-2 rounded-xl bg-base-200/75 border border-primary/20 text-base-content hover:text-primary hover:border-primary/45 text-sm font-semibold min-w-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                :title="t('nav.hints.band')"
                @click="closeMobileMenu()"
              >
                <span class="flex items-center gap-1.5 min-w-0">
                  <span aria-hidden="true">🎸</span>
                  <span class="truncate">{{ t('nav.band') }}</span>
                </span>
                <span class="text-xs text-base-content/40 shrink-0" aria-hidden="true">›</span>
              </NuxtLink>

              <NuxtLink
                :to="localePath('/gallery')"
                class="flex items-center justify-between gap-1.5 px-3 py-2 rounded-xl bg-base-200/75 border border-primary/20 text-base-content hover:text-primary hover:border-primary/45 text-sm font-semibold min-w-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                :title="t('nav.hints.gallery')"
                @click="closeMobileMenu()"
              >
                <span class="flex items-center gap-1.5 min-w-0">
                  <span aria-hidden="true">📷</span>
                  <span class="truncate">{{ t('nav.gallery') }}</span>
                </span>
                <span class="text-xs text-base-content/40 shrink-0" aria-hidden="true">›</span>
              </NuxtLink>

              <NuxtLink
                :to="localePath('/videos')"
                class="flex items-center justify-between gap-1.5 px-3 py-2 rounded-xl bg-base-200/75 border border-primary/20 text-base-content hover:text-primary hover:border-primary/45 text-sm font-semibold min-w-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                :title="t('nav.hints.videos')"
                @click="closeMobileMenu()"
              >
                <span class="flex items-center gap-1.5 min-w-0">
                  <span aria-hidden="true">🎬</span>
                  <span class="truncate">{{ t('nav.videos') }}</span>
                </span>
                <span class="text-xs text-base-content/40 shrink-0" aria-hidden="true">›</span>
              </NuxtLink>

              <NuxtLink
                :to="localePath('/fancentral')"
                class="flex items-center justify-between gap-1.5 px-3 py-2 rounded-xl bg-base-200/75 border border-primary/20 text-base-content hover:text-primary hover:border-primary/45 text-sm font-semibold min-w-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                :title="t('nav.hints.fan_central')"
                @click="closeMobileMenu()"
              >
                <span class="flex items-center gap-1.5 min-w-0">
                  <span aria-hidden="true">💨</span>
                  <span class="truncate">{{ t('nav.fan_central') }}</span>
                </span>
                <span class="text-xs text-base-content/40 shrink-0" aria-hidden="true">›</span>
              </NuxtLink>
            </div>

            <!-- 4. Full-width Merch link -->
            <a
              href="https://det-7e-gunget.myspreadshop.se"
              target="_blank"
              rel="noopener noreferrer"
              class="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-base-200/75 border border-primary/20 text-base-content hover:text-primary hover:border-primary/45 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              :title="t('nav.hints.merch')"
              @click="closeMobileMenu()"
            >
              <span class="flex items-center gap-2 min-w-0">
                <span aria-hidden="true">👕</span>
                <span class="truncate">{{ t('nav.merch') }}</span>
              </span>
              <span class="text-xs text-base-content/50 shrink-0" aria-hidden="true">↗</span>
            </a>

            <!-- 5. Full-width Admin Login -->
            <NuxtLink
              to="/admin/login"
              class="w-full flex items-center justify-between gap-2 px-3.5 py-2 rounded-xl text-base-content/75 hover:text-primary hover:bg-base-200/60 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              @click="closeMobileMenu()"
            >
              <span class="flex items-center gap-2 min-w-0">
                <span aria-hidden="true">🔒</span>
                <span class="truncate">{{ t('common.admin_login') }}</span>
              </span>
              <span class="text-xs text-base-content/40 shrink-0" aria-hidden="true">›</span>
            </NuxtLink>
          </nav>
        </div>
      </Transition>

      <!-- Volume 11 Toast / Banner Notification -->
      <Transition
        enter-active-class="transition duration-300 ease-out"
        enter-from-class="opacity-0 -translate-y-2"
        enter-to-class="opacity-100 translate-y-0"
        leave-active-class="transition duration-200 ease-in"
        leave-from-class="opacity-100 translate-y-0"
        leave-to-class="opacity-0 -translate-y-2"
      >
        <div v-if="showVolumeToast" class="bg-secondary text-secondary-content px-4 py-2 text-center text-xs sm:text-sm font-bold shadow-lg flex items-center justify-center gap-2">
          <span>🎸💥</span>
          <span>{{ t('volume_knob.max_msg') }}</span>
          <span>💥🎸</span>
        </div>
      </Transition>
    </header>
  </div>
</template>
