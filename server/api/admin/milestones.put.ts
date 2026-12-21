import { db } from '../../db/client'
import { requireAdminAuth } from '../../utils/auth'
import {
  evaluateAndDispatchBandMilestones,
  listRecordedMilestones,
  loadMilestoneSnapshot,
  readMilestonesConfig,
  writeMilestonesConfig,
} from '../../utils/bandMilestones'
import {
  buildLocalMilestonePreviews,
  computeMilestoneMetrics,
  normalizeMilestonesConfig,
} from '../../utils/bandMilestonesLogic'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  const current = await readMilestonesConfig(db)
  const next = normalizeMilestonesConfig({
    ...current,
    ...(body && typeof body === 'object' ? body : {}),
    // Preserve baselineInitializedAt from DB unless explicitly preserved
    baselineInitializedAt: current.baselineInitializedAt,
  })

  const saved = await writeMilestonesConfig(next, db)

  // If enabling for the very first time (no baseline yet), immediately seed historical
  // baseline rows as suppressed_baseline so admins see them and no retroactive spam occurs.
  let baselineSeeded = 0
  if (saved.enabled && saved.baselineInitializedAt === null) {
    const evalRes = await evaluateAndDispatchBandMilestones({
      db,
      trigger: 'baseline',
    })
    baselineSeeded = evalRes.baselineSeeded ?? 0
  }

  const [refreshedConfig, snapshot, history] = await Promise.all([
    readMilestonesConfig(db),
    loadMilestoneSnapshot(db),
    listRecordedMilestones(db, 60),
  ])

  const metrics = computeMilestoneMetrics(snapshot)
  const previews = buildLocalMilestonePreviews(refreshedConfig, metrics)

  return {
    success: true,
    baselineSeeded,
    config: refreshedConfig,
    metrics,
    previews,
    history,
  }
})
