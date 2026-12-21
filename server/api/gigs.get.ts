import { asc } from 'drizzle-orm'
import { db } from '../db/client'
import { gigs, gigSetlistItems } from '../db/schema'
import { getPublicGigMediaSummariesMap } from '../utils/gigMediaLinks'
import { handlePublicRead } from '../utils/publicApi'

export default defineEventHandler((event) =>
  handlePublicRead(
    event,
    'gigs.get',
    async () => {
      const query = getQuery(event)

      const [allGigs, mediaSummaries] = await Promise.all([
        db.query.gigs.findMany({
          orderBy: [asc(gigs.date)],
          with: {
            setlistItems: {
              orderBy: [asc(gigSetlistItems.sortOrder)],
            },
          },
        }),
        getPublicGigMediaSummariesMap(db),
      ])

      const now = Date.now()
      const formattedGigs = allGigs.map((g) => {
        const media = mediaSummaries.get(g.id)
        const isFree = Boolean(g.isFree || g.status === 'free')
        const effectiveStatus = g.status === 'free'
          ? (new Date(g.date).getTime() < now - 24 * 60 * 60 * 1000 ? 'completed' : 'upcoming')
          : g.status
        return {
          ...g,
          status: effectiveStatus,
          isFree,
          setlist: g.setlistItems && g.setlistItems.length > 0 ? JSON.stringify(g.setlistItems) : g.setlist,
          photoCount: media?.photoCount ?? 0,
          videoCount: media?.videoCount ?? 0,
          previewPhotos: media?.previewPhotos ?? [],
        }
      })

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
