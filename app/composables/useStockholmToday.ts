/**
 * Provides a hydration-safe Europe/Stockholm calendar date string ('YYYY-MM-DD')
 * shared between SSR and client hydration so new-release indicators never flicker
 * or mismatch across midnight or visitor timezones.
 */
export function useStockholmToday() {
  return useState<string>('gunget-today-stockholm', () =>
    formatCalendarIsoDate(new Date(), DEFAULT_TIMELINE_TIMEZONE),
  )
}
