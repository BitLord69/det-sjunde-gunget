import { asc, desc, eq } from 'drizzle-orm'
import { db } from '../../db/client'
import { epkDocuments } from '../../db/schema'
import { handlePublicRead } from '../../utils/publicApi'

export default defineEventHandler((event) =>
  handlePublicRead(
    event,
    'epk/documents.get',
    () =>
      db
        .select()
        .from(epkDocuments)
        .where(eq(epkDocuments.isActive, true))
        .orderBy(asc(epkDocuments.sortOrder), desc(epkDocuments.createdAt)),
    { errorMessage: 'Kunde inte hämta EPK-dokument just nu. Försök igen om en stund.' },
  ),
)
