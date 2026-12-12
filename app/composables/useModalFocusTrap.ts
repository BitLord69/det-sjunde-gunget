import type { Ref } from 'vue'

export interface UseModalFocusTrapOptions {
  /** Called when Escape is pressed while this modal is topmost. */
  onClose?: () => void
  /** Optional ref to focus first when the modal opens. */
  initialFocusRef?: Ref<HTMLElement | null>
  /** Optional extra keydown handler that only fires when this modal is topmost. */
  onKeydown?: (event: KeyboardEvent) => void
  /** Whether to lock body scrolling while open (default: true). */
  lockScroll?: boolean
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')

// Client-side stack of active modals so nested dialogs delegate Escape/Tab only to the topmost dialog
const activeModalStack: symbol[] = []
let scrollLockCount = 0
let previousBodyOverflow = ''

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
  return candidates.filter((el) => {
    if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') return false
    const style = window.getComputedStyle(el)
    return style.display !== 'none' && style.visibility !== 'hidden'
  })
}

function lockBodyScroll() {
  if (scrollLockCount === 0) {
    previousBodyOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
  }
  scrollLockCount++
}

function unlockBodyScroll() {
  scrollLockCount = Math.max(0, scrollLockCount - 1)
  if (scrollLockCount === 0) {
    document.body.style.overflow = previousBodyOverflow
  }
}

export function useModalFocusTrap(
  isOpen: Ref<boolean>,
  containerRef: Ref<HTMLElement | null>,
  options: UseModalFocusTrapOptions = {},
) {
  const modalId = Symbol('modal')
  const shouldLockScroll = options.lockScroll !== false
  let previouslyFocused: HTMLElement | null = null
  let isActive = false

  const isTopmost = () => activeModalStack[activeModalStack.length - 1] === modalId

  const focusInitialElement = () => {
    const container = containerRef.value
    if (!container) return

    const preferred = options.initialFocusRef?.value
    if (preferred && container.contains(preferred)) {
      preferred.focus()
      return
    }

    const focusables = getFocusableElements(container)
    if (focusables.length > 0) {
      focusables[0]!.focus()
    } else {
      if (!container.hasAttribute('tabindex')) {
        container.setAttribute('tabindex', '-1')
      }
      container.focus()
    }
  }

  const handleKeydown = (e: KeyboardEvent) => {
    if (!isActive || !isTopmost()) return

    if (e.key === 'Escape') {
      if (options.onClose) {
        e.preventDefault()
        e.stopPropagation()
        options.onClose()
      }
      return
    }

    if (e.key === 'Tab') {
      const container = containerRef.value
      if (!container) return

      const focusables = getFocusableElements(container)
      if (focusables.length === 0) {
        e.preventDefault()
        container.focus()
        return
      }

      const first = focusables[0]!
      const last = focusables[focusables.length - 1]!
      const active = document.activeElement as HTMLElement | null

      if (e.shiftKey) {
        if (!active || !container.contains(active) || active === first) {
          e.preventDefault()
          last.focus()
        }
      } else if (!active || !container.contains(active) || active === last) {
        e.preventDefault()
        first.focus()
      }
      return
    }

    options.onKeydown?.(e)
  }

  const activate = () => {
    if (!import.meta.client || isActive) return
    isActive = true
    previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null
    activeModalStack.push(modalId)
    if (shouldLockScroll) lockBodyScroll()
    window.addEventListener('keydown', handleKeydown, true)

    nextTick(() => {
      if (isActive && isTopmost()) {
        focusInitialElement()
      }
    })
  }

  const deactivate = () => {
    if (!import.meta.client || !isActive) return
    isActive = false
    window.removeEventListener('keydown', handleKeydown, true)

    const idx = activeModalStack.lastIndexOf(modalId)
    if (idx !== -1) activeModalStack.splice(idx, 1)
    if (shouldLockScroll) unlockBodyScroll()

    const toRestore = previouslyFocused
    previouslyFocused = null
    if (toRestore && toRestore.isConnected && typeof toRestore.focus === 'function') {
      nextTick(() => {
        if (toRestore.isConnected) {
          toRestore.focus()
        }
      })
    }
  }

  watch(
    isOpen,
    (open) => {
      if (open) activate()
      else deactivate()
    },
    { immediate: true },
  )

  onBeforeUnmount(() => {
    deactivate()
  })
}
