import { createStockholmDateWatcher, type StockholmDateWatcher } from '~/utils/stockholmDateRollover'

let sharedWatcher: StockholmDateWatcher | null = null

/**
 * Provides a hydration-safe Europe/Stockholm calendar date string ('YYYY-MM-DD')
 * shared between SSR and client hydration, and automatically updates across
 * Stockholm midnight, Swedish DST transitions, and browser sleep / background-tab
 * suspension using a single shared lifecycle-managed watcher.
 */
export function useStockholmToday() {
  const today = useState<string>('gunget-today-stockholm', () =>
    formatCalendarIsoDate(new Date(), DEFAULT_TIMELINE_TIMEZONE),
  )

  if (import.meta.client && getCurrentInstance()) {
    let acquired = false

    onMounted(() => {
      if (!sharedWatcher) {
        sharedWatcher = createStockholmDateWatcher({
          onDateChange: (nextIso) => {
            today.value = nextIso
          },
        })
      }
      sharedWatcher.acquire()
      acquired = true
      // Sync immediately after hydration if Stockholm date crossed midnight between SSR and mount
      const currentIso = formatCalendarIsoDate(new Date(), DEFAULT_TIMELINE_TIMEZONE)
      if (currentIso && currentIso !== today.value) {
        today.value = currentIso
      }
    })

    onBeforeUnmount(() => {
      if (acquired && sharedWatcher) {
        sharedWatcher.release()
        acquired = false
      }
    })
  }

  return today
}
