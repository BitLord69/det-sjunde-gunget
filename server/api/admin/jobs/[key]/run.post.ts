import { requireAdminAuth } from '../../../../utils/auth'
import { executeScheduledJobByKey } from '../../../../utils/jobs/executeByKey'
import { isValidScheduledJobKey } from '../../../../utils/jobs/registry'

export default defineEventHandler(async (event) => {
  const admin = await requireAdminAuth(event)
  setHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')

  const key = getRouterParam(event, 'key') || ''
  if (!isValidScheduledJobKey(key)) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      message: 'Okänt schemalagt jobb.',
    })
  }

  const run = await executeScheduledJobByKey(key, {
    trigger: 'manual',
    triggeredBy: admin.username || admin.name || admin.id,
  })

  if (run.errorCode === 'COOLDOWN_ACTIVE') {
    const retryAfterSeconds = Math.max(1, Math.ceil((run.retryAfterMs ?? 1000) / 1000))
    setResponseHeader(event, 'Retry-After', retryAfterSeconds)
    throw createError({
      statusCode: 429,
      statusMessage: 'Too Many Requests',
      message: run.summarySv,
      data: {
        code: 'COOLDOWN_ACTIVE',
        retryAfterMs: run.retryAfterMs,
      },
    })
  }

  if (run.status === 'busy') {
    throw createError({
      statusCode: 409,
      statusMessage: 'Conflict',
      message: run.summarySv,
      data: {
        code: 'JOB_BUSY',
      },
    })
  }

  return {
    success: run.status === 'success' || run.status === 'partial' || run.status === 'skipped',
    run: {
      id: run.runId,
      jobKey: run.jobKey,
      trigger: run.trigger,
      status: run.status,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      durationMs: run.durationMs,
      summarySv: run.summarySv,
      counters: run.counters,
      errorCode: run.errorCode,
      errorMessage: run.errorMessage,
    },
  }
})
