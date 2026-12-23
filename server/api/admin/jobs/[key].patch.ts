import { requireAdminAuth } from '../../../utils/auth'
import { isValidScheduledJobKey, setScheduledJobAutoEnabled } from '../../../utils/jobs/registry'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  setHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')

  const key = getRouterParam(event, 'key') || ''
  if (!isValidScheduledJobKey(key)) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      message: 'Okänt schemalagt jobb.',
    })
  }

  const body = await readBody(event).catch(() => null)
  if (!body || typeof body !== 'object' || typeof (body as { enabled?: unknown }).enabled !== 'boolean') {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'Fältet "enabled" måste vara sant eller falskt.',
    })
  }

  const enabled = (body as { enabled: boolean }).enabled
  const updated = await setScheduledJobAutoEnabled(key, enabled)

  return {
    success: true,
    jobKey: key,
    enabled: updated.enabled,
    baselineSeeded: updated.baselineSeeded,
    baselineDeferred: updated.baselineDeferred,
  }
})
