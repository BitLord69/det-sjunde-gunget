<script setup lang="ts">
import type { TimelineMarkerRect, TimelineNavGroup } from '~/utils/timelineGroups'
import {
  findNearestTimelineMarker,
  getMobileTimelineMonths,
  getMobileTimelineYears,
  resolveSelectedMobileYear,
} from '~/utils/timelineGroups'

export type { TimelineNavGroup }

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
const focusedKey = ref<string | null>(null)
const isScrubbing = ref(false)
const asideRef = ref<HTMLElement | null>(null)
const railScrollRef = ref<HTMLElement | null>(null)
const tooltipTopPx = ref<number | null>(null)

let activePointerId: number | null = null
let activePointerType = ''
let pointerStartY = 0
let lastPointerClientY = 0
let didDrag = false
let suppressNextClick = false
let clickSuppressionTimer: ReturnType<typeof setTimeout> | null = null
let edgeAutoScrollRaf = 0
let lastScrubbedKey: string | null = null
let pointerDownOnButton = false
let windowPointerCleanup: (() => void) | null = null

const DRAG_THRESHOLD_PX = 4
const EDGE_SCROLL_ZONE_PX = 28
const EDGE_SCROLL_STEP_PX = 10

const mobileYearTabs = computed(() => getMobileTimelineYears(props.groups, locale.value))

const selectedMobileYear = computed(() =>
  resolveSelectedMobileYear(props.groups, props.activeKey, locale.value),
)

const monthsForSelectedYear = computed(() =>
  getMobileTimelineMonths(props.groups, selectedMobileYear.value),
)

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

const activeTooltipKey = computed(() => hoveredKey.value ?? focusedKey.value)

const activeTooltipGroup = computed(() => {
  const key = activeTooltipKey.value
  if (!key) return null
  return props.groups.find((g) => g.key === key) ?? null
})

const getRenderedMarkerButtons = (): HTMLButtonElement[] => {
  const rail = railScrollRef.value
  if (!rail) return []
  return Array.from(rail.querySelectorAll<HTMLButtonElement>('button[data-timeline-key]'))
}

const getMarkerRects = (): TimelineMarkerRect[] => {
  return getRenderedMarkerButtons().map((btn) => {
    const rect = btn.getBoundingClientRect()
    return {
      key: btn.dataset.timelineKey || '',
      top: rect.top,
      bottom: rect.bottom,
    }
  }).filter((item) => item.key !== '')
}

const updateTooltipPositionFromRect = (btnTop: number, btnBottom: number) => {
  if (!asideRef.value) {
    tooltipTopPx.value = null
    return
  }
  const asideRect = asideRef.value.getBoundingClientRect()
  const centerY = (btnTop + btnBottom) / 2 - asideRect.top
  tooltipTopPx.value = Math.max(12, Math.min(asideRect.height - 12, centerY))
}

const updateTooltipPosition = (key: string | null) => {
  if (!key || !asideRef.value || !railScrollRef.value) {
    tooltipTopPx.value = null
    return
  }
  const btn = railScrollRef.value.querySelector<HTMLButtonElement>(
    `button[data-timeline-key="${CSS.escape(key)}"]`,
  )
  if (!btn) {
    tooltipTopPx.value = null
    return
  }
  const btnRect = btn.getBoundingClientRect()
  updateTooltipPositionFromRect(btnRect.top, btnRect.bottom)
}

const scrollMarkerIntoRailView = (key: string, instant = false) => {
  const rail = railScrollRef.value
  if (!rail || !key) return
  if (rail.scrollHeight <= rail.clientHeight + 1) return

  const btn = rail.querySelector<HTMLButtonElement>(
    `button[data-timeline-key="${CSS.escape(key)}"]`,
  )
  if (!btn) return

  const railRect = rail.getBoundingClientRect()
  const btnRect = btn.getBoundingClientRect()
  const padding = 16

  let nextScrollTop = rail.scrollTop
  if (btnRect.top < railRect.top + padding) {
    nextScrollTop -= (railRect.top + padding) - btnRect.top
  } else if (btnRect.bottom > railRect.bottom - padding) {
    nextScrollTop += btnRect.bottom - (railRect.bottom - padding)
  } else {
    return
  }

  const prefersReduced = import.meta.client && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  rail.scrollTo({
    top: Math.max(0, nextScrollTop),
    behavior: instant || prefersReduced ? 'auto' : 'smooth',
  })
}

