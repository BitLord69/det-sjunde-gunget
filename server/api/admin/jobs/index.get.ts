import { desc, eq, gte, and, inArray } from 'drizzle-orm'
import { db } from '../../../db/client'
import { scheduledJobRuns } from '../../../db/schema'
import { requireAdminAuth } from '../../../utils/auth'
import { isScheduledJobAutoEnabled, isValidScheduledJobKey, SCHEDULED_JOBS } from '../../../utils/jobs/registry'
import { formatFixedDailyStockholmSchedule } from '../../../utils/jobs/scheduleTime'
import {
  getActiveScheduledJobLocks,
  listScheduledJobRuns,
  mapRunRowToRecord,
  reconcileAbandonedRuns,
} from '../../../utils/jobs/runner'
import type { ScheduledJobKey, ScheduledJobStatus } from '../../../utils/jobs/types'

const ATTENTION_STATUSES: ScheduledJobStatus[] = ['failed', 'timeout', 'uncertain', 'abandoned', 'partial']
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  setHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')

  const nowMs = Date.now()
  await reconcileAbandonedRuns(db, nowMs).catch(() => {})

  const query = getQuery(event)
  const filterKeyRaw = typeof query.jobKey === 'string' ? query.jobKey.trim() : ''
  const filterJobKey: ScheduledJobKey | undefined =
    filterKeyRaw && isValidScheduledJobKey(filterKeyRaw) ? filterKeyRaw : undefined
  const limitRaw = Number(query.limit ?? 40)
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(100, Math.floor(limitRaw))) : 40

  const [activeLocks, history, recentAttentionRows] = await Promise.all([
    getActiveScheduledJobLocks(db, nowMs),
    listScheduledJobRuns({ db, jobKey: filterJobKey, limit }),
    db
      .select({
        jobKey: scheduledJobRuns.jobKey,
        status: scheduledJobRuns.status,
      })
      .from(scheduledJobRuns)
      .where(
        and(
          gte(scheduledJobRuns.startedAt, new Date(nowMs - SEVEN_DAYS_MS)),
          inArray(scheduledJobRuns.status, ATTENTION_STATUSES),
        ),
      ),
  ])

  const attentionCountByJob = new Map<string, number>()
  for (const row of recentAttentionRows) {
    attentionCountByJob.set(row.jobKey, (attentionCountByJob.get(row.jobKey) ?? 0) + 1)
  }

  const jobs = await Promise.all(
    SCHEDULED_JOBS.map(async (def) => {
      const [autoEnabled, latestRows] = await Promise.all([
        isScheduledJobAutoEnabled(def.key, db),
        db
          .select()
          .from(scheduledJobRuns)
          .where(eq(scheduledJobRuns.jobKey, def.key))
          .orderBy(desc(scheduledJobRuns.startedAt))
          .limit(1),
      ])

      const latestRun = latestRows[0] ? mapRunRowToRecord(latestRows[0]) : null
      const activeLock = activeLocks.get(def.key) ?? null
      const isRunning = Boolean(activeLock || latestRun?.status === 'running')
      const recentAttentionCount = attentionCountByJob.get(def.key) ?? 0
      const needsAttention = Boolean(
        latestRun && ATTENTION_STATUSES.includes(latestRun.status),
      )

      const scheduleInfo = formatFixedDailyStockholmSchedule(
        def.utcHour,
        def.utcMinute,
        new Date(nowMs),
      )

      return {
        key: def.key,
        titleSv: def.titleSv,
        descriptionSv: def.descriptionSv,
        cronPath: def.cronPath,
        cronSchedule: def.cronSchedule,
        scheduleLabelSv: scheduleInfo.labelSv,
        scheduleInfo,
        timeoutMs: def.timeoutMs,
        supportsAutoToggle: def.supportsAutoToggle,
        autoEnabled,
        isRunning,
        activeLock: activeLock
          ? {
              trigger: activeLock.trigger,
              acquiredAt: activeLock.acquiredAt,
              expiresAt: activeLock.expiresAt,
            }
          : null,
        latestRun,
        recentAttentionCount,
        needsAttention,
        settingsPath: def.settingsPath,
        settingsLabelSv: def.settingsLabelSv,
      }
    }),
  )

  return {
    generatedAt: nowMs,
    scheduleMode: 'vercel_native_fixed',
    summary: {
      totalJobs: jobs.length,
      enabledJobs: jobs.filter((j) => j.autoEnabled).length,
      runningJobs: jobs.filter((j) => j.isRunning).length,
      attentionJobs: jobs.filter((j) => j.needsAttention).length,
    },
    jobs,
    history,
  }
})
