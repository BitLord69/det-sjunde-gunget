import type { db as defaultDb } from '../../db/client'

export type ScheduledJobKey =
  | 'sync-merch'
  | 'sync-youtube-videos'
  | 'sync-youtube-stats'
  | 'dispatch-reports'
  | 'evaluate-milestones'

export type ScheduledJobTrigger = 'cron' | 'manual' | 'public_fallback'

export type ScheduledJobStatus =
  | 'running'
  | 'success'
  | 'partial'
  | 'skipped'
  | 'busy'
  | 'failed'
  | 'timeout'
  | 'uncertain'
  | 'abandoned'

export interface ScheduledJobDefinition {
  key: ScheduledJobKey
  titleSv: string
  descriptionSv: string
  cronPath: string
  /** Fixed Vercel Cron expression maintained in vercel.json (UTC). */
  cronSchedule: string
  /** Fixed daily UTC hour (0-23) matching vercel.json. */
  utcHour: number
  /** Fixed daily UTC minute (0-59) matching vercel.json. */
  utcMinute: number
  /** Human-readable Swedish schedule description (read-only in admin UI). */
  scheduleLabelSv: string
  /** Execution time budget in milliseconds before AbortController cancels I/O. */
  timeoutMs: number
  /** Distributed lease TTL in milliseconds. */
  leaseTtlMs: number
  /** Whether automatic cron execution can be toggled from admin UI. */
  supportsAutoToggle: boolean
  /** Optional deep link to the domain's existing admin settings/management page. */
  settingsPath: string
  settingsLabelSv: string
}

export interface JobExecutionContext {
  db: typeof defaultDb
  runId: string
  leaseOwnerId: string
  jobKey: ScheduledJobKey
  trigger: ScheduledJobTrigger
  triggeredBy: string | null
  signal: AbortSignal
  nowMs: () => number
  env: NodeJS.ProcessEnv
  /**
   * Verifies that this run has not been cancelled (`signal.aborted`) and still holds
   * an active, unexpired lease in `scheduled_job_locks`. Throws `JobOwnershipLostError` otherwise.
   */
  assertLeaseActive: () => Promise<void>
  /**
   * Executes a database mutation inside an atomic write transaction whose first statement
   * acquires SQLite's write lock by verifying active, unexpired lease ownership in
   * `scheduled_job_locks`. Throws `JobOwnershipLostError` and rolls back if aborted or taken over.
   */
  runOwnedMutation: <T>(work: (tx: typeof defaultDb) => Promise<T>) => Promise<T>
}

export interface JobAdapterOutcome {
  status: Exclude<ScheduledJobStatus, 'running' | 'abandoned'>
  summarySv: string
  counters?: Record<string, number | string | boolean | null>
  errorCode?: string | null
  errorMessage?: string | null
  retryAfterMs?: number
  /** Optional explicit occurrence state override (e.g. 'completed' for skipped-collection retention cleanup). */
  occurrenceOutcome?: 'completed' | 'failed' | 'uncertain'
  /** Optional domain payload returned to callers (cron/admin/public). */
  data?: unknown
}

export interface ScheduledJobRunRecord {
  id: string
  jobKey: ScheduledJobKey
  trigger: ScheduledJobTrigger
  triggeredBy: string | null
  status: ScheduledJobStatus
  startedAt: number
  finishedAt: number | null
  durationMs: number | null
  summarySv: string | null
  counters: Record<string, number | string | boolean | null> | null
  errorCode: string | null
  errorMessage: string | null
}

export interface RunScheduledJobResult {
  runId: string
  jobKey: ScheduledJobKey
  trigger: ScheduledJobTrigger
  status: ScheduledJobStatus
  startedAt: number
  finishedAt: number
  durationMs: number
  summarySv: string
  counters: Record<string, number | string | boolean | null> | null
  errorCode: string | null
  errorMessage: string | null
  retryAfterMs?: number
  data?: unknown
}
