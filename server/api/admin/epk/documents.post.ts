import { z } from 'zod'
import { db } from '../../../db/client'
import { requireAdminAuth } from '../../../utils/auth'
import {
  ContentNotFoundError,
  saveEpkDocumentWithMedia,
} from '../../../utils/media/contentTransactions'

const documentSchema = z.object({
  id: z.string().optional(),
  titleSv: z.string().min(1, 'Titel på svenska krävs'),
  titleEn: z.string().optional().nullable(),
  descriptionSv: z.string().optional().nullable(),
  descriptionEn: z.string().optional().nullable(),
  fileUrl: z.string().min(1, 'Fil-URL eller sökväg krävs'),
  fileType: z.string().default('pdf'),
  fileSize: z.string().optional().nullable(),
  category: z.string().default('poster'),
  sortOrder: z.number().default(0),
  isActive: z.boolean().default(true),
})

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)
  const parsed = documentSchema.safeParse(body)
  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      message: parsed.error.issues[0]?.message || 'Ogiltig indata för EPK-dokument.',
    })
  }
  const validated = parsed.data

  try {
    const saved = await saveEpkDocumentWithMedia(db, {
      id: validated.id,
      titleSv: validated.titleSv,
      titleEn: validated.titleEn || null,
      descriptionSv: validated.descriptionSv || null,
      descriptionEn: validated.descriptionEn || null,
      fileUrl: validated.fileUrl,
      fileType: validated.fileType || 'pdf',
      fileSize: validated.fileSize || null,
      category: validated.category || 'poster',
      sortOrder: validated.sortOrder || 0,
      isActive: validated.isActive,
    })

    return { success: true, id: saved.id }
  } catch (err) {
    if (err instanceof ContentNotFoundError) {
      throw createError({ statusCode: 404, message: err.message })
    }
    throw err
  }
})
