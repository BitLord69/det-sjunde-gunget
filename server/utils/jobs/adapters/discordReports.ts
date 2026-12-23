import { createHash, randomUUID } from 'node:crypto'
import { and, eq, lte, sql } from 'drizzle-orm'
import type { db as defaultDb } from '../../../db/client'
import { scheduledReportDeliveries, siteSettings } from '../../../db/schema'
import { formatStockholmIsoDate } from '../../bandMilestonesLogic'
import { sendDiscordAnalyticsReport, type DiscordWebhookDeliveryStatus } from '../../discord'
import { sanitizeJobErrorMessage } from '../auth'
import { runScheduledJob } from '../runner'
import type { JobAdapterOutcome, RunScheduledJobResult, ScheduledJobTrigger } from '../types'

export const STALE_REPORT_PENDING_LEASE_MS = 5 * 60 * 1000
export const REPORT_TYPE_DISCORD_DAILY_STATS = 'discord_daily_stats'

/**
 * Computes a safe non-reversible destination fingerprint (never persists raw webhook URL/token).
 */
export function computeDestinationFingerprint(webhookUrl: string): string {
  return createHash('sha256').update(webhookUrl.trim()).digest('hex').slice(0, 16)
}

export function buildScheduledReportDeliveryKey(
  schedulePeriodKey: string,
  rangeKey: string,
  destinationFingerprint: string,
): string {
  return `${REPORT_TYPE_DISCORD_DAILY_STATS}:${schedulePeriodKey}:${rangeKey}:${destinationFingerprint}`
}

/**
 * Reconciles abandoned `pending_delivery` claims past the safe lease window into
 * `ambiguous_delivery` so interrupted workers never cause blind duplicate Discord posts.
 */
export async function reconcileStalePendingReportDeliveries(
  dbInstance: typeof defaultDb,
  nowMs: number,
  leaseMs: number = STALE_REPORT_PENDING_LEASE_MS,
): Promise<number> {
  const nowDate = new Date(nowMs)
  const cutoffDate = new Date(nowMs - leaseMs)
  const updated = await dbInstance
    .update(scheduledReportDeliveries)
    .set({
      deliveryStatus: 'ambiguous_delivery',
      statusReason:
        'Arbetaren avbröts under Discord-utskick — kontrollera Discord manuellt (skickas ej om automatiskt)',
      updatedAt: nowDate,
    })
    .where(
      and(
        eq(scheduledReportDeliveries.deliveryStatus, 'pending_delivery'),
        lte(scheduledReportDeliveries.updatedAt, cutoffDate),
      ),
    )
    .returning({ id: scheduledReportDeliveries.id })
  return updated.length
}

export type ReportDispatchFn = (params: {
  webhookUrl: string
  range: string
  forceSend: boolean
  db: typeof defaultDb
  signal?: AbortSignal
}) => Promise<{
  success: boolean
  deliveryStatus?: DiscordWebhookDeliveryStatus
  skipped?: boolean
  reason?: string
  range?: string
  error?: string
}>

