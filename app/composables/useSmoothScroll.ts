/**
 * Smooth scrolling composable with a slow-start, accelerating easing curve.
 * Automatically cancels if the user manually scrolls or triggers another jump,
 * and respects `prefers-reduced-motion`.
 */
export function useSmoothScroll() {
  let activeRaf = 0
  let cleanupListeners: (() => void) | null = null
  let activeOnCancel: (() => void) | null = null
  const isScrolling = ref(false)

  // Exact cubic-bezier(0.42, 0, 0.82, 1): gentle start, smooth acceleration, soft settle
  const cubicBezier = (t: number): number => {
    const p1x = 0.42
    const p2x = 0.82
    const sampleX = (u: number) => 3 * (1 - u) ** 2 * u * p1x + 3 * (1 - u) * u ** 2 * p2x + u ** 3
    const sampleDX = (u: number) => 3 * (1 - u) ** 2 * p1x + 6 * (1 - u) * u * (p2x - p1x) + 3 * u ** 2 * (1 - p2x)
    let u = t
    for (let i = 0; i < 6; i++) {
      const dx = sampleDX(u)
      if (Math.abs(dx) < 1e-6) break
      u -= (sampleX(u) - t) / dx
      u = Math.max(0, Math.min(1, u))
    }
    // y1 = 0, y2 = 1 -> 3*(1-u)*u^2*1 + u^3
    return 3 * (1 - u) * u ** 2 + u ** 3
  }

  const cleanup = () => {
    if (activeRaf && import.meta.client) {
      window.cancelAnimationFrame(activeRaf)
    }
    activeRaf = 0
    if (cleanupListeners) {
      cleanupListeners()
      cleanupListeners = null
    }
    isScrolling.value = false
  }

  const cancel = () => {
    const wasScrolling = isScrolling.value || activeRaf !== 0
    const onCancel = activeOnCancel
    activeOnCancel = null
    cleanup()
    if (wasScrolling && onCancel) {
      onCancel()
    }
  }

  const scrollToY = (targetY: number, onComplete?: () => void, onCancel?: () => void) => {
    if (!import.meta.client) return
    // Superseding an in-flight programmatic scroll cleans up silently without triggering onCancel
    activeOnCancel = null
    cleanup()

    const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
    const clampedTarget = Math.max(0, Math.min(maxScroll, targetY))
    const startY = window.scrollY
    const delta = clampedTarget - startY

    if (Math.abs(delta) < 2 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      window.scrollTo(0, clampedTarget)
      onComplete?.()
      return
    }

    const duration = Math.min(1000, Math.max(400, 340 + Math.abs(delta) * 0.20))
    const startTime = performance.now()
    isScrolling.value = true
    activeOnCancel = onCancel ?? null

    const stopOnUserInput = () => cancel()
    const stopOnKey = (e: KeyboardEvent) => {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key)) {
        cancel()
      }
    }

    window.addEventListener('wheel', stopOnUserInput, { passive: true })
    window.addEventListener('touchstart', stopOnUserInput, { passive: true })
    window.addEventListener('keydown', stopOnKey, { passive: true })
    cleanupListeners = () => {
      window.removeEventListener('wheel', stopOnUserInput)
      window.removeEventListener('touchstart', stopOnUserInput)
      window.removeEventListener('keydown', stopOnKey)
    }

    const step = (now: number) => {
      const elapsed = now - startTime
      const progress = Math.min(1, elapsed / duration)
      const eased = cubicBezier(progress)
      window.scrollTo(0, startY + delta * eased)

      if (progress < 1) {
        activeRaf = window.requestAnimationFrame(step)
      } else {
        activeOnCancel = null
        cleanup()
        onComplete?.()
      }
    }

    activeRaf = window.requestAnimationFrame(step)
  }

  const scrollToElement = (id: string, offset = 84, onComplete?: () => void, onCancel?: () => void) => {
    if (!import.meta.client) return
    const el = document.getElementById(id)
    if (!el) return
    const targetY = el.getBoundingClientRect().top + window.scrollY - offset
    scrollToY(targetY, onComplete, onCancel)
  }

  onBeforeUnmount(() => {
    cancel()
  })

  return {
    scrollToY,
    scrollToElement,
    cancel,
    isScrolling: readonly(isScrolling),
  }
}
