import { eq } from 'drizzle-orm'
import { db } from '../../../db/client'
import { galleryItems, gigs, newsPosts, songs, videos } from '../../../db/schema'
import { requireAdminAuth } from '../../../utils/auth'
import { publishToSocialMedia, type SocialPostParams } from '../../../utils/social'
import { isSafeAssetOrHttpUrl } from '../../../utils/url-validation'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  if (!body.type || !body.id) {
    throw createError({ statusCode: 400, message: 'type and id are required' })
  }

  let postParams: SocialPostParams | null = null

  if (body.type === 'gig') {
    const gigRows = await db.select().from(gigs).where(eq(gigs.id, body.id)).limit(1)
    const gig = gigRows[0]
    if (!gig) throw createError({ statusCode: 404, message: 'Gig hittades inte' })

    postParams = {
      type: 'gig',
      title: `Spelning på ${gig.venue}, ${gig.city}`,
      venue: gig.venue,
      city: gig.city,
      date: gig.date,
      ticketUrl: gig.ticketUrl || undefined,
      notes: body.customNotes || gig.notesSv || undefined,
      hashtags: body.hashtags,
    }
  } else if (body.type === 'gallery') {
    const galRows = await db.select().from(galleryItems).where(eq(galleryItems.id, body.id)).limit(1)
    const gal = galRows[0]
    if (!gal) throw createError({ statusCode: 404, message: 'Bilden hittades inte' })

    postParams = {
      type: 'gallery',
      title: body.customNotes || gal.captionSv || 'Ny bild i galleriet',
      imageUrl: gal.mediaUrl,
      notes: body.customNotes || gal.captionSv || undefined,
      hashtags: body.hashtags,
    }
  } else if (body.type === 'song') {
    const songRows = await db.select().from(songs).where(eq(songs.id, body.id)).limit(1)
    const song = songRows[0]
    if (!song) throw createError({ statusCode: 404, message: 'Låten hittades inte' })

    postParams = {
      type: 'song',
      title: song.title,
      subtitle: song.isOriginal ? 'Original' : `Cover av ${song.originalArtist || ''}`,
      embedUrl: song.embedUrl,
      imageUrl: song.coverImage || undefined,
      notes: body.customNotes || undefined,
      hashtags: body.hashtags,
    }
  } else if (body.type === 'video') {
    const videoRows = await db.select().from(videos).where(eq(videos.id, body.id)).limit(1)
    const vid = videoRows[0]
    if (!vid) throw createError({ statusCode: 404, message: 'Videon hittades inte' })

    postParams = {
      type: 'video',
      title: vid.title,
      videoUrl: vid.url,
      embedUrl: `https://www.youtube.com/embed/${vid.youtubeId}`,
      imageUrl: vid.thumbnailUrl || undefined,
      notes: body.customNotes || vid.description || undefined,
      hashtags: body.hashtags,
    }
  } else if (body.type === 'news') {
    const newsRows = await db.select().from(newsPosts).where(eq(newsPosts.id, body.id)).limit(1)
    const post = newsRows[0]
    if (!post) throw createError({ statusCode: 404, message: 'Nyhetsinlägget hittades inte' })

    postParams = {
      type: 'news',
      title: post.titleSv,
      imageUrl: post.coverImageUrl || undefined,
      notes: body.customNotes || post.bodySv || undefined,
      hashtags: body.hashtags,
    }
  }

  if (!postParams) {
    throw createError({ statusCode: 400, message: 'Ogiltig objekttyp' })
  }

  // Tillåt bild-override (t.ex. genererad affisch för ett gig) och Story-publicering
  if (body.imageUrl) {
    if (typeof body.imageUrl !== 'string' || !isSafeAssetOrHttpUrl(body.imageUrl, true)) {
      throw createError({ statusCode: 400, message: 'Ogiltig bild-URL.' })
    }
    postParams.imageUrl = body.imageUrl
  }
  if (body.isStory) {
    postParams.isStory = true
  }

  const result = await publishToSocialMedia(postParams)

  return {
    success: result.success,
    social: result,
  }
})
