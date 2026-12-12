import { asc } from 'drizzle-orm'
import { db } from '../db/client'
import { setlistItems } from '../db/schema'
import { handlePublicRead } from '../utils/publicApi'

export default defineEventHandler((event) =>
  handlePublicRead(
    event,
    'setlist.get',
    () => db.select().from(setlistItems).orderBy(asc(setlistItems.sortOrder)),
    { errorMessage: 'Kunde inte hämta repertoaren just nu. Försök igen om en stund.' },
  ),
)
