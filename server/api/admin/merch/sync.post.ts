import { requireAdminAuth } from '../../../utils/auth'
import { runMerchSyncJob } from '../../../utils/jobs/adapters/merch'
import type { SyncResult } from '../../../utils/merchSync'
import { invalidateMerchServerCache } from '../../merch.get'

export default defineEventHandler(async (event) => {
  const admin = await requireAdminAuth(event)
  setHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')

  const run = await runMerchSyncJob({
    trigger: 'manual',
    triggeredBy: admin.username || admin.name || admin.id,
  })

  if (run.status === 'busy') {
    throw createError({
      statusCode: 409,
      statusMessage: 'Conflict',
      message: run.summarySv,
      data: { code: 'JOB_BUSY' },
    })
  }

  invalidateMerchServerCache()
  const result = run.data as SyncResult | undefined

  return {
    success: run.status === 'success' || run.status === 'partial',
    partial: run.status === 'partial',
    runId: run.runId,
    count: result?.totalItems ?? 0,
    totalItems: result?.totalItems ?? 0,
    syncedAt: result?.syncedAt ?? run.finishedAt,
    warning: result?.warning,
    error: run.errorMessage ?? result?.error,
  }
})
