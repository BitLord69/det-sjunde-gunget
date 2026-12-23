<script setup lang="ts">
const props = defineProps<{
  dirty?: boolean
}>()

const emit = defineEmits<{
  (e: 'discard'): void
}>()

const route = useRoute()
const isMobileDropdownOpen = ref(false)
const isMoreDropdownOpen = ref(false)
const showLeaveModal = ref(false)
const pendingTargetPath = ref<string | null>(null)
const navContainerRef = ref<HTMLElement | null>(null)
const measureRowRef = ref<HTMLElement | null>(null)
const moreMeasureRef = ref<HTMLElement | null>(null)
const moreContainerRef = ref<HTMLElement | null>(null)
const visibleCount = ref<number | null>(null)

const pendingNavItem = computed(() => {
  if (!pendingTargetPath.value) return null
  return navItems.value.find((i) => i.path === pendingTargetPath.value) || null
})

// Fetch fresh unread messages, pending fan photos, and scheduled job attention counts for badges
const { data: messagesData } = await useFetch<Array<{ status?: string | null }>>('/api/admin/messages', { default: () => [], lazy: true })
const { data: fanCentralData } = await useFetch<{ counts?: { pending: number } }>('/api/admin/fan-central/submissions', { default: () => ({ counts: { pending: 0 } }), lazy: true })
const { data: jobsSummaryData } = await useFetch<{ summary?: { attentionJobs: number } }>('/api/admin/jobs', {
  key: 'admin-jobs-nav-summary',
  default: () => ({ summary: { attentionJobs: 0 } }),
  lazy: true,
})

const unreadMessagesCount = computed(() => {
  if (!messagesData.value || !Array.isArray(messagesData.value)) return 0
  return messagesData.value.filter((m) => m.status === 'unread').length
})

const pendingFanCount = computed(() => {
  return fanCentralData.value?.counts?.pending || 0
})

const attentionJobsCount = computed(() => {
  return jobsSummaryData.value?.summary?.attentionJobs || 0
})

const totalBadgeCount = computed(() => {
  return (unreadMessagesCount.value || 0) + (pendingFanCount.value || 0) + (attentionJobsCount.value || 0)
})

const navItems = computed(() => [
  { path: '/admin/songs', label: 'Låtar', icon: '🎵' },
  { path: '/admin/ideas', label: 'Idébank', icon: '🎙️' },
  { path: '/admin/gigs', label: 'Gig', icon: '🗓️' },
  { path: '/admin/news', label: 'Nyheter', icon: '📰' },
  { path: '/admin/band', label: 'Bandet', icon: '👥' },
  { path: '/admin/setlist', label: 'Setlist', icon: '📋' },
  { path: '/admin/gallery', label: 'Galleri', icon: '📷' },
  { path: '/admin/media', label: 'Mediebibliotek', icon: '🗂️' },
  { path: '/admin/videos', label: 'Videor', icon: '🎬' },
  {
    path: '/admin/fancentral',
    label: 'Fan Central',
    icon: '📌',
    badge: pendingFanCount.value > 0 ? `${pendingFanCount.value}` : null,
  },
  { path: '/admin/hashtags', label: 'Taggar', icon: '🏷️' },
  {
    path: '/admin/messages',
    label: 'Bokningar',
    icon: '📬',
    badge: unreadMessagesCount.value > 0 ? `${unreadMessagesCount.value}` : null,
  },
  { path: '/admin/analytics', label: 'Statistik', icon: '📊' },
  { path: '/admin/admins', label: 'Admins', icon: '👤' },
  { path: '/admin/subscribers', label: 'Nyhetsbrev', icon: '💌' },
  { path: '/admin/merch', label: 'Merch', icon: '👕' },
  {
    path: '/admin/jobs',
    label: 'Schemalagda jobb',
    icon: '⏱️',
    badge: attentionJobsCount.value > 0 ? `${attentionJobsCount.value}` : null,
  },
  { path: '/admin/settings', label: 'Inställningar', icon: '⚙️' },
  { path: '/admin/help', label: 'Hjälp', icon: '❓' },
])

const visibleNavItems = computed(() => {
  if (visibleCount.value === null || visibleCount.value >= navItems.value.length) {
    return navItems.value
  }
  return navItems.value.slice(0, visibleCount.value)
})