watch(
  () => props.activeKey,
  (key) => {
    if (!import.meta.client || !key || isScrubbing.value) return
    nextTick(() => {
      scrollMarkerIntoRailView(key)
      if (activeTooltipKey.value) {
        updateTooltipPosition(activeTooltipKey.value)
      }
    })
  },
)

watch(
  () => props.groups,
  (groups) => {
    if (activePointerId !== null || isScrubbing.value) {
      finishPointerInteraction(railScrollRef.value, { clearHover: true, clearSuppression: true })
    }
    if (hoveredKey.value && !groups.some((g) => g.key === hoveredKey.value)) {
      hoveredKey.value = null
    }
    if (focusedKey.value && !groups.some((g) => g.key === focusedKey.value)) {
      focusedKey.value = null
    }
    if (activeTooltipKey.value) {
      nextTick(() => updateTooltipPosition(activeTooltipKey.value))
    }
  },
)

watch(activeTooltipKey, (key) => {
  if (!import.meta.client) return
  nextTick(() => updateTooltipPosition(key))
})

const clearClickSuppression = () => {
  suppressNextClick = false
  if (clickSuppressionTimer !== null) {
    clearTimeout(clickSuppressionTimer)
    clickSuppressionTimer = null
  }
}

const scheduleClickSuppressionReset = () => {
  if (clickSuppressionTimer !== null) {
    clearTimeout(clickSuppressionTimer)
  }
  // A drag-generated click (if any) dispatches immediately after pointerup;
  // clearing on the next macrotask prevents stale suppression when drag ends off-target.
  clickSuppressionTimer = setTimeout(() => {
    suppressNextClick = false
    clickSuppressionTimer = null
  }, 0)
}

const stopEdgeAutoScroll = () => {
  if (edgeAutoScrollRaf && import.meta.client) {
    window.cancelAnimationFrame(edgeAutoScrollRaf)
  }
  edgeAutoScrollRaf = 0
}

const detachWindowPointerListeners = () => {
  if (windowPointerCleanup) {
    windowPointerCleanup()
    windowPointerCleanup = null
  }
}

const emitScrubJumpIfChanged = (key: string | null, rects?: readonly TimelineMarkerRect[]) => {
  if (!key) return
  hoveredKey.value = key
  const matchedRect = rects?.find((r) => r.key === key)
  if (matchedRect) {
    updateTooltipPositionFromRect(matchedRect.top, matchedRect.bottom)
  } else {
    updateTooltipPosition(key)
  }
  if (key !== lastScrubbedKey) {
    lastScrubbedKey = key
    emit('jump', key)
  }
}

const runEdgeAutoScrollStep = () => {
  edgeAutoScrollRaf = 0
  if (!isScrubbing.value || activePointerId === null) return
  const rail = railScrollRef.value
  if (!rail || rail.scrollHeight <= rail.clientHeight + 1) return

  const rect = rail.getBoundingClientRect()
  let delta = 0
  if (lastPointerClientY < rect.top + EDGE_SCROLL_ZONE_PX && rail.scrollTop > 0) {
    delta = -EDGE_SCROLL_STEP_PX
  } else if (
    lastPointerClientY > rect.bottom - EDGE_SCROLL_ZONE_PX
    && rail.scrollTop < rail.scrollHeight - rail.clientHeight
  ) {
    delta = EDGE_SCROLL_STEP_PX
  }

  if (delta === 0) return

  rail.scrollTop = Math.max(0, Math.min(rail.scrollHeight - rail.clientHeight, rail.scrollTop + delta))
  const rects = getMarkerRects()
  const nearest = findNearestTimelineMarker(rects, lastPointerClientY)
  emitScrubJumpIfChanged(nearest, rects)

  if (isScrubbing.value && activePointerId !== null) {
    edgeAutoScrollRaf = window.requestAnimationFrame(runEdgeAutoScrollStep)
  }
}

