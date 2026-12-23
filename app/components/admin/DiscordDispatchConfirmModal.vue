<script setup lang="ts">
const props = withDefaults(
  defineProps<{
    open: boolean
    uncertainDelivery?: boolean
    parameterNote?: string
    busy?: boolean
  }>(),
  {
    uncertainDelivery: false,
    parameterNote: '',
    busy: false,
  },
)

const emit = defineEmits<{
  (e: 'confirm' | 'cancel'): void
}>()

const dialogRef = ref<HTMLElement | null>(null)
const cancelBtnRef = ref<HTMLButtonElement | null>(null)
let previouslyFocusedEl: HTMLElement | null = null
let pendingFocusRestoreEl: HTMLElement | null = null

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

const getFocusableElements = (): HTMLElement[] => {
  if (!dialogRef.value) return []
  return Array.from(dialogRef.value.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.offsetParent !== null || el.getClientRects().length > 0,
  )
}

const isElementDisabled = (el: HTMLElement): boolean => {
  return (
    ('disabled' in el && Boolean((el as HTMLButtonElement).disabled)) ||
    el.getAttribute('aria-disabled') === 'true'
  )
}

const tryRestoreFocus = (target: HTMLElement | null, onlyIfFocusLost = false): boolean => {
  if (!target || !target.isConnected || isElementDisabled(target)) return false
  if (onlyIfFocusLost) {
    const active = document.activeElement
    if (active && active !== document.body && active !== document.documentElement) {
      return true
    }
  }
  target.focus()
  return document.activeElement === target
}

const handleKeydown = (e: KeyboardEvent) => {
  if (!props.open) return

  if (e.key === 'Escape') {
    e.preventDefault()
    if (!props.busy) {
      emit('cancel')
    }
    return
  }

  if (e.key === 'Tab') {
    const focusable = getFocusableElements()
    if (focusable.length === 0) {
      e.preventDefault()
      return
    }
    const first = focusable[0]!
    const last = focusable[focusable.length - 1]!
    const active = document.activeElement as HTMLElement | null

    if (e.shiftKey) {
      if (!active || active === first || !dialogRef.value?.contains(active)) {
        e.preventDefault()
        last.focus()
      }
    } else if (!active || active === last || !dialogRef.value?.contains(active)) {
      e.preventDefault()
      first.focus()
    }
  }
}

watch(
  () => props.open,
  async (isOpen, wasOpen) => {
    if (!import.meta.client) return
    if (isOpen && !wasOpen) {
      pendingFocusRestoreEl = null
      previouslyFocusedEl = document.activeElement as HTMLElement | null
      await nextTick()
      cancelBtnRef.value?.focus()
    } else if (!isOpen && wasOpen) {
      const target = previouslyFocusedEl
      previouslyFocusedEl = null
      await nextTick()
      if (props.busy || (target && isElementDisabled(target))) {
        pendingFocusRestoreEl = target
      } else {
        tryRestoreFocus(target)
      }
    }
  },
)

watch(
  () => props.busy,
  async (isBusy, wasBusy) => {
    if (!import.meta.client) return
    if (!isBusy && wasBusy && !props.open && pendingFocusRestoreEl) {
      const target = pendingFocusRestoreEl
      pendingFocusRestoreEl = null
      await nextTick()
      tryRestoreFocus(target, true)
    }
  },
)

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown)
  previouslyFocusedEl = null
  pendingFocusRestoreEl = null
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="fixed inset-0 z-10000 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-discord-title"
      @click.self="!busy && emit('cancel')"
    >
      <div
        ref="dialogRef"
        class="stage-card bg-base-100 border-2 border-primary/50 rounded-3xl p-6 max-w-md w-full shadow-2xl space-y-4"
      >
        <div class="flex items-start gap-3">
          <span class="text-2xl shrink-0" aria-hidden="true">⚠️</span>
          <div class="space-y-1.5">
            <h3 id="confirm-discord-title" class="font-heading text-xl font-bold text-primary">
              Bekräfta manuellt Discord-utskick
            </h3>
            <p
              v-if="uncertainDelivery"
              class="text-xs sm:text-sm text-error font-semibold leading-relaxed"
            >
              Senaste utskicket har statusen Osäker leverans. Kontrollera Discord-kanalen först så att rapporten inte redan har publicerats.
            </p>
            <p class="text-xs sm:text-sm text-base-content/85 leading-relaxed">
              Manuell körning kringgår medvetet det schemalagda dubblettskyddet och skickar en ny statistikrapport direkt till Discord (vilket kan orsaka dubbletter om dagens rapport redan skickats).
            </p>
            <p
              v-if="parameterNote"
              class="text-xs text-base-content/75 font-mono bg-base-200/80 border border-primary/20 rounded-xl px-3 py-1.5"
            >
              {{ parameterNote }}
            </p>
          </div>
        </div>

        <div class="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-2">
          <button
            ref="cancelBtnRef"
            type="button"
            class="btn btn-ghost btn-sm rounded-full border border-base-content/25 font-bold min-h-10 px-4"
            :disabled="busy"
            @click="emit('cancel')"
          >
            Avbryt
          </button>
          <button
            type="button"
            class="btn btn-primary btn-sm rounded-full font-bold min-h-10 px-4"
            :disabled="busy"
            @click="emit('confirm')"
          >
            <span v-if="busy" class="loading loading-spinner loading-xs" aria-hidden="true" />
            <span>Ja, skicka till Discord nu</span>
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