const overflowNavItems = computed(() => {
  if (visibleCount.value === null || visibleCount.value >= navItems.value.length) {
    return []
  }
  return navItems.value.slice(visibleCount.value)
})

const hasActiveOverflow = computed(() => {
  return overflowNavItems.value.some((item) => isCurrent(item.path))
})

const overflowBadgeCount = computed(() => {
  return overflowNavItems.value.reduce((sum, item) => sum + (item.badge ? Number(item.badge) || 0 : 0), 0)
})

const calculateVisibleCount = () => {
  const container = navContainerRef.value
  const measureRow = measureRowRef.value
  if (!container || !measureRow) return

  const availableWidth = container.clientWidth
  if (availableWidth <= 0) return

  const itemEls = Array.from(measureRow.querySelectorAll<HTMLElement>('[data-measure-item]'))
  if (itemEls.length === 0) return

  const style = window.getComputedStyle(measureRow)
  const gap = Number.parseFloat(style.columnGap || style.gap || '0') || 0
  const itemWidths = itemEls.map((el) => el.getBoundingClientRect().width)

  const totalWidth = itemWidths.reduce((sum, w, idx) => sum + w + (idx > 0 ? gap : 0), 0)
  if (totalWidth <= availableWidth + 1) {
    visibleCount.value = navItems.value.length
    isMoreDropdownOpen.value = false
    return
  }

  const moreWidth = (moreMeasureRef.value?.getBoundingClientRect().width || 72) + gap
  let usedWidth = 0
  let count = 0

  for (const w of itemWidths) {
    const nextWidth = usedWidth + (count > 0 ? gap : 0) + w
    if (nextWidth + moreWidth <= availableWidth) {
      usedWidth = nextWidth
      count++
    } else {
      break
    }
  }

  visibleCount.value = Math.max(1, count)
}

const isCurrent = (path: string) => {
  return route.path === path || route.path.startsWith(path + '/')
}

const activeNavItem = computed(() => {
  return navItems.value.find((item) => isCurrent(item.path)) || navItems.value[0]
})

const handleNav = async (targetPath: string) => {
  isMobileDropdownOpen.value = false
  isMoreDropdownOpen.value = false

  // Om formuläret är öppet eller har osparade ändringar: visa alltid in-app bekräftelsedialog
  if (props.dirty) {
    pendingTargetPath.value = targetPath
    showLeaveModal.value = true
    return
  }

  // Om inte dirty och användaren klickar på samma sektion: avbryt tidigt
  if (route.path === targetPath) return

  await navigateTo(targetPath)
}

const confirmLeave = async () => {
  const target = pendingTargetPath.value
  showLeaveModal.value = false
  pendingTargetPath.value = null

  // Trigga discard så att sidans öppna formulär stängs och återställs
  emit('discard')

  // Om målet är en annan sida: navigera dit
  if (target && target !== route.path) {
    await navigateTo(target)
  }
}

const cancelLeave = () => {
  showLeaveModal.value = false
  pendingTargetPath.value = null
}

const handleKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Escape') {
    if (showLeaveModal.value) cancelLeave()
    if (isMoreDropdownOpen.value) isMoreDropdownOpen.value = false
  }
}

const handleDocumentClick = (e: MouseEvent) => {
  if (isMoreDropdownOpen.value && moreContainerRef.value && !moreContainerRef.value.contains(e.target as Node)) {
    isMoreDropdownOpen.value = false
  }
}

let resizeObserver: ResizeObserver | null = null

watch(navItems, () => {
  nextTick(() => calculateVisibleCount())
}, { deep: true })

onMounted(async () => {
  window.addEventListener('keydown', handleKeydown)
  document.addEventListener('click', handleDocumentClick)

  await nextTick()
  calculateVisibleCount()
  if (typeof document !== 'undefined' && 'fonts' in document) {
    void document.fonts.ready.then(() => calculateVisibleCount())
  }

  if (typeof ResizeObserver !== 'undefined' && navContainerRef.value) {
    resizeObserver = new ResizeObserver(() => calculateVisibleCount())
    resizeObserver.observe(navContainerRef.value)
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown)
  document.removeEventListener('click', handleDocumentClick)
  resizeObserver?.disconnect()
})
</script>

