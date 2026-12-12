import { asc } from 'drizzle-orm'
import { db } from '../db/client'
import { bandMembers } from '../db/schema'
import { handlePublicRead } from '../utils/publicApi'

export default defineEventHandler((event) =>
  handlePublicRead(
    event,
    'band.get',
    () => db.select().from(bandMembers).orderBy(asc(bandMembers.sortOrder)),
    { errorMessage: 'Kunde inte hämta bandmedlemmar just nu. Försök igen om en stund.' },
  ),
)