const syncEdgeAutoScroll = (clientY: number) => {
  const rail = railScrollRef.value
  if (!isScrubbing.value || !rail || rail.scrollHeight <= rail.clientHeight + 1) {
    stopEdgeAutoScroll()
    return
  }
  const rect = rail.getBoundingClientRect()
  const nearTop = clientY < rect.top + EDGE_SCROLL_ZONE_PX && rail.scrollTop > 0
  const nearBottom = clientY > rect.bottom - EDGE_SCROLL_ZONE_PX && rail.scrollTop < rail.scrollHeight - rail.clientHeight
  if (nearTop || nearBottom) {
    if (!edgeAutoScrollRaf) {
      edgeAutoScrollRaf = window.requestAnimationFrame(runEdgeAutoScrollStep)
    }
  } else {
    stopEdgeAutoScroll()
  }
}

const finishPointerInteraction = (
  rail: HTMLElement | null,
  options: { clearHover?: boolean; clearSuppression?: boolean } = {},
) => {
  stopEdgeAutoScroll()
  detachWindowPointerListeners()
  if (rail && activePointerId !== null && rail.hasPointerCapture?.(activePointerId)) {
    try {
      rail.releasePointerCapture(activePointerId)
    } catch {
      // Ignore if pointer capture was already released
    }
  }
  activePointerId = null
  activePointerType = ''
  didDrag = false
  isScrubbing.value = false
  lastScrubbedKey = null
  pointerDownOnButton = false
  if (options.clearHover) {
    hoveredKey.value = null
  }
  if (options.clearSuppression) {
    clearClickSuppression()
  }
}

const completePointerUp = (e: PointerEvent) => {
  if (activePointerId !== e.pointerId) return
  const wasDrag = didDrag
  const startedOnButton = pointerDownOnButton
  const pointerType = activePointerType
  const rail = railScrollRef.value
  const railRect = rail?.getBoundingClientRect()
  const endedInsideRail = Boolean(
    railRect
    && e.clientX >= railRect.left
    && e.clientX <= railRect.right
    && e.clientY >= railRect.top
    && e.clientY <= railRect.bottom,
  )

  finishPointerInteraction(rail, {
    clearHover: !endedInsideRail || pointerType === 'touch',
    clearSuppression: !wasDrag,
  })

  if (wasDrag) {
    scheduleClickSuppressionReset()
    return
  }

  // If user tapped rail padding/gap (not on a button) without dragging, select nearest marker once
  if (!startedOnButton && endedInsideRail) {
    const rects = getMarkerRects()
    const nearest = findNearestTimelineMarker(rects, e.clientY)
    if (nearest) {
      emit('jump', nearest)
    }
  }
}

const attachWindowPointerListeners = () => {
  if (!import.meta.client) return
  detachWindowPointerListeners()

  const onWindowPointerUp = (e: PointerEvent) => {
    completePointerUp(e)
  }
  const onWindowPointerCancel = (e: PointerEvent) => {
    if (activePointerId !== null && e.pointerId !== activePointerId) return
    finishPointerInteraction(railScrollRef.value, { clearHover: true, clearSuppression: true })
  }
  const onWindowBlur = () => {
    if (activePointerId === null && !isScrubbing.value) return
    finishPointerInteraction(railScrollRef.value, { clearHover: true, clearSuppression: true })
  }

  window.addEventListener('pointerup', onWindowPointerUp)
  window.addEventListener('pointercancel', onWindowPointerCancel)
  window.addEventListener('blur', onWindowBlur)
  windowPointerCleanup = () => {
    window.removeEventListener('pointerup', onWindowPointerUp)
    window.removeEventListener('pointercancel', onWindowPointerCancel)
    window.removeEventListener('blur', onWindowBlur)
  }
}

const onRailPointerDown = (e: PointerEvent) => {
  if (e.pointerType !== 'touch' && e.button !== 0) return
  if (props.groups.length === 0) return
  // Ignore competing simultaneous pointers while an interaction is already active
  if (activePointerId !== null && activePointerId !== e.pointerId) return

  clearClickSuppression()
  activePointerId = e.pointerId
  activePointerType = e.pointerType
  pointerStartY = e.clientY
  lastPointerClientY = e.clientY
  didDrag = false
  lastScrubbedKey = null
  pointerDownOnButton = Boolean((e.target as HTMLElement | null)?.closest('button[data-timeline-key]'))
  attachWindowPointerListeners()
}

