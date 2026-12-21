<script setup lang="ts">
export interface TimelineNavGroup {
  key: string
  year: number
  monthLabel: string
  shortLabel: string
  monthOnlyLabel: string
}

const props = withDefaults(defineProps<{
  groups: TimelineNavGroup[]
  activeKey: string
  ariaLabel?: string
}>(), {
  ariaLabel: 'Timeline navigation',
})

const emit = defineEmits<{
  (e: 'jump', groupKey: string): void
}>()

const { locale } = useI18n()
const hoveredKey = ref<string | null>(null)
const isScrubbing = ref(false)
const railRef = ref<HTMLElement | null>(null)

const years = computed(() => {
  const seen = new Set<number>()
  const list: number[] = []
  for (const g of props.groups) {
    if (g.year > 0 && !seen.has(g.year)) {
      seen.add(g.year)
      list.push(g.year)
    }
  }
  return list
})

const selectedMobileYear = computed(() => {
  const activeGroup = props.groups.find((g) => g.key === props.activeKey)
  return activeGroup?.year || years.value[0] || 0
})

const monthsForSelectedYear = computed(() => {
  if (!selectedMobileYear.value) return props.groups
  return props.groups.filter((g) => g.year === selectedMobileYear.value)
})

const selectMobileYear = (year: number) => {
  const firstInYear = props.groups.find((g) => g.year === year)
  if (firstInYear) {
    emit('jump', firstInYear.key)
  }
}

const isFirstOfYear = (idx: number) => {
  if (idx === 0) return true
  const prev = props.groups[idx - 1]
  const curr = props.groups[idx]
  return Boolean(prev && curr && prev.year !== curr.year)
}

const scrubAtPointer = (clientY: number) => {
  const rail = railRef.value
  if (!rail || props.groups.length === 0) return
  const rect = rail.getBoundingClientRect()
  const ratio = Math.max(0, Math.min(0.9999, (clientY - rect.top) / Math.max(1, rect.height)))
  const idx = Math.floor(ratio * props.groups.length)
  const target = props.groups[idx]
  if (target) {
    hoveredKey.value = target.key
    if (isScrubbing.value) {
      emit('jump', target.key)
    }
  }
}

const onRailPointerDown = (e: PointerEvent) => {
  isScrubbing.value = true
  ;(e.currentTarget as HTMLElement)?.setPointerCapture?.(e.pointerId)
  scrubAtPointer(e.clientY)
}

const onRailPointerMove = (e: PointerEvent) => {
  scrubAtPointer(e.clientY)
}

const onRailPointerUp = () => {
  isScrubbing.value = false
}
</script>

<template>
  <div v-if="groups.length > 1" class="contents">
    <!-- Mobile / Tablet Two-Tier Mechanical Join Quick-Jump (< lg) -->
    <div class="lg:hidden space-y-2.5 bg-base-200/50 p-3 rounded-2xl border border-primary/15">
      <div v-if="years.length > 0" class="join gunget-join flex-wrap" role="group" :aria-label="locale === 'en' ? 'Jump to year' : 'Välj år'">
        <button
          v-for="year in years"
          :key="`mob-yr-${year}`"
          type="button"
          class="join-item gunget-join-btn font-mono text-xs px-3 py-1"
          :class="selectedMobileYear === year ? 'gunget-join-active' : ''"
          :aria-pressed="selectedMobileYear === year"
          @click="selectMobileYear(year)"
        >
          {{ year }}
        </button>
      </div>
      <div class="join gunget-join flex-wrap" role="group" :aria-label="locale === 'en' ? 'Jump to month' : 'Hoppa till månad'">
        <button
          v-for="group in monthsForSelectedYear"
          :key="`mob-${group.key}`"
          type="button"
          class="join-item gunget-join-btn font-mono text-xs px-2.5 py-1"
          :class="activeKey === group.key ? 'gunget-join-active' : ''"
          :aria-pressed="activeKey === group.key"
          @click="emit('jump', group.key)"
        >
          {{ group.monthOnlyLabel }}
        </button>
      </div>
    </div>

    <!-- Desktop Right-Hand Sticky Timeline Scrubber (>= lg, News-style) -->
    <aside
      class="hidden lg:flex fixed right-3 xl:right-5 top-1/2 -translate-y-1/2 z-30 select-none"
      :aria-label="ariaLabel"
    >
      <div
        ref="railRef"
        class="relative flex flex-col items-end gap-1.5 py-3 px-2 rounded-2xl bg-base-200/75 backdrop-blur-md border border-primary/20 shadow-xl cursor-ns-resize touch-none"
        @pointerdown="onRailPointerDown"
        @pointermove="onRailPointerMove"
        @pointerup="onRailPointerUp"
        @pointercancel="onRailPointerUp"
        @mouseleave="hoveredKey = null"
      >
        <button
          v-for="(group, idx) in groups"
          :key="`rail-${group.key}`"
          type="button"
          class="group relative flex items-center gap-2 py-0.5 cursor-pointer focus:outline-none"
          :title="group.monthLabel"
          @click.stop="emit('jump', group.key)"
        >
          <span
            v-if="hoveredKey === group.key"
            class="absolute right-full mr-3 px-2.5 py-1 rounded-lg bg-neutral text-primary border border-primary/40 text-xs font-mono font-bold whitespace-nowrap shadow-lg pointer-events-none"
          >
            {{ group.shortLabel }}
          </span>

          <span
            v-if="isFirstOfYear(idx) && group.year > 0"
            class="text-[10px] font-mono font-bold transition-colors"
            :class="activeKey === group.key ? 'text-primary' : 'text-base-content/55 group-hover:text-primary'"
          >
            {{ group.year }}
          </span>

          <span
            class="rounded-full transition-all"
            :class="
              activeKey === group.key
                ? 'w-2.5 h-2.5 bg-primary shadow-[0_0_8px_rgba(226,189,114,0.7)]'
                : 'w-1.5 h-1.5 bg-base-content/35 group-hover:bg-primary group-hover:scale-125'
            "
          />
        </button>
      </div>
    </aside>
  </div>
</template>
