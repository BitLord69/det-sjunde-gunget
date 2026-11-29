<script setup lang="ts">
import { ADMIN_HELP_TOPICS, type AdminHelpTopicKey } from '~/utils/admin-help-data'

const props = withDefaults(
  defineProps<{
    topic?: AdminHelpTopicKey
    title?: string
    summary?: string
    bullets?: string[]
    sectionId?: string
    sectionLabel?: string
    hideManualLink?: boolean
  }>(),
  {
    topic: undefined,
    title: undefined,
    summary: undefined,
    bullets: undefined,
    sectionId: undefined,
    sectionLabel: undefined,
    hideManualLink: false,
  },
)

const rawId = useId()
const tipId = computed(() => `admin-help-tip-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`)

const resolved = computed(() => {
  const base = props.topic ? ADMIN_HELP_TOPICS[props.topic] : undefined
  return {
    title: props.title || base?.title || 'Snabbhjälp',
    summary: props.summary || base?.summary || '',
    bullets: props.bullets || base?.bullets || [],
    sectionId: props.sectionId || base?.sectionId || 'sec-admin',
    sectionLabel: props.sectionLabel || base?.sectionLabel || 'Bandmanualen',
  }
})

const triggerRef = ref<HTMLButtonElement | null>(null)
const popoverRef = ref<HTMLElement | null>(null)
const isOpen = ref(false)
const supportsPopover = ref(true)

let openTimer: ReturnType<typeof setTimeout> | null = null
let closeTimer: ReturnType<typeof setTimeout> | null = null

const clearTimers = () => {
  if (openTimer) {
    clearTimeout(openTimer)
    openTimer = null
  }
  if (closeTimer) {
    clearTimeout(closeTimer)
    closeTimer = null
  }
}

const openTip = () => {
  const el = popoverRef.value as (HTMLElement & { showPopover?: () => void }) | null
  if (supportsPopover.value && el && typeof el.showPopover === 'function') {
    try {
      if (!el.matches(':popover-open')) {
        el.showPopover()
      }
      isOpen.value = true
    } catch {
      isOpen.value = true
    }
  } else {
    isOpen.value = true
  }
}

const closeTip = () => {
  clearTimers()
  const el = popoverRef.value as (HTMLElement & { hidePopover?: () => void }) | null
  if (supportsPopover.value && el && typeof el.hidePopover === 'function') {
    try {
      if (el.matches(':popover-open')) {
        el.hidePopover()
      }
    } catch {
      // Ignore if already closed
    }
  }
  isOpen.value = false
}

const handlePointerEnter = (event: PointerEvent) => {
  if (event.pointerType === 'touch') return
  if (closeTimer) {
    clearTimeout(closeTimer)
    closeTimer = null
  }
  if (isOpen.value) return
  openTimer = setTimeout(() => {
    openTip()
  }, 160)
}

const handlePointerLeave = (event: PointerEvent) => {
  if (event.pointerType === 'touch') return
  if (openTimer) {
    clearTimeout(openTimer)
    openTimer = null
  }
  closeTimer = setTimeout(() => {
    closeTip()
  }, 180)
}

const handleFocus = () => {
  if (closeTimer) {
    clearTimeout(closeTimer)
    closeTimer = null
  }
  if (!isOpen.value) {
    openTimer = setTimeout(() => openTip(), 160)
  }
}

const handleClick = () => {
  clearTimers()
  if (!supportsPopover.value) {
    if (isOpen.value) closeTip()
    else openTip()
    return
  }
  openTip()
}

const handleToggleEvent = (event: Event) => {
  const toggleEvt = event as Event & { newState?: string }
  isOpen.value = toggleEvt.newState === 'open'
}

const handleManualFallbackKeydown = (event: KeyboardEvent) => {
  if (event.key === 'Escape' && isOpen.value && !supportsPopover.value) {
    closeTip()
  }
}

onMounted(() => {
  supportsPopover.value = typeof HTMLElement !== 'undefined' && Object.hasOwn(HTMLElement.prototype, 'popover')
  if (!supportsPopover.value) {
    window.addEventListener('keydown', handleManualFallbackKeydown)
  }
})

onBeforeUnmount(() => {
  clearTimers()
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleManualFallbackKeydown)
  }
})
</script>