const onRailPointerMove = (e: PointerEvent) => {
  if (props.groups.length === 0) return
  const rail = railScrollRef.value

  if (activePointerId === e.pointerId) {
    // Guard against stale mouse/pen state if primary button was released outside the window
    if (e.pointerType !== 'touch' && (e.buttons & 1) === 0) {
      finishPointerInteraction(rail, { clearHover: false, clearSuppression: true })
    } else {
      lastPointerClientY = e.clientY
      if (!didDrag && Math.abs(e.clientY - pointerStartY) >= DRAG_THRESHOLD_PX) {
        didDrag = true
        isScrubbing.value = true
        suppressNextClick = true
        try {
          rail?.setPointerCapture?.(e.pointerId)
        } catch {
          // Ignore if capture is unsupported for this pointer
        }
      }

      if (isScrubbing.value) {
        syncEdgeAutoScroll(e.clientY)
        const rects = getMarkerRects()
        const nearest = findNearestTimelineMarker(rects, e.clientY)
        emitScrubJumpIfChanged(nearest, rects)
        return
      }
      return
    }
  }

  // Passive hover feedback: fast O(1) direct button hit before falling back to full rail geometry scan
  if (e.pointerType !== 'touch') {
    const directBtn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-timeline-key]')
    if (directBtn?.dataset.timelineKey) {
      const key = directBtn.dataset.timelineKey
      if (hoveredKey.value !== key || tooltipTopPx.value === null) {
        hoveredKey.value = key
        const rect = directBtn.getBoundingClientRect()
        updateTooltipPositionFromRect(rect.top, rect.bottom)
      }
      return
    }
    const rects = getMarkerRects()
    const nearest = findNearestTimelineMarker(rects, e.clientY)
    if (nearest) {
      hoveredKey.value = nearest
      const matched = rects.find((r) => r.key === nearest)
      if (matched) {
        updateTooltipPositionFromRect(matched.top, matched.bottom)
      }
    }
  }
}

const onRailPointerUp = (e: PointerEvent) => {
  completePointerUp(e)
}

const onRailPointerCancel = (e: PointerEvent) => {
  if (activePointerId !== null && e.pointerId !== activePointerId) return
  finishPointerInteraction(railScrollRef.value, { clearHover: true, clearSuppression: true })
}

const onRailLostPointerCapture = (e: PointerEvent) => {
  // Ignore lostpointercapture bubbling from child marker buttons (e.g. when the rail
  // acquires capture from a child button's implicit touch pointer capture).
  if (e.target !== e.currentTarget) return
  if (activePointerId !== null && e.pointerId !== activePointerId) return
  const wasDrag = didDrag
  finishPointerInteraction(railScrollRef.value, { clearHover: true, clearSuppression: !wasDrag })
  if (wasDrag) {
    scheduleClickSuppressionReset()
  }
}

const onMarkerPointerEnter = (groupKey: string, e: PointerEvent) => {
  if (e.pointerType === 'touch') return
  hoveredKey.value = groupKey
  const target = e.currentTarget as HTMLElement | null
  if (target) {
    const rect = target.getBoundingClientRect()
    updateTooltipPositionFromRect(rect.top, rect.bottom)
  }
}

const onRailPointerLeave = () => {
  if (!isScrubbing.value) {
    hoveredKey.value = null
  }
}

const onRailScroll = () => {
  if (activeTooltipKey.value) {
    updateTooltipPosition(activeTooltipKey.value)
  }
}

const onMarkerClick = (groupKey: string, e: MouseEvent) => {
  // Never suppress keyboard-generated activation (Enter/Space have detail === 0 and empty pointerType)
  const pointerType = (e as PointerEvent).pointerType
  const isKeyboardActivation = e.detail === 0 && !pointerType
  if (isKeyboardActivation) {
    clearClickSuppression()
    emit('jump', groupKey)
    return
  }

  if (suppressNextClick) {
    clearClickSuppression()
    return
  }
  emit('jump', groupKey)
}

onBeforeUnmount(() => {
  finishPointerInteraction(railScrollRef.value, { clearHover: true, clearSuppression: true })
})

const onMarkerFocus = (groupKey: string, e: FocusEvent) => {
  const target = e.target as HTMLElement | null
  if (target && !target.matches(':focus-visible')) {
    return
  }
  focusedKey.value = groupKey
  scrollMarkerIntoRailView(groupKey)
  updateTooltipPosition(groupKey)
}

const onMarkerBlur = (groupKey: string) => {
  if (focusedKey.value === groupKey) {
    focusedKey.value = null
  }
}
</script>