<template>
  <nav class="relative z-40 border-b border-primary/20 bg-base-100/90 mb-4">
    <!-- Hidden measurement row (never causes horizontal scroll) -->
    <div
      ref="measureRowRef"
      aria-hidden="true"
      class="hidden md:flex items-center gap-0.5 lg:gap-1 py-1.5 text-xs font-semibold tracking-wide font-sans invisible pointer-events-none absolute top-0 left-0 w-full overflow-hidden -z-10"
    >
      <span
        v-for="item in navItems"
        :key="`measure-${item.path}`"
        data-measure-item
        class="inline-flex items-center gap-1 py-1.5 px-1 xl:px-1.5 border-b-2 border-transparent whitespace-nowrap font-medium shrink-0"
      >
        <span>{{ item.label }}</span>
        <span
          v-if="item.badge"
          class="badge badge-xs px-1.5 py-0.5"
        >
          {{ item.badge }}
        </span>
      </span>
      <span
        ref="moreMeasureRef"
        class="inline-flex items-center gap-1 py-1.5 px-2 border-b-2 border-transparent whitespace-nowrap font-medium shrink-0"
      >
        <span>Mer</span>
        <span v-if="overflowBadgeCount > 0" class="badge badge-xs px-1.5 py-0.5">{{ overflowBadgeCount }}</span>
        <span>▾</span>
      </span>
    </div>

    <!-- 1. DESKTOP & TABLET (>= md): Priority+ Single-Line Text Links (No Scrollbar) -->
    <div
      ref="navContainerRef"
      class="hidden md:flex items-center justify-between gap-0.5 lg:gap-1 py-1.5 text-xs font-semibold tracking-wide font-sans relative"
    >
      <button
        v-for="item in visibleNavItems"
        :key="item.path"
        type="button"
        class="group inline-flex items-center gap-1 py-1.5 px-1 xl:px-1.5 transition-all border-b-2 cursor-pointer whitespace-nowrap font-medium relative focus:outline-none shrink-0"
        :class="[
          isCurrent(item.path)
            ? 'text-primary border-primary font-bold shadow-[0_2px_0_0_rgba(226,189,114,0.8)]'
            : 'text-base-content/70 hover:text-primary border-transparent hover:border-primary/40'
        ]"
        @click="handleNav(item.path)"
      >
        <span>{{ item.label }}</span>

        <!-- Compact Number Badge for Unread Booking Requests -->
        <span
          v-if="item.badge"
          class="badge badge-xs bg-amber-400 text-neutral font-mono font-black animate-pulse px-1.5 py-0.5 rounded-full shadow-sm"
          title="Nya händelser"
        >
          {{ item.badge }}
        </span>

        <!-- Pulsing dirty indicator -->
        <span
          v-if="dirty && isCurrent(item.path)"
          class="w-1.5 h-1.5 rounded-full bg-amber-400 animate-ping absolute top-1 -right-0.5"
          title="Osparade ändringar"
        />
      </button>

      <!-- "Mer ▾" Overflow Dropdown (only rendered when items overflow) -->
      <div
        v-if="overflowNavItems.length > 0"
        ref="moreContainerRef"
        class="relative shrink-0"
      >
        <button
          type="button"
          data-testid="admin-nav-more-btn"
          class="inline-flex items-center gap-1 py-1.5 px-2.5 transition-all border-b-2 cursor-pointer whitespace-nowrap font-medium focus:outline-none"
          :class="[
            hasActiveOverflow || isMoreDropdownOpen
              ? 'text-primary border-primary font-bold shadow-[0_2px_0_0_rgba(226,189,114,0.8)]'
              : 'text-base-content/70 hover:text-primary border-transparent hover:border-primary/40'
          ]"
          :aria-expanded="isMoreDropdownOpen"
          aria-haspopup="menu"
          @click.stop="isMoreDropdownOpen = !isMoreDropdownOpen"
        >
          <span>Mer</span>
          <span
            v-if="overflowBadgeCount > 0"
            class="badge badge-xs bg-amber-400 text-neutral font-mono font-black animate-pulse px-1.5 py-0.5 rounded-full shadow-sm"
            title="Nya händelser i Mer-menyn"
          >
            {{ overflowBadgeCount }}
          </span>
          <span class="text-[10px] transition-transform duration-150" :class="isMoreDropdownOpen ? 'rotate-180' : ''">▾</span>
        </button>

        <div
          v-if="isMoreDropdownOpen"
          role="menu"
          class="absolute right-0 top-full mt-1.5 w-56 rounded-2xl bg-base-200 border border-primary/30 shadow-2xl p-1.5 z-50 space-y-0.5"
        >
          <button
            v-for="item in overflowNavItems"
            :key="`more-${item.path}`"
            type="button"
            role="menuitem"
            class="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-left text-xs xl:text-sm font-medium transition-colors cursor-pointer"
            :class="[
              isCurrent(item.path)
                ? 'bg-primary text-primary-content font-bold'
                : 'text-base-content/80 hover:bg-primary/15 hover:text-primary'
            ]"
            @click="handleNav(item.path)"
          >
            <span class="flex items-center gap-2 min-w-0">
              <span class="shrink-0">{{ item.icon }}</span>
              <span class="truncate">{{ item.label }}</span>
            </span>
            <span
              v-if="item.badge"
              class="badge badge-xs bg-amber-400 text-neutral font-mono font-black px-1.5 py-0.5 rounded-full shrink-0"
            >
              {{ item.badge }}
            </span>
          </button>
        </div>
      </div>
    </div>

    <!-- 2. MOBILE PHONE (< md): Clean Active Bar with Hamburger Menu Sheet -->
    <div class="md:hidden py-1">
      <!-- Active Section Bar with Tap-to-Open -->
      <div
        class="flex items-center justify-between px-3.5 py-2.5 rounded-2xl bg-base-200/90 border border-primary/30 shadow-xs cursor-pointer hover:border-primary/60 transition-all select-none"
        @click="isMobileDropdownOpen = !isMobileDropdownOpen"
      >
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="text-base shrink-0">{{ activeNavItem?.icon }}</span>
          <div class="flex flex-col min-w-0">
            <span class="text-[9px] uppercase font-mono text-secondary font-bold tracking-wider leading-none">Aktiv sektion</span>
            <span class="font-heading text-sm font-bold text-primary truncate mt-0.5">{{ activeNavItem?.label }}</span>
          </div>
          <span
            v-if="activeNavItem?.badge"
            class="badge badge-xs bg-amber-400 text-neutral font-mono font-black px-1.5 py-0.5 rounded-full ml-1"
          >
            {{ activeNavItem.badge }}
          </span>
          <span
            v-if="dirty"
            class="badge badge-warning badge-xs font-bold animate-pulse ml-1"
            title="Osparade ändringar"
          >
            ⚠️ Osparad
          </span>
        </div>

        <!-- Hamburger Icon Button with Badge -->
        <button
          type="button"
          class="w-8 h-8 rounded-full flex items-center justify-center border border-primary/30 bg-base-100 text-primary font-bold text-sm cursor-pointer shadow-xs active:scale-95 transition-all relative shrink-0 ml-2"
          :class="isMobileDropdownOpen ? 'bg-primary text-primary-content border-primary ring-2 ring-primary/40' : ''"
          aria-label="Öppna adminsektioner"
          title="Öppna adminsektioner"
          @click.stop="isMobileDropdownOpen = !isMobileDropdownOpen"
        >
          <span>☰</span>
          <span
            v-if="totalBadgeCount > 0"
            class="badge badge-xs bg-amber-400 text-neutral font-mono font-black px-1 rounded-full text-[9px] absolute -top-1 -right-1 shadow-xs"
          >
            {{ totalBadgeCount }}
          </span>
        </button>
      </div>

      <!-- Teleport modal and overlay to body to escape all parent stacking contexts -->
      <Teleport to="body">
        <!-- Backdrop Overlay for Mobile Sheet -->
        <div
          v-if="isMobileDropdownOpen"
          class="fixed inset-0 z-999 bg-black/60 backdrop-blur-xs md:hidden"
          @click="isMobileDropdownOpen = false"
        />

        <!-- Floating All-Tabs Modal Sheet for Mobile -->
        <div
          v-if="isMobileDropdownOpen"
          class="fixed inset-x-3 top-16 z-1000 max-h-[80vh] overflow-y-auto stage-card p-4 rounded-2xl border border-primary/40 shadow-2xl space-y-3 bg-base-100 md:hidden animate-in fade-in slide-in-from-top-2 duration-150"
        >
          <div class="flex items-center justify-between border-b border-primary/20 pb-2">
            <div class="flex items-center gap-2">
              <span class="text-lg">🛠️</span>
              <span class="font-heading text-base text-primary font-bold">Välj adminsektion</span>
              <span class="text-xs text-base-content/60 font-mono">({{ navItems.length }})</span>
            </div>
            <button
              type="button"
              class="btn btn-ghost btn-xs btn-circle text-base-content/70 hover:text-primary"
              @click="isMobileDropdownOpen = false"
            >
              ✕
            </button>
          </div>

          <div class="grid grid-cols-2 gap-2 text-xs font-semibold">
            <button
              v-for="item in navItems"
              :key="item.path"
              type="button"
              class="flex items-center justify-between p-2.5 rounded-xl text-left cursor-pointer transition-all border"
              :class="isCurrent(item.path)
                ? 'bg-primary text-primary-content border-primary font-bold shadow-sm'
                : 'bg-base-200/80 hover:bg-base-200 border-primary/15 text-base-content'"
              @click="handleNav(item.path)"
            >
              <div class="flex items-center gap-1.5 min-w-0">
                <span class="text-sm shrink-0">{{ item.icon }}</span>
                <span class="truncate">{{ item.label }}</span>
              </div>
              <span v-if="item.badge" class="badge badge-xs bg-amber-400 text-neutral font-black ml-1 shrink-0">
                {{ item.badge }}
              </span>
              <span v-else-if="isCurrent(item.path)" class="text-xs font-bold text-primary-content ml-1 shrink-0">✓</span>
            </button>
          </div>
        </div>
      </Teleport>
    </div>

    <!-- In-App Modal för bekräftelse vid osparade ändringar i formulär -->
    <Teleport to="body">
      <div
        v-if="showLeaveModal"
        class="fixed inset-0 z-10000 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs animate-in fade-in duration-150"
        role="dialog"
        aria-modal="true"
        aria-labelledby="leave-modal-title"
        @click.self="cancelLeave"
      >
        <div
          class="stage-card bg-base-100 border-2 border-primary/50 rounded-3xl p-6 sm:p-8 max-w-md w-full shadow-2xl space-y-5 animate-in zoom-in-95 duration-150 text-center relative"
        >
          <!-- Varningsikon -->
          <div class="w-16 h-16 rounded-2xl bg-amber-500/20 border border-amber-500/40 text-amber-400 flex items-center justify-center text-3xl mx-auto shadow-inner">
            ⚠️
          </div>

          <!-- Titel & förklaring -->
          <div class="space-y-2">
            <h3 id="leave-modal-title" class="font-heading text-xl sm:text-2xl font-bold text-primary">
              Osparade ändringar
            </h3>
            <p class="text-xs sm:text-sm text-base-content/80 leading-relaxed">
              Du har ett öppet formulär eller osparade ändringar på den här sidan.
            </p>

            <!-- Målinformation -->
            <div
              v-if="pendingNavItem && pendingNavItem.path !== route.path"
              class="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl bg-base-200/90 border border-primary/25 text-xs text-base-content/90 font-medium mt-1"
            >
              <span>Navigerar till:</span>
              <span class="font-bold text-primary">{{ pendingNavItem.icon }} {{ pendingNavItem.label }}</span>
            </div>
            <div
              v-else
              class="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl bg-base-200/90 border border-primary/25 text-xs text-base-content/90 font-medium mt-1"
            >
              <span>Stänger formuläret och återgår till listan.</span>
            </div>
          </div>

          <!-- Tydliga knappar: Lämna (röd/danger) vs Stanna (ghost) -->
          <div class="flex flex-col sm:flex-row items-stretch gap-2.5 pt-2">
            <button
              type="button"
              class="btn btn-error btn-sm sm:btn-md rounded-full font-bold flex-1 cursor-pointer shadow-md hover:scale-102 active:scale-95 transition-all text-white"
              @click="confirmLeave"
            >
              Ja, lämna formuläret
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-sm sm:btn-md rounded-full font-bold flex-1 border border-base-content/25 cursor-pointer hover:bg-base-200"
              @click="cancelLeave"
            >
              Stanna kvar & spara
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </nav>
</template>
