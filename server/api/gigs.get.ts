import { asc } from 'drizzle-orm'
import { db } from '../db/client'
import { gigs, gigSetlistItems } from '../db/schema'
import { handlePublicRead } from '../utils/publicApi'

export default defineEventHandler((event) =>
  handlePublicRead(
    event,
    'gigs.get',
    async () => {
      const query = getQuery(event)

      const allGigs = await db.query.gigs.findMany({
        orderBy: [asc(gigs.date)],
        with: {
          setlistItems: {
            orderBy: [asc(gigSetlistItems.sortOrder)],
          },
        },
      })

      const formattedGigs = allGigs.map((g) => ({
        ...g,
        setlist: g.setlistItems && g.setlistItems.length > 0 ? JSON.stringify(g.setlistItems) : g.setlist,
      }))

      const now = Date.now()
      const upcoming = formattedGigs.filter(
        (g) => g.status !== 'completed' && new Date(g.date).getTime() >= now - 24 * 60 * 60 * 1000,
      )
      const past = formattedGigs
        .filter((g) => g.status === 'completed' || new Date(g.date).getTime() < now - 24 * 60 * 60 * 1000)
        .reverse()

      if (query.type === 'upcoming') return upcoming
      if (query.type === 'past') return past

      return {
        upcoming,
        past,
        all: formattedGigs,
      }
    },
    { errorMessage: 'Kunde inte hämta spelningar just nu. Försök igen om en stund.' },
  ),
)