<template>
  <div v-if="groups.length > 1" class="contents">
    <!-- Mobile / Tablet Two-Tier Mechanical Join Quick-Jump (< lg) -->
    <div class="lg:hidden space-y-2.5 bg-base-200/50 p-3 rounded-2xl border border-primary/15">
      <div
        v-if="mobileYearTabs.length > 0"
        class="join gunget-join flex-wrap"
        role="group"
        :aria-label="locale === 'en' ? 'Jump to year' : 'Välj år'"
      >
        <button
          v-for="tab in mobileYearTabs"
          :key="`mob-yr-${tab.year}`"
          type="button"
          class="join-item gunget-join-btn font-mono text-xs px-3 py-1"
          :class="selectedMobileYear === tab.year ? 'gunget-join-active' : ''"
          :aria-pressed="selectedMobileYear === tab.year"
          @click="selectMobileYear(tab.year)"
        >
          {{ tab.label }}
        </button>
      </div>
      <div
        v-if="monthsForSelectedYear.length > 0"
        class="join gunget-join flex-wrap"
        role="group"
        :aria-label="locale === 'en' ? 'Jump to month' : 'Hoppa till månad'"
      >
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
      ref="asideRef"
      class="hidden lg:flex fixed right-3 xl:right-5 top-[calc(50%+3.25rem)] -translate-y-1/2 z-30 select-none pointer-events-none"
      :aria-label="ariaLabel"
    >
      <!-- Floating Hover / Focus / Scrub Tooltip (outside scroll container so never clipped) -->
      <span
        v-if="activeTooltipGroup && tooltipTopPx !== null"
        aria-hidden="true"
        class="absolute right-full mr-3 -translate-y-1/2 px-2.5 py-1 rounded-lg bg-neutral text-primary border border-primary/40 text-xs font-mono font-bold whitespace-nowrap shadow-lg pointer-events-none"
        :style="{ top: `${tooltipTopPx}px` }"
      >
        {{ activeTooltipGroup.shortLabel }}
      </span>

      <div
        ref="railScrollRef"
        data-timeline-rail
        class="pointer-events-auto relative flex flex-col items-end gap-1.5 py-3 px-2.5 rounded-2xl bg-base-200/80 backdrop-blur-md border border-primary/20 shadow-xl cursor-ns-resize touch-none max-h-[min(68dvh,calc(100dvh-9.5rem))] overflow-y-auto overscroll-contain scrollbar-none [&::-webkit-scrollbar]:hidden"
        @pointerdown="onRailPointerDown"
        @pointermove="onRailPointerMove"
        @pointerup="onRailPointerUp"
        @pointercancel="onRailPointerCancel"
        @lostpointercapture="onRailLostPointerCapture"
        @pointerleave="onRailPointerLeave"
        @scroll.passive="onRailScroll"
      >
        <button
          v-for="(group, idx) in groups"
          :key="`rail-${group.key}`"
          :data-timeline-key="group.key"
          type="button"
          class="group relative flex items-center gap-2 py-0.5 px-1 rounded-md cursor-pointer shrink-0 focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          :aria-label="group.monthLabel"
          :aria-current="activeKey === group.key ? 'location' : undefined"
          :title="group.monthLabel"
          @pointerenter="onMarkerPointerEnter(group.key, $event)"
          @focus="onMarkerFocus(group.key, $event)"
          @blur="onMarkerBlur(group.key)"
          @click.stop="onMarkerClick(group.key, $event)"
        >
          <span
            v-if="isFirstOfYear(idx)"
            class="text-[10px] font-mono transition-colors"
            :class="activeKey === group.key ? 'font-black text-primary' : 'font-bold text-base-content/60 group-hover:text-primary'"
          >
            {{ group.year > 0 ? group.year : group.shortLabel }}
          </span>

          <span
            aria-hidden="true"
            class="rounded-full transition-all"
            :class="
              activeKey === group.key
                ? 'w-3.5 h-2.5 bg-primary ring-2 ring-primary/45 shadow-[0_0_8px_rgba(226,189,114,0.7)]'
                : 'w-1.5 h-1.5 bg-base-content/40 group-hover:bg-primary group-hover:scale-125'
            "
          />
        </button>
      </div>
    </aside>
  </div>
</template>