export async function runDiscordReportsJob(options?: {
  trigger?: ScheduledJobTrigger
  triggeredBy?: string | null
  webhookUrl?: string
  range?: string
  forceSend?: boolean
  db?: typeof defaultDb
  env?: NodeJS.ProcessEnv
  clock?: () => number
  stalePendingLeaseMs?: number
  dispatchImpl?: ReportDispatchFn
}): Promise<RunScheduledJobResult> {
  const trigger = options?.trigger ?? 'cron'
  const forceSend = options?.forceSend ?? trigger === 'manual'
  const dispatchImpl: ReportDispatchFn =
    options?.dispatchImpl ??
    ((params) =>
      sendDiscordAnalyticsReport({
        webhookUrl: params.webhookUrl,
        range: params.range,
        forceSend: params.forceSend,
        db: params.db,
        signal: params.signal,
      }))

  return runScheduledJob({
    jobKey: 'dispatch-reports',
    trigger,
    triggeredBy: options?.triggeredBy,
    db: options?.db,
    env: options?.env,
    clock: options?.clock,
    ignoreAutoToggle: forceSend,
    extraSecrets: [options?.webhookUrl],
    execute: async (ctx): Promise<JobAdapterOutcome> => {
      const nowMs = ctx.nowMs()
      const nowDate = new Date(nowMs)

      // Read settings to resolve webhook URL and range
      const rows = await ctx.db.select().from(siteSettings)
      const settingsMap: Record<string, string> = {}
      for (const r of rows) {
        settingsMap[r.key] = r.value
      }

      const webhookUrl = (options?.webhookUrl || settingsMap.discord_webhook_url || '').trim()
      const targetRange = (options?.range || settingsMap.discord_stats_range || '7d').trim() || '7d'

      if (!webhookUrl) {
        if (!forceSend) {
          return {
            status: 'skipped',
            summarySv: 'Ingen Discord Webhook URL är konfigurerad — utskick hoppades över.',
            counters: { range: targetRange, delivered: false },
            errorCode: 'MISSING_WEBHOOK_URL',
            data: { success: true, skipped: true, range: targetRange },
          }
        }
        return {
          status: 'failed',
          summarySv: 'Ingen Discord Webhook URL angiven. Fyll i fältet under Inställningar först.',
          counters: { range: targetRange, delivered: false },
          errorCode: 'MISSING_WEBHOOK_URL',
          errorMessage: 'Ingen Discord Webhook URL angiven. Fyll i fältet under Inställningar först.',
          data: { success: false, range: targetRange },
        }
      }

      // Intentional manual sends bypass scheduled daily deduplication so admins can resend anytime
      if (forceSend) {
        await ctx.assertLeaseActive()
        const res = await dispatchImpl({
          webhookUrl,
          range: targetRange,
          forceSend: true,
          db: ctx.db,
          signal: ctx.signal,
        })

        if (res.success) {
          return {
            status: 'success',
            summarySv: `Statistikrapport (${targetRange}) skickades manuellt till Discord.`,
            counters: { range: targetRange, delivered: true, manual: true },
            data: res,
          }
        }

        if (res.deliveryStatus === 'ambiguous_delivery') {
          return {
            status: 'uncertain',
            summarySv: 'Manuellt Discord-utskick fick osäker leveransstatus — kontrollera Discord innan nytt försök.',
            counters: { range: targetRange, delivered: false, manual: true },
            errorCode: 'AMBIGUOUS_DELIVERY',
            errorMessage: res.error || 'Osäker leveransstatus mot Discord.',
            data: res,
          }
        }

        return {
          status: 'failed',
          summarySv: 'Kunde inte skicka statistikrapporten till Discord.',
          counters: { range: targetRange, delivered: false, manual: true },
          errorCode: 'DISCORD_SEND_FAILED',
          errorMessage: res.error || 'Kunde inte skicka statistikrapporten till Discord.',
          data: res,
        }
      }

      // Scheduled (cron) path: reconcile stale pending claims first
      await reconcileStalePendingReportDeliveries(
        ctx.db,
        nowMs,
        options?.stalePendingLeaseMs ?? STALE_REPORT_PENDING_LEASE_MS,
      )

      const stockholmDate = formatStockholmIsoDate(nowDate) || nowDate.toISOString().slice(0, 10)
      const destinationFingerprint = computeDestinationFingerprint(webhookUrl)
      const deliveryKey = buildScheduledReportDeliveryKey(stockholmDate, targetRange, destinationFingerprint)

      // Atomically claim the scheduled delivery slot inside an ownership-fenced write transaction
      const claimOutcome = await ctx.runOwnedMutation(async (tx): Promise<
        | { claimed: true }
        | { claimed: false; outcome: JobAdapterOutcome }
      > => {
        const inserted = await tx
          .insert(scheduledReportDeliveries)
          .values({
            id: randomUUID(),
            deliveryKey,
            jobKey: 'dispatch-reports',
            reportType: REPORT_TYPE_DISCORD_DAILY_STATS,
            schedulePeriodKey: stockholmDate,
            rangeKey: targetRange,
            destinationFingerprint,
            deliveryStatus: 'pending_delivery',
            statusReason: 'Utskick pågår',
            attemptCount: 1,
            lastAttemptedAt: nowDate,
            deliveredAt: null,
            runId: ctx.runId,
            createdAt: nowDate,
            updatedAt: nowDate,
          })
          .onConflictDoNothing({ target: scheduledReportDeliveries.deliveryKey })
          .returning({ id: scheduledReportDeliveries.id })

        if (inserted.length > 0) {
          return { claimed: true }
        }

        const [existing] = await tx
          .select()
          .from(scheduledReportDeliveries)
          .where(eq(scheduledReportDeliveries.deliveryKey, deliveryKey))
          .limit(1)

        if (!existing) {
          return {
            claimed: false,
            outcome: {
              status: 'failed',
              summarySv: 'Kunde inte reservera leveransnyckel för Discord-rapporten.',
              errorCode: 'CLAIM_MISSING',
              errorMessage: 'Leveransrad saknades efter konflikt.',
            },
          }
        }

        if (existing.deliveryStatus === 'delivered') {
          return {
            claimed: false,
            outcome: {
              status: 'skipped',
              summarySv: `Dagens Discord-statistikrapport (${stockholmDate}, ${targetRange}) är redan skickad.`,
              counters: { period: stockholmDate, range: targetRange, delivered: true, duplicatePrevented: true },
              errorCode: 'ALREADY_DELIVERED',
              data: { success: true, skipped: true, range: targetRange, deliveryKey },
            },
          }
        }

        if (existing.deliveryStatus === 'ambiguous_delivery') {
          return {
            claimed: false,
            outcome: {
              status: 'uncertain',
              summarySv: `Dagens Discord-statistikrapport (${stockholmDate}) har osäker leveransstatus och skickas inte om automatiskt — kontrollera Discord manuellt.`,
              counters: { period: stockholmDate, range: targetRange, quarantined: true },
              errorCode: 'AMBIGUOUS_DELIVERY_QUARANTINED',
              errorMessage: existing.statusReason || 'Tidigare utskick fick osäker leveransstatus.',
              data: { success: false, quarantined: true, range: targetRange, deliveryKey },
            },
          }
        }

        if (existing.deliveryStatus === 'pending_delivery') {
          return {
            claimed: false,
            outcome: {
              status: 'busy',
              summarySv: 'En schemalagd Discord-statistikrapport håller redan på att skickas.',
              counters: { period: stockholmDate, range: targetRange },
              errorCode: 'DELIVERY_IN_PROGRESS',
            },
          }
        }

        // Only a definitively failed row may be atomically reclaimed for retry
        const reclaimed = await tx
          .update(scheduledReportDeliveries)
          .set({
            deliveryStatus: 'pending_delivery',
            statusReason: 'Försöker skicka igen efter tidigare avvisat försök',
            attemptCount: sql`${scheduledReportDeliveries.attemptCount} + 1`,
            lastAttemptedAt: nowDate,
            runId: ctx.runId,
            updatedAt: nowDate,
          })
          .where(
            and(
              eq(scheduledReportDeliveries.deliveryKey, deliveryKey),
              eq(scheduledReportDeliveries.deliveryStatus, 'failed'),
            ),
          )
          .returning({ id: scheduledReportDeliveries.id })

        if (reclaimed.length === 0) {
          return {
            claimed: false,
            outcome: {
              status: 'busy',
              summarySv: 'En annan arbetare hanterar redan dagens Discord-statistikrapport.',
              errorCode: 'DELIVERY_CONFLICT',
            },
          }
        }

        return { claimed: true }
      })

      if (!claimOutcome.claimed) {
        return claimOutcome.outcome
      }

      // Verify lease ownership right before external Discord webhook call
      await ctx.assertLeaseActive()

      // Now dispatch to Discord while holding the durable `pending_delivery` claim
      let res: Awaited<ReturnType<ReportDispatchFn>>
      try {
        res = await dispatchImpl({
          webhookUrl,
          range: targetRange,
          forceSend: false,
          db: ctx.db,
          signal: ctx.signal,
        })
      } catch (err: unknown) {
        const reason = sanitizeJobErrorMessage(err, [webhookUrl])
        const finishDate = new Date(ctx.nowMs())
        await ctx.db
          .update(scheduledReportDeliveries)
          .set({
            deliveryStatus: 'ambiguous_delivery',
            statusReason: `Oväntat fel under Discord-utskick (${reason.slice(0, 160)}) — skickas ej om automatiskt`,
            updatedAt: finishDate,
          })
          .where(
            and(
              eq(scheduledReportDeliveries.deliveryKey, deliveryKey),
              eq(scheduledReportDeliveries.runId, ctx.runId),
              eq(scheduledReportDeliveries.deliveryStatus, 'pending_delivery'),
            ),
          )
        return {
          status: 'uncertain',
          summarySv: 'Oväntat fel under Discord-utskick — leveransstatus osäker (skickas ej om automatiskt).',
          counters: { period: stockholmDate, range: targetRange, delivered: false },
          errorCode: 'AMBIGUOUS_DELIVERY',
          errorMessage: reason,
        }
      }

      const finishDate = new Date(ctx.nowMs())

      if (res.success && !res.skipped) {
        await ctx.runOwnedMutation(async (tx) => {
          await tx
            .update(scheduledReportDeliveries)
            .set({
              deliveryStatus: 'delivered',
              statusReason: 'Levererad till Discord',
              deliveredAt: finishDate,
              updatedAt: finishDate,
            })
            .where(
              and(
                eq(scheduledReportDeliveries.deliveryKey, deliveryKey),
                eq(scheduledReportDeliveries.runId, ctx.runId),
                eq(scheduledReportDeliveries.deliveryStatus, 'pending_delivery'),
              ),
            )
        })

        return {
          status: 'success',
          summarySv: `Daglig Discord-statistikrapport (${stockholmDate}, ${targetRange}) skickades.`,
          counters: { period: stockholmDate, range: targetRange, delivered: true },
          data: { ...res, deliveryKey },
        }
      }

      const finalDeliveryStatus: DiscordWebhookDeliveryStatus =
        res.deliveryStatus === 'failed' ? 'failed' : 'ambiguous_delivery'
      const safeReason = sanitizeJobErrorMessage(
        res.error || res.reason || 'Okänt utfall vid Discord-utskick',
        [webhookUrl],
      )

      await ctx.runOwnedMutation(async (tx) => {
        await tx
          .update(scheduledReportDeliveries)
          .set({
            deliveryStatus: finalDeliveryStatus,
            statusReason: safeReason,
            updatedAt: finishDate,
          })
          .where(
            and(
              eq(scheduledReportDeliveries.deliveryKey, deliveryKey),
              eq(scheduledReportDeliveries.runId, ctx.runId),
              eq(scheduledReportDeliveries.deliveryStatus, 'pending_delivery'),
            ),
          )
      })

      if (finalDeliveryStatus === 'ambiguous_delivery') {
        return {
          status: 'uncertain',
          summarySv: `Discord-statistikrapporten (${stockholmDate}) fick osäker leveransstatus — skickas ej om automatiskt.`,
          counters: { period: stockholmDate, range: targetRange, delivered: false, quarantined: true },
          errorCode: 'AMBIGUOUS_DELIVERY',
          errorMessage: res.error || 'Osäker leveransstatus mot Discord.',
          data: { ...res, deliveryKey },
        }
      }

      return {
        status: 'failed',
        summarySv: `Discord avvisade statistikrapporten (${stockholmDate}).`,
        counters: { period: stockholmDate, range: targetRange, delivered: false },
        errorCode: 'DISCORD_SEND_FAILED',
        errorMessage: res.error || 'Discord avvisade anropet.',
        data: { ...res, deliveryKey },
      }
    },
  })
}
