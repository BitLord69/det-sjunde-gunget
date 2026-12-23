import { assertCronAuthorized } from '../../utils/jobs/auth'
import { runLegacyDailySyncCompatibility } from '../../utils/jobs/legacyDailySync'

/**
 * Temporary authenticated compatibility route for `/api/cron/daily-sync` during staged cutover.
 * Not scheduled in `vercel.json` (Option A schedules five independent endpoints); delegates every
 * job through the shared execution runner, leases, and daily occurrence deduplication.
 */
export default defineEventHandler(async (event) => {
  assertCronAuthorized(event)

  const summary = await runLegacyDailySyncCompatibility()
  setResponseStatus(event, summary.httpStatus)

  return {
    job: summary.job,
    deprecated: summary.deprecated,
    timestamp: summary.timestamp,
    results: summary.results,
  }
})
