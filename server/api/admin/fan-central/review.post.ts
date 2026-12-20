import { db } from '../../../db/client'
import { requireAdminAuth } from '../../../utils/auth'
import {
  ContentNotFoundError,
  reviewFanSubmissionWithMedia,
} from '../../../utils/media/contentTransactions'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  const { id, action } = body
  if (!id || !action) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'ID och åtgärd (action) är obligatoriska fält.',
    })
  }

  if (action !== 'approve' && action !== 'reject' && action !== 'delete') {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: `Okänd åtgärd: ${action}`,
    })
  }

  try {
    await reviewFanSubmissionWithMedia(db, {
      id: String(id),
      action,
      ...(body.rotation !== undefined ? { rotation: parseInt(body.rotation, 10) } : {}),
      ...(body.fastenerType ? { fastenerType: body.fastenerType } : {}),
      ...(body.pinColor ? { pinColor: body.pinColor } : {}),
      ...(body.caption !== undefined ? { caption: body.caption } : {}),
      ...(body.location !== undefined ? { location: body.location } : {}),
      ...(body.takenWhen !== undefined ? { takenWhen: body.takenWhen } : {}),
      ...(body.isMachineFan !== undefined ? { isMachineFan: Boolean(body.isMachineFan) } : {}),
    })
  } catch (err) {
    if (err instanceof ContentNotFoundError) {
      throw createError({
        statusCode: 404,
        statusMessage: 'Not Found',
        message: err.message,
      })
    }
    throw err
  }

  if (action === 'delete') {
    return { success: true, message: 'Bilden raderades permanent.' }
  }
  if (action === 'approve') {
    return { success: true, message: 'Bilden godkändes och är nu publicerad på korktavlan.' }
  }
  return { success: true, message: 'Bilden avvisades.' }
})
