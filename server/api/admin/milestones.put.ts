import { db } from '../../db/client'
import { requireAdminAuth } from '../../utils/auth'
import {
  listRecordedMilestones,
  loadMilestoneSnapshot,
  saveMilestonesConfigAndSuppressBaselines,
} from '../../utils/bandMilestones'
import {
  buildLocalMilestonePreviews,
  computeMilestoneMetrics,
} from '../../utils/bandMilestonesLogic'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  // Suppress historical baselines BEFORE persisting active/baselined config;
  // if another worker holds the lock, newly enabled categories remain marked
  // unbaselined (`categoryBaselines[cat] = null`) so cron suppresses them safely.
  const { config: refreshedConfig, baselineSeeded, baselineDeferred } =
    await saveMilestonesConfigAndSuppressBaselines(body, { db })

  const [snapshot, history] = await Promise.all([
    loadMilestoneSnapshot(db),
    listRecordedMilestones(db, 60),
  ])

  const metrics = computeMilestoneMetrics(snapshot)
  const previews = buildLocalMilestonePreviews(refreshedConfig, metrics)

  return {
    success: true,
    baselineSeeded,
    baselineDeferred,
    config: refreshedConfig,
    metrics,
    previews,
    history,
  }
})
