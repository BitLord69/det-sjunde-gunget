import { requireAdminAuth } from '../../utils/auth'
import { runDiscordReportsJob } from '../../utils/jobs/adapters/discordReports'

export default defineEventHandler(async (event) => {
  const admin = await requireAdminAuth(event)
  setHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')
  const body = await readBody(event).catch(() => ({}))

  const webhookUrl = typeof body?.webhookUrl === 'string' ? body.webhookUrl.trim() : undefined
  const range = typeof body?.range === 'string' ? body.range.trim() : undefined

  const run = await runDiscordReportsJob({
    trigger: 'manual',
    triggeredBy: admin.username || admin.name || admin.id,
    webhookUrl,
    range,
    forceSend: true,
  })

  if (run.status === 'busy') {
    throw createError({
      statusCode: 409,
      statusMessage: 'Conflict',
      message: run.summarySv,
      data: { code: 'JOB_BUSY' },
    })
  }

  if (run.status !== 'success') {
    throw createError({
      statusCode: run.status === 'uncertain' ? 502 : 400,
      statusMessage: run.errorMessage || run.summarySv || 'Kunde inte skicka statistikrapporten till Discord',
    })
  }

  const data = (run.data && typeof run.data === 'object' ? run.data : {}) as { range?: string }

  return {
    success: true,
    runId: run.runId,
    range: data.range || range,
    message: '✓ Statistikrapport med grafer har publicerats i Discord!',
  }
})