<template>
  <span class="inline-flex items-center align-middle relative">
    <button
      ref="triggerRef"
      type="button"
      :popovertarget="tipId"
      popovertargetaction="show"
      :aria-label="`Hjälp om ${resolved.title}`"
      :aria-expanded="isOpen ? 'true' : 'false'"
      :aria-controls="tipId"
      class="admin-help-trigger relative after:content-[''] after:absolute after:-inset-2 sm:after:hidden inline-flex items-center justify-center w-4 h-4 sm:w-[18px] sm:h-[18px] rounded-full text-[10px] font-mono font-black leading-none border border-primary/40 bg-primary/10 text-primary hover:bg-primary hover:text-primary-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary transition-colors cursor-pointer select-none flex-shrink-0"
      @pointerenter="handlePointerEnter"
      @pointerleave="handlePointerLeave"
      @focus="handleFocus"
      @blur="closeTip"
      @click.stop="handleClick"
    >
      i
    </button>

    <div
      :id="tipId"
      ref="popoverRef"
      popover="auto"
      role="tooltip"
      :class="[
        'admin-help-popover sm:w-80 rounded-2xl bg-neutral text-neutral-content border border-primary/40 shadow-2xl p-3.5 sm:p-4 text-left font-sans normal-case tracking-normal font-normal z-50',
        !supportsPopover && !isOpen ? 'hidden' : '',
        !supportsPopover && isOpen ? 'fixed bottom-4 inset-x-3 mx-auto block max-w-sm' : '',
      ]"
      @toggle="handleToggleEvent"
      @pointerenter="clearTimers"
      @pointerleave="handlePointerLeave"
    >
      <div class="space-y-2">
        <div class="flex items-start justify-between gap-2 border-b border-primary/20 pb-1.5">
          <div class="flex items-center gap-1.5 text-xs font-bold text-primary leading-snug">
            <span class="inline-flex items-center justify-center w-4 h-4 rounded-full bg-primary/20 text-primary text-[10px] font-mono flex-shrink-0">i</span>
            <span>{{ resolved.title }}</span>
          </div>
          <button
            type="button"
            class="text-xs text-neutral-content/70 hover:text-primary px-1.5 py-0.5 -mr-1 -mt-0.5 rounded-lg leading-none cursor-pointer sm:hidden"
            aria-label="Stäng hjälpruta"
            @click.stop="closeTip"
          >
            ✕
          </button>
        </div>

        <p v-if="resolved.summary" class="text-xs text-neutral-content/90 leading-relaxed">
          {{ resolved.summary }}
        </p>

        <ul v-if="resolved.bullets.length > 0" class="space-y-1 text-[11px] text-neutral-content/80 leading-snug">
          <li v-for="(bullet, idx) in resolved.bullets" :key="idx" class="flex items-start gap-1.5">
            <span class="text-primary font-bold mt-0.5">•</span>
            <span>{{ bullet }}</span>
          </li>
        </ul>

        <div v-if="!hideManualLink && resolved.sectionId" class="pt-1.5 border-t border-primary/15 flex items-center justify-between text-[11px]">
          <NuxtLink
            :to="`/admin/help#${resolved.sectionId}`"
            class="text-primary hover:underline font-semibold inline-flex items-center gap-1 py-0.5"
            @click="closeTip"
          >
            <span>📖 Läs mer: {{ resolved.sectionLabel }}</span>
            <span>→</span>
          </NuxtLink>
        </div>
      </div>
    </div>
  </span>
</template>

<style scoped>
/* Mobile (< 640px): Always display as a clean, full-width bottom sheet card above thumb reach
   so it never gets squeezed or cut off horizontally on 320-390px screens */
@media (max-width: 639px) {
  [popover].admin-help-popover {
    position: fixed;
    inset: auto 0.75rem 0.75rem 0.75rem;
    margin: 0 auto;
    width: auto;
    max-width: 24rem;
  }
}

/* Tablet & Desktop (>= 640px): Tether directly to the trigger via CSS Anchor Positioning,
   gated inside @supports so unsupported desktop browsers fall back to a bottom-right card */
@media (min-width: 640px) {
  @supports (position-area: block-end) {
    [popover].admin-help-popover {
      inset: auto;
      margin: 0.35rem 0;
      position-area: block-end span-inline-end;
      position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;
    }
  }

  @supports not (position-area: block-end) {
    [popover].admin-help-popover {
      position: fixed;
      inset: auto 1.25rem 1.25rem auto;
      margin: 0;
      width: 20rem;
    }
  }
}
</style>
