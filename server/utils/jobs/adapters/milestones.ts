import type { db as defaultDb } from '../../../db/client'
import {
  evaluateAndDispatchBandMilestones,
  type MilestoneDispatcherFn,
  type MilestoneEvaluationResult,
} from '../../bandMilestones'
import { runScheduledJob } from '../runner'
import type { JobAdapterOutcome, RunScheduledJobResult, ScheduledJobTrigger } from '../types'

export function mapMilestoneResultToOutcome(result: MilestoneEvaluationResult): JobAdapterOutcome {
  const counters = {
    delivered: result.delivered,
    suppressedBaseline: result.suppressedBaseline,
    skippedCount: result.skippedCount,
    failed: result.failed,
    ambiguous: result.ambiguous,
    alreadyRecorded: result.alreadyRecorded,
    evaluatedDate: result.evaluatedDate,
  }

  if (result.skipped) {
    const reason = result.reason || 'Milstolpskontroll hoppades över.'
    const isBusy =
      reason.toLowerCase().includes('pågår redan') ||
      reason.toLowerCase().includes('annan arbetare')
    return {
      status: isBusy ? 'busy' : 'skipped',
      summarySv: reason,
      counters,
      errorCode: isBusy ? 'MILESTONE_LOCK_BUSY' : 'MILESTONES_SKIPPED',
      data: result,
    }
  }

  if (result.ambiguous > 0) {
    return {
      status: 'uncertain',
      summarySv: `Milstolpskontroll klar med ${result.ambiguous} osäker leverans (${result.delivered} levererade, ${result.failed} misslyckade). Kontrollera Discord manuellt.`,
      counters,
      errorCode: 'MILESTONE_AMBIGUOUS_DELIVERY',
      errorMessage: `${result.ambiguous} milstolpsutskick fick osäker leveransstatus och skickas ej om automatiskt.`,
      data: result,
    }
  }

  if (result.failed > 0 && result.delivered === 0) {
    return {
      status: 'failed',
      summarySv: `Milstolpsutskick misslyckades (${result.failed} fel).`,
      counters,
      errorCode: 'MILESTONE_DISPATCH_FAILED',
      errorMessage: `${result.failed} milstolpsutskick avvisades.`,
      data: result,
    }
  }

  if (result.failed > 0 && result.delivered > 0) {
    return {
      status: 'partial',
      summarySv: `Levererade ${result.delivered} milstolpar men ${result.failed} misslyckades.`,
      counters,
      errorCode: 'MILESTONE_DISPATCH_PARTIAL',
      errorMessage: `${result.failed} milstolpsutskick misslyckades.`,
      data: result,
    }
  }

  if (result.suppressedBaseline > 0 && result.delivered === 0) {
    return {
      status: 'success',
      summarySv: `Baslinje initierad: ${result.suppressedBaseline} historiska milstolpar registrerades utan utskick.`,
      counters,
      data: result,
    }
  }

  const summarySv =
    result.delivered > 0
      ? `Utvärderade milstolpar (${result.evaluatedDate}): ${result.delivered} skickade till Discord.`
      : `Inga nya milstolpar att skicka (${result.evaluatedDate}).`

  return {
    status: 'success',
    summarySv,
    counters,
    data: result,
  }
}

export async function runMilestonesJob(options?: {
  trigger?: ScheduledJobTrigger
  triggeredBy?: string | null
  db?: typeof defaultDb
  env?: NodeJS.ProcessEnv
  clock?: () => number
  dispatcher?: MilestoneDispatcherFn
  webhookUrlOverride?: string
  stalePendingLeaseMs?: number
}): Promise<RunScheduledJobResult> {
  const trigger = options?.trigger ?? 'cron'
  return runScheduledJob({
    jobKey: 'evaluate-milestones',
    trigger,
    triggeredBy: options?.triggeredBy,
    db: options?.db,
    env: options?.env,
    clock: options?.clock,
    // Manual runs also respect milestones.enabled inside evaluateAndDispatchBandMilestones
    // so enabling always goes through baseline suppression first.
    ignoreAutoToggle: trigger === 'manual',
    execute: async (ctx) => {
      const result = await evaluateAndDispatchBandMilestones({
        db: ctx.db,
        now: new Date(ctx.nowMs()),
        trigger: 'cron',
        dispatcher: options?.dispatcher,
        webhookUrlOverride: options?.webhookUrlOverride,
        stalePendingLeaseMs: options?.stalePendingLeaseMs,
        signal: ctx.signal,
        assertActive: ctx.assertLeaseActive,
      })
      return mapMilestoneResultToOutcome(result)
    },
  })
}
