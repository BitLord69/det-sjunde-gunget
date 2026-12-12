import { desc, eq } from 'drizzle-orm'
import { db } from '../../db/client'
import { fanSubmissions } from '../../db/schema'
import { handlePublicRead } from '../../utils/publicApi'

export default defineEventHandler((event) =>
  handlePublicRead(
    event,
    'fan-central/photos.get',
    () =>
      db
        .select({
          id: fanSubmissions.id,
          mediaUrl: fanSubmissions.mediaUrl,
          caption: fanSubmissions.caption,
          location: fanSubmissions.location,
          takenWhen: fanSubmissions.takenWhen,
          uploaderName: fanSubmissions.uploaderName,
          rotation: fanSubmissions.rotation,
          fastenerType: fanSubmissions.fastenerType,
          pinColor: fanSubmissions.pinColor,
          isMachineFan: fanSubmissions.isMachineFan,
          createdAt: fanSubmissions.createdAt,
        })
        .from(fanSubmissions)
        .where(eq(fanSubmissions.status, 'approved'))
        .orderBy(desc(fanSubmissions.createdAt)),
    { errorMessage: 'Kunde inte hämta fanbilder just nu. Försök igen om en stund.' },
  ),
)
