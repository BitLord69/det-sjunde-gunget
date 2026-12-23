import { eq } from 'drizzle-orm'
import { db as defaultDb } from '../../db/client'
import { siteSettings } from '../../db/schema'
import { readMilestonesConfig, saveMilestonesConfigAndSuppressBaselines } from '../bandMilestones'
import type { ScheduledJobDefinition, ScheduledJobKey } from './types'

export const SETTINGS_KEY_CRON_MERCH_ENABLED = 'cron_sync_merch_enabled'
export const SETTINGS_KEY_CRON_YOUTUBE_STATS_ENABLED = 'cron_sync_youtube_stats_enabled'

/**
 * Authoritative code-defined registry for all five native Vercel Cron jobs (Option A).
 * Fixed whole-hour UTC schedules MUST match `vercel.json` exactly; schedule changes
 * intentionally require redeployment.
 */
export const SCHEDULED_JOBS: readonly ScheduledJobDefinition[] = Object.freeze([
  {
    key: 'sync-merch',
    titleSv: 'Merch-synkronisering',
    descriptionSv: 'Hämtar aktuella produkter, priser och bilder från Spreadshop till webbplatsens katalog.',
    cronPath: '/api/cron/sync-merch',
    cronSchedule: '0 4 * * *',
    utcHour: 4,
    utcMinute: 0,
    scheduleLabelSv: 'Dagligen kl. 04:00 UTC (05:00 vintertid / 06:00 sommartid)',
    timeoutMs: 25_000,
    leaseTtlMs: 90_000,
    supportsAutoToggle: true,
    settingsPath: '/admin/merch',
    settingsLabelSv: 'Öppna Merch',
  },
  {
    key: 'sync-youtube-videos',
    titleSv: 'YouTube-videoimport',
    descriptionSv: 'Kontrollerar bandets YouTube-kanal efter nya videor och publicerar eventuellt till sociala medier.',
    cronPath: '/api/cron/sync-youtube-videos',
    cronSchedule: '0 5 * * *',
    utcHour: 5,
    utcMinute: 0,
    scheduleLabelSv: 'Dagligen kl. 05:00 UTC (06:00 vintertid / 07:00 sommartid)',
    timeoutMs: 30_000,
    leaseTtlMs: 120_000,
    supportsAutoToggle: true,
    settingsPath: '/admin/videos',
    settingsLabelSv: 'Öppna Videor',
  },
  {
    key: 'sync-youtube-stats',
    titleSv: 'YouTube-statistik',
    descriptionSv: 'Uppdaterar visningar, gilla-markeringar, kommentarer och kanalstatistik via YouTube Data API v3 samt rensar utgången 30-dagarsdata.',
    cronPath: '/api/cron/sync-youtube-stats',
    cronSchedule: '0 6 * * *',
    utcHour: 6,
    utcMinute: 0,
    scheduleLabelSv: 'Dagligen kl. 06:00 UTC (07:00 vintertid / 08:00 sommartid)',
    timeoutMs: 35_000,
    leaseTtlMs: 120_000,
    supportsAutoToggle: true,
    settingsPath: '/admin/analytics',
    settingsLabelSv: 'Öppna Statistik',
  },
  {
    key: 'evaluate-milestones',
    titleSv: 'Automatiska milstolpar',
    descriptionSv: 'Utvärderar bandets spelningar, scener, foton och släppjubileer och skickar nya milstolpar till Discord.',
    cronPath: '/api/cron/evaluate-milestones',
    cronSchedule: '0 7 * * *',
    utcHour: 7,
    utcMinute: 0,
    scheduleLabelSv: 'Dagligen kl. 07:00 UTC (08:00 vintertid / 09:00 sommartid)',
    timeoutMs: 30_000,
    leaseTtlMs: 120_000,
    supportsAutoToggle: true,
    settingsPath: '/admin/settings',
    settingsLabelSv: 'Öppna Inställningar',
  },
  {
    key: 'dispatch-reports',
    titleSv: 'Discord-statistikrapport',
    descriptionSv: 'Genererar och skickar daglig statistikrapport med grafbild till bandets Discord-kanal.',
    cronPath: '/api/cron/dispatch-reports',
    cronSchedule: '0 8 * * *',
    utcHour: 8,
    utcMinute: 0,
    scheduleLabelSv: 'Dagligen kl. 08:00 UTC (09:00 vintertid / 10:00 sommartid)',
    timeoutMs: 30_000,
    leaseTtlMs: 120_000,
    supportsAutoToggle: true,
    settingsPath: '/admin/settings',
    settingsLabelSv: 'Öppna Inställningar',
  },
])

