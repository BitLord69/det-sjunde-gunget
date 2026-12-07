/**
 * Shared composable for formatting social media posts (Facebook, Instagram, etc.)
 * across Admin Gigs and Social Share Modal.
 */

export interface GigSocialParams {
  venue?: string | null
  city?: string | null
  date?: string | Date | null
  notes?: string | null
  ticketUrl?: string | null
  tags?: string[]
}

export interface GallerySocialParams {
  caption?: string | null
  tags?: string[]
}

export interface SongSocialParams {
  title?: string | null
  originalArtist?: string | null
  isOriginal?: boolean | null
  notes?: string | null
  tags?: string[]
}

export interface VideoSocialParams {
  title?: string | null
  url?: string | null
  notes?: string | null
  tags?: string[]
}

export function useSocialSharePost() {
  const formatGigSocialPost = (params: GigSocialParams): string => {
    const venue = params.venue || 'Spelplats'
    const city = params.city || 'Stad'
    const dateStr = params.date
      ? new Date(params.date).toLocaleDateString('sv-SE', {
          weekday: 'long',
          year: 'numeric',
          month: 'long',
          day: 'numeric',
        })
      : '[Datum]'

    const cityTag = params.city ? `#${params.city.replace(/\s+/g, '')}Blues` : ''
    const tagsStr = params.tags && params.tags.length > 0
      ? params.tags.join(' ')
      : '#DetSjundeGunget #BluesRock'

    const lines = [
      '🎸 NYTT GIG MED DET 7:e GUNGET! 🎸',
      '',
      `📍 Spelplats: ${venue}, ${city}`,
      `📅 Datum: ${dateStr}`,
    ]

    if (params.notes && params.notes.trim()) {
      lines.push('', `"${params.notes.trim()}"`)
    }

    lines.push(
      '',
      params.ticketUrl
        ? `🎟️ Biljetter: ${params.ticketUrl}`
        : '👉 Mer info: https://sjundegunget.se/gigs',
      '',
      'Kom och sväng med oss! 🎶',
      `${tagsStr} ${cityTag}`.trim(),
    )

    return lines.join('\n')
  }

  const formatGallerySocialPost = (params: GallerySocialParams): string => {
    const caption = params.caption?.trim() || 'Ny bild från scenen & replokalen med Det 7:e Gunget!'
    const tagsStr = params.tags && params.tags.length > 0 ? params.tags.join(' ') : ''

    return `📷 NYTT I GALLERIET!\n\n"${caption}"\n\nKolla in fler bilder och ögonblick på vår webbplats! 🎸✨\n\nhttps://sjundegunget.se/gallery\n\n${tagsStr}`.trim()
  }

  const formatSongSocialPost = (params: SongSocialParams): string => {
    const title = params.title || 'Låt'
    const artist = params.isOriginal
      ? 'Originalkomposition av Det 7:e Gunget'
      : `Cover av ${params.originalArtist || 'Klassiker'}`
    const tagsStr = params.tags && params.tags.length > 0 ? params.tags.join(' ') : ''

    const lines = [
      '🎵 NY LÅT I JUKEBOXEN!',
      '',
      `"${title}" (${artist})`,
    ]

    if (params.notes && params.notes.trim()) {
      lines.push('', `"${params.notes.trim()}"`)
    }

    lines.push(
      '',
      'Lyssna direkt i retro-jukeboxen på webbplatsen! 🎸✨',
      '',
      'https://sjundegunget.se/music',
      '',
      tagsStr,
    )

    return lines.join('\n').trim()
  }

  const formatVideoSocialPost = (params: VideoSocialParams): string => {
    const title = params.title || 'Ny video'
    const tagsStr = params.tags && params.tags.length > 0 ? params.tags.join(' ') : '#DetSjundeGunget #BluesRock #LiveMusik'

    const lines = [
      '🎬 NY VIDEO FRÅN DET 7:e GUNGET! 🎬',
      '',
      `"${title}"`,
    ]

    if (params.notes && params.notes.trim()) {
      lines.push('', `"${params.notes.trim()}"`)
    }

    lines.push(
      '',
      params.url ? `Kolla in videon här: ${params.url}` : 'Se videon direkt i vårt galleri på hemsidan!',
      'https://sjundegunget.se/videos',
      '',
      'Dela gärna och höj volymen till 11! 🎸💥',
      tagsStr,
    )

    return lines.join('\n').trim()
  }

  const formatNewsSocialPost = (params: {
    title: string
    notes?: string | null
    tags?: string[]
  }) => {
    const tagsStr = params.tags && params.tags.length > 0 ? params.tags.join(' ') : '#DetSjundeGunget #BluesRock #Nyheter'
    const lines = [
      '📢 NYHET FRÅN DET 7:e GUNGET!',
      '',
      params.title,
    ]
    if (params.notes && params.notes.trim()) {
      lines.push('', params.notes.trim())
    }
    lines.push('', 'Läs mer på https://sjundegunget.se/news', '', tagsStr)
    return lines.join('\n').trim()
  }

  return {
    formatGigSocialPost,
    formatGallerySocialPost,
    formatSongSocialPost,
    formatVideoSocialPost,
    formatNewsSocialPost,
  }
}
