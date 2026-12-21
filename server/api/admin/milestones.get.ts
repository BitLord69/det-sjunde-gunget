import { eq } from 'drizzle-orm'
import { db } from '../../db/client'
import { siteSettings } from '../../db/schema'
import { requireAdminAuth } from '../../utils/auth'
import {
  listRecordedMilestones,
  loadMilestoneSnapshot,
  readMilestonesConfig,
} from '../../utils/bandMilestones'
import {
  buildLocalMilestonePreviews,
  computeMilestoneMetrics,
} from '../../utils/bandMilestonesLogic'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)

  const [config, snapshot, history, webhookRow] = await Promise.all([
    readMilestonesConfig(db),
    loadMilestoneSnapshot(db),
    listRecordedMilestones(db, 60),
    db
      .select({ value: siteSettings.value })
      .from(siteSettings)
      .where(eq(siteSettings.key, 'discord_webhook_url'))
      .limit(1),
  ])

  const metrics = computeMilestoneMetrics(snapshot)
  const previews = buildLocalMilestonePreviews(config, metrics)
  const hasDiscordWebhook = Boolean((webhookRow[0]?.value || '').trim())

  // Never expose discord_webhook_url or secrets here
  return {
    config,
    metrics,
    stockholmToday: snapshot.stockholmToday,
    hasDiscordWebhook,
    previews,
    history,
  }
})
