import { SCHEDULED_JOBS } from './registry'

export type CronCutoverStage = 'stage1_legacy' | 'stage2_native_option_a'

export interface VercelCronEntry {
  path: string
  schedule: string
}

export interface VercelCronValidationResult {
  valid: boolean
  stage: CronCutoverStage | 'invalid'
  errors: string[]
}

export const STAGE1_LEGACY_CRON: Readonly<VercelCronEntry> = Object.freeze({
  path: '/api/cron/daily-sync',
  schedule: '0 4 * * *',
})

/**
 * Strictly validates `vercel.json` cron configuration against the two permitted
 * cutover states and rejects mixed, partial, duplicated, or unintended schedules:
 * - `stage1_legacy`: exactly the single `/api/cron/daily-sync` (`0 4 * * *`) entry.
 * - `stage2_native_option_a`: exactly the five independent Option A endpoints matching `SCHEDULED_JOBS`.
 */
export function validateVercelCronConfig(rawConfig: unknown): VercelCronValidationResult {
  const errors: string[] = []
  if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
    return { valid: false, stage: 'invalid', errors: ['vercel.json must be a JSON object'] }
  }

  const crons = (rawConfig as { crons?: unknown }).crons
  if (!Array.isArray(crons) || crons.length === 0) {
    return { valid: false, stage: 'invalid', errors: ['vercel.json crons must be a non-empty array'] }
  }

  const entries: VercelCronEntry[] = []
  const seenPaths = new Set<string>()
  for (let i = 0; i < crons.length; i++) {
    const entry = crons[i]
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof (entry as { path?: unknown }).path !== 'string' ||
      typeof (entry as { schedule?: unknown }).schedule !== 'string'
    ) {
      errors.push(`Invalid cron entry at index ${i}`)
      continue
    }
    const path = (entry as { path: string }).path.trim()
    const schedule = (entry as { schedule: string }).schedule.trim()
    if (seenPaths.has(path)) {
      errors.push(`Duplicate cron path: ${path}`)
    }
    seenPaths.add(path)
    entries.push({ path, schedule })
  }

  if (errors.length > 0) {
    return { valid: false, stage: 'invalid', errors }
  }

  const hasLegacy = seenPaths.has(STAGE1_LEGACY_CRON.path)
  const expectedOptionAPaths = new Set(SCHEDULED_JOBS.map((j) => j.cronPath))
  const hasAnyOptionA = entries.some((e) => expectedOptionAPaths.has(e.path))

  // Strictly reject mixed legacy + native schedules
  if (hasLegacy && hasAnyOptionA) {
    return {
      valid: false,
      stage: 'invalid',
      errors: ['Mixed legacy (/api/cron/daily-sync) and individual Option A schedules are forbidden'],
    }
  }

  // Stage 1: single legacy schedule only
  if (hasLegacy) {
    if (entries.length !== 1) {
      return {
        valid: false,
        stage: 'invalid',
        errors: [`Stage 1 must contain exactly 1 legacy cron entry, found ${entries.length}`],
      }
    }
    const only = entries[0]!
    if (only.path !== STAGE1_LEGACY_CRON.path || only.schedule !== STAGE1_LEGACY_CRON.schedule) {
      return {
        valid: false,
        stage: 'invalid',
        errors: [`Stage 1 entry must be ${STAGE1_LEGACY_CRON.path} @ ${STAGE1_LEGACY_CRON.schedule}`],
      }
    }
    return { valid: true, stage: 'stage1_legacy', errors: [] }
  }

  // Stage 2: exact 5 native Option A entries matching SCHEDULED_JOBS
  if (entries.length !== SCHEDULED_JOBS.length) {
    return {
      valid: false,
      stage: 'invalid',
      errors: [`Stage 2 Option A requires exactly ${SCHEDULED_JOBS.length} cron entries, found ${entries.length}`],
    }
  }

  for (let i = 0; i < SCHEDULED_JOBS.length; i++) {
    const expected = SCHEDULED_JOBS[i]!
    const actual = entries[i]!
    if (actual.path !== expected.cronPath || actual.schedule !== expected.cronSchedule) {
      errors.push(
        `Cron entry ${i} mismatch: expected ${expected.cronPath} @ ${expected.cronSchedule}, got ${actual.path} @ ${actual.schedule}`,
      )
    }
  }

  if (errors.length > 0) {
    return { valid: false, stage: 'invalid', errors }
  }

  return { valid: true, stage: 'stage2_native_option_a', errors: [] }
}
