import { db } from '../../../db/client'
import { requireAdminAuth } from '../../../utils/auth'
import { banEmailAndRejectSubmissionsWithMedia } from '../../../utils/media/contentTransactions'

export default defineEventHandler(async (event) => {
  const admin = await requireAdminAuth(event)
  const body = await readBody(event)

  const email = body.email ? body.email.toString().trim().toLowerCase() : ''
  if (!email || !email.includes('@')) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'Giltig e-postadress krävs för att spärra.',
    })
  }

  const reason = body.reason || 'Regelbrott / olämpligt innehåll'
  const bannedBy = admin.name || admin.username || admin.email || 'Admin'

  await banEmailAndRejectSubmissionsWithMedia(db, {
    email,
    reason,
    bannedBy,
    rejectPendingPhotos: body.rejectPendingPhotos !== false,
  })

  return {
    success: true,
    message: `E-postadressen ${email} har spärrats.`,
  }
})
