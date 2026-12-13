export type MusicLinkKind =
  | 'spotify'
  | 'youtube'
  | 'bandcamp'
  | 'soundcloud'
  | 'apple-music'
  | 'direct-audio'
  | 'none'

export interface ClassifiedMusicLink {
  kind: MusicLinkKind
  /** Normalized safe href, or null when missing/invalid/placeholder */
  href: string | null
  /** Human-readable provider label (never mislabels a direct audio file as Spotify/YouTube) */
  providerLabel: string | null
  /** True only for genuine third-party streaming platforms (Spotify, YouTube, Bandcamp, etc.) */
  isExternalProvider: boolean
  /** True when the URL can be embedded in an iframe player */
  isEmbeddable: boolean
  /** True when the URL points directly to an audio file (local or hosted e.g. Vercel Blob) */
  isDirectAudio: boolean
}

const AUDIO_FILE_EXT_RE = /\.(mp3|wav|ogg|oga|m4a|aac|flac|opus|webm)$/i

function isDirectAudioPath(pathname: string): boolean {
  const clean = pathname.trim().toLowerCase()
  if (!clean) return false
  if (AUDIO_FILE_EXT_RE.test(clean)) return true
  if (clean.startsWith('/media/') || clean.startsWith('/audio/')) return true
  return false
}

function parseSafeUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed
    }
    return null
  } catch {
    return null
  }
}

/**
 * Classifies a song's external/embed URL by inspecting the actual destination URL
 * rather than blindly trusting a stored embedProvider string.
 *
 * Guarantees that direct audio files (local /media/ files, hosted MP3s, Vercel Blob URLs,
 * including URLs with query strings or fragments) are NEVER labelled as Spotify or YouTube.
 */
export function classifyMusicUrl(
  rawUrl?: string | null,
  _storedProvider?: string | null,
): ClassifiedMusicLink {
  const trimmed = (rawUrl || '').trim()
  if (!trimmed || trimmed === '#' || trimmed.toLowerCase() === 'none') {
    return {
      kind: 'none',
      href: null,
      providerLabel: null,
      isExternalProvider: false,
      isEmbeddable: false,
      isDirectAudio: false,
    }
  }

  // Relative local path (e.g. /media/songs/foo.mp3?v=1#t=10)
  if (trimmed.startsWith('/')) {
    const pathWithoutQuery = trimmed.split(/[?#]/)[0] || ''
    if (isDirectAudioPath(pathWithoutQuery)) {
      return {
        kind: 'direct-audio',
        href: trimmed,
        providerLabel: null,
        isExternalProvider: false,
        isEmbeddable: false,
        isDirectAudio: true,
      }
    }
    return {
      kind: 'none',
      href: null,
      providerLabel: null,
      isExternalProvider: false,
      isEmbeddable: false,
      isDirectAudio: false,
    }
  }

  const parsed = parseSafeUrl(trimmed)
  if (!parsed) {
    return {
      kind: 'none',
      href: null,
      providerLabel: null,
      isExternalProvider: false,
      isEmbeddable: false,
      isDirectAudio: false,
    }
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '')
  const pathname = parsed.pathname

  // Direct audio files hosted anywhere (including Vercel Blob storage)
  if (
    isDirectAudioPath(pathname) ||
    host.endsWith('.blob.vercel-storage.com') ||
    host.endsWith('.public.blob.vercel-storage.com')
  ) {
    return {
      kind: 'direct-audio',
      href: parsed.toString(),
      providerLabel: null,
      isExternalProvider: false,
      isEmbeddable: false,
      isDirectAudio: true,
    }
  }

  // Spotify (track, album, artist, playlist, embed)
  if (host === 'open.spotify.com' || host === 'spotify.com' || host.endsWith('.spotify.com')) {
    return {
      kind: 'spotify',
      href: parsed.toString(),
      providerLabel: 'Spotify',
      isExternalProvider: true,
      isEmbeddable: true,
      isDirectAudio: false,
    }
  }

  // YouTube
  if (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtu.be' ||
    host === 'youtube-nocookie.com'
  ) {
    return {
      kind: 'youtube',
      href: parsed.toString(),
      providerLabel: 'YouTube',
      isExternalProvider: true,
      isEmbeddable: true,
      isDirectAudio: false,
    }
  }

  // Bandcamp
  if (host === 'bandcamp.com' || host.endsWith('.bandcamp.com')) {
    return {
      kind: 'bandcamp',
      href: parsed.toString(),
      providerLabel: 'Bandcamp',
      isExternalProvider: true,
      isEmbeddable: true,
      isDirectAudio: false,
    }
  }

  // SoundCloud
  if (host === 'soundcloud.com' || host.endsWith('.soundcloud.com')) {
    return {
      kind: 'soundcloud',
      href: parsed.toString(),
      providerLabel: 'SoundCloud',
      isExternalProvider: true,
      isEmbeddable: true,
      isDirectAudio: false,
    }
  }

  // Apple Music
  if (host === 'music.apple.com') {
    return {
      kind: 'apple-music',
      href: parsed.toString(),
      providerLabel: 'Apple Music',
      isExternalProvider: true,
      isEmbeddable: true,
      isDirectAudio: false,
    }
  }

  // Unknown/unsupported external URL — do not fabricate a Spotify/YouTube label
  return {
    kind: 'none',
    href: null,
    providerLabel: null,
    isExternalProvider: false,
    isEmbeddable: false,
    isDirectAudio: false,
  }
}

/**
 * Converts a classified external music URL into an embeddable iframe src when supported.
 */
export function buildMusicEmbedSrc(rawUrl?: string | null, storedProvider?: string | null): string {
  const info = classifyMusicUrl(rawUrl, storedProvider)
  if (!info.isEmbeddable || !info.href) return ''

  const url = info.href
  if (info.kind === 'spotify') {
    if (url.includes('/embed/')) return url
    const match = url.match(/\/(track|album|artist|playlist)\/([a-zA-Z0-9]+)/)
    if (match) {
      return `https://open.spotify.com/embed/${match[1]}/${match[2]}?utm_source=generator&theme=0`
    }
    return url
  }

  if (info.kind === 'youtube') {
    if (url.includes('/embed/')) return url
    const vMatch = url.match(/[?&]v=([a-zA-Z0-9_-]+)/) || url.match(/youtu\.be\/([a-zA-Z0-9_-]+)/)
    if (vMatch) {
      return `https://www.youtube.com/embed/${vMatch[1]}?autoplay=1`
    }
    return url
  }

  return url
}
