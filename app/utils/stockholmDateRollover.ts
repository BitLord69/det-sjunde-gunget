import { DEFAULT_TIMELINE_TIMEZONE, formatCalendarIsoDate } from './timelineGroups'

const MIN_ROLLOVER_DELAY_MS = 1_000
const MAX_ROLLOVER_SEARCH_WINDOW_MS = 26 * 60 * 60 * 1000 // Covers 25h DST fall-back days safely
const ROLLOVER_SAFETY_BUFFER_MS = 250

/**
 * Computes the exact milliseconds until the next calendar-day rollover in
 * `timeZone` (default `Europe/Stockholm`), accurately handling standard 24h days,
 * 23h spring-forward DST days, 25h fall-back DST days, and month/year boundaries.
 */
export function msUntilNextStockholmMidnight(
  nowMs: number,
  timeZone: string = DEFAULT_TIMELINE_TIMEZONE,
): number {
  const todayIso = formatCalendarIsoDate(nowMs, timeZone)
  if (!todayIso) {
    return 60 * 60 * 1000
  }

  let lo = nowMs
  let hi = nowMs + MAX_ROLLOVER_SEARCH_WINDOW_MS

  // Binary search to ~1s precision (takes ~18 iterations using cached Intl.DateTimeFormat)
  while (hi - lo > 1000) {
    const mid = Math.floor((lo + hi) / 2)
    if (formatCalendarIsoDate(mid, timeZone) === todayIso) {
      lo = mid
    } else {
      hi = mid
    }
  }

  const delay = hi - nowMs + ROLLOVER_SAFETY_BUFFER_MS
  return Math.max(MIN_ROLLOVER_DELAY_MS, Math.min(delay, MAX_ROLLOVER_SEARCH_WINDOW_MS))
}

export interface StockholmDateWatcherDeps {
  clock?: () => number
  timeZone?: string
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void
  onDateChange: (nextIsoDate: string) => void
  addVisibilityListener?: (fn: () => void) => () => void
}

export interface StockholmDateWatcher {
  acquire: () => void
  release: () => void
  checkNow: () => string
  getSubscriberCount: () => number
  hasActiveTimer: () => boolean
}

/**
 * Shared, reference-counted Stockholm calendar date watcher.
 * Multiple components share a single midnight timeout and a single visibility/focus
 * listener, avoiding per-card timers while recovering immediately after browser sleep,
 * background-tab suspension, or DST transitions.
 */
export function createStockholmDateWatcher(deps: StockholmDateWatcherDeps): StockholmDateWatcher {
  const clock = deps.clock ?? (() => Date.now())
  const timeZone = deps.timeZone ?? DEFAULT_TIMELINE_TIMEZONE
  const setTimeoutFn = deps.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimeoutFn = deps.clearTimeoutFn ?? ((id) => clearTimeout(id))

  let subscribers = 0
  let timerId: ReturnType<typeof setTimeout> | null = null
  let cleanupListeners: (() => void) | null = null
  let lastKnownDate = formatCalendarIsoDate(clock(), timeZone)

  const clearScheduledTimer = () => {
    if (timerId !== null) {
      clearTimeoutFn(timerId)
      timerId = null
    }
  }

  const checkNow = (): string => {
    const current = formatCalendarIsoDate(clock(), timeZone)
    if (current && current !== lastKnownDate) {
      lastKnownDate = current
      deps.onDateChange(current)
    }
    return current
  }

  const scheduleNextMidnight = () => {
    clearScheduledTimer()
    if (subscribers <= 0) return
    const delay = msUntilNextStockholmMidnight(clock(), timeZone)
    timerId = setTimeoutFn(() => {
      timerId = null
      checkNow()
      scheduleNextMidnight()
    }, delay)
  }

  const handleWake = () => {
    checkNow()
    scheduleNextMidnight()
  }

  const attachDefaultListeners = (): (() => void) => {
    if (deps.addVisibilityListener) {
      return deps.addVisibilityListener(handleWake)
    }
    const onVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        handleWake()
      }
    }
    const onFocus = () => {
      handleWake()
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility)
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onFocus)
    }
    return () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onFocus)
      }
    }
  }

  return {
    acquire() {
      subscribers += 1
      if (subscribers === 1) {
        cleanupListeners = attachDefaultListeners()
        checkNow()
        scheduleNextMidnight()
      }
    },
    release() {
      if (subscribers <= 0) return
      subscribers -= 1
      if (subscribers === 0) {
        clearScheduledTimer()
        if (cleanupListeners) {
          cleanupListeners()
          cleanupListeners = null
        }
      }
    },
    checkNow,
    getSubscriberCount: () => subscribers,
    hasActiveTimer: () => timerId !== null,
  }
}
