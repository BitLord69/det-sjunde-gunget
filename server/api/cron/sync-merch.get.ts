import { assertCronAuthorized } from '../../utils/jobs/auth'
import { runMerchSyncJob } from '../../utils/jobs/adapters/merch'
import { getCronResponseStatusCode } from '../../utils/jobs/runner'

export default defineEventHandler(async (event) => {
  assertCronAuthorized(event)

  const run = await runMerchSyncJob({
    trigger: 'cron',
    triggeredBy: 'vercel-cron',
  })

  setResponseStatus(event, getCronResponseStatusCode(run))

  return {
    job: run.jobKey,
    runId: run.runId,
    status: run.status,
    durationMs: run.durationMs,
    summarySv: run.summarySv,
    counters: run.counters,
    errorCode: run.errorCode,
    errorMessage: run.errorMessage,
    timestamp: new Date(run.finishedAt).toISOString(),
  }
})