export const SCHEDULED_JOB_MAP: Readonly<Record<ScheduledJobKey, ScheduledJobDefinition>> = Object.freeze(
  SCHEDULED_JOBS.reduce(
    (acc, job) => {
      acc[job.key] = job
      return acc
    },
    {} as Record<ScheduledJobKey, ScheduledJobDefinition>,
  ),
)

export function isValidScheduledJobKey(value: string): value is ScheduledJobKey {
  return value in SCHEDULED_JOB_MAP
}

export function getScheduledJobDefinition(key: ScheduledJobKey): ScheduledJobDefinition {
  return SCHEDULED_JOB_MAP[key]
}

async function readSettingValue(dbInstance: typeof defaultDb, key: string): Promise<string | null> {
  const [row] = await dbInstance
    .select({ value: siteSettings.value })
    .from(siteSettings)
    .where(eq(siteSettings.key, key))
    .limit(1)
  return row ? row.value : null
}

async function upsertSettingValue(dbInstance: typeof defaultDb, key: string, value: string): Promise<void> {
  const now = new Date()
  await dbInstance
    .insert(siteSettings)
    .values({ key, value, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: siteSettings.key,
      set: { value, updatedAt: now },
    })
}

/**
 * Reads whether automatic cron execution is enabled for a job,
 * strictly reusing existing domain settings where they already exist.
 */
export async function isScheduledJobAutoEnabled(
  jobKey: ScheduledJobKey,
  dbInstance: typeof defaultDb = defaultDb,
): Promise<boolean> {
  switch (jobKey) {
    case 'sync-merch': {
      const raw = await readSettingValue(dbInstance, SETTINGS_KEY_CRON_MERCH_ENABLED)
      return raw !== 'false'
    }
    case 'sync-youtube-videos': {
      const raw = await readSettingValue(dbInstance, 'youtube_auto_import')
      return raw !== 'false'
    }
    case 'sync-youtube-stats': {
      const raw = await readSettingValue(dbInstance, SETTINGS_KEY_CRON_YOUTUBE_STATS_ENABLED)
      return raw !== 'false'
    }
    case 'dispatch-reports': {
      const raw = await readSettingValue(dbInstance, 'discord_notify_daily_stats')
      return raw !== 'false'
    }
    case 'evaluate-milestones': {
      const config = await readMilestonesConfig(dbInstance)
      return config.enabled
    }
  }
}

/**
 * Updates automatic cron enablement for a job, preserving domain invariants
 * (for milestones, routes through `saveMilestonesConfigAndSuppressBaselines`
 * so enabling never retro-dispatches historical milestones).
 */
export async function setScheduledJobAutoEnabled(
  jobKey: ScheduledJobKey,
  enabled: boolean,
  dbInstance: typeof defaultDb = defaultDb,
): Promise<{ enabled: boolean; baselineSeeded?: number; baselineDeferred?: boolean }> {
  switch (jobKey) {
    case 'sync-merch': {
      await upsertSettingValue(dbInstance, SETTINGS_KEY_CRON_MERCH_ENABLED, enabled ? 'true' : 'false')
      return { enabled }
    }
    case 'sync-youtube-videos': {
      await upsertSettingValue(dbInstance, 'youtube_auto_import', enabled ? 'true' : 'false')
      return { enabled }
    }
    case 'sync-youtube-stats': {
      await upsertSettingValue(dbInstance, SETTINGS_KEY_CRON_YOUTUBE_STATS_ENABLED, enabled ? 'true' : 'false')
      return { enabled }
    }
    case 'dispatch-reports': {
      await upsertSettingValue(dbInstance, 'discord_notify_daily_stats', enabled ? 'true' : 'false')
      return { enabled }
    }
    case 'evaluate-milestones': {
      const saved = await saveMilestonesConfigAndSuppressBaselines({ enabled }, { db: dbInstance })
      return {
        enabled: saved.config.enabled,
        baselineSeeded: saved.baselineSeeded,
        baselineDeferred: saved.baselineDeferred,
      }
    }
  }
}
