import type { NewsPost } from '~/types'

export function getNewsTitle(post: Pick<NewsPost, 'titleSv' | 'titleEn'>, locale: string): string {
  return locale === 'en' && post.titleEn ? post.titleEn : post.titleSv
}

export function getNewsBody(post: Pick<NewsPost, 'bodySv' | 'bodyEn'>, locale: string): string {
  return locale === 'en' && post.bodyEn ? post.bodyEn : post.bodySv
}

export function formatNewsDate(
  raw: Date | number | string | null | undefined,
  locale = 'sv',
  month: 'short' | 'long' = 'short',
): string {
  if (!raw) return ''
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString(locale === 'en' ? 'en-US' : 'sv-SE', {
    year: 'numeric',
    month,
    day: 'numeric',
  })
}

export type NewsBodySegment =
  | { type: 'text'; text: string }
  | { type: 'link'; label: string; href: string }

/**
 * Splits news body text into plain text and safe HTTP(S) hyperlink segments.
 * Supports both `[label](https://...)` Markdown links and bare `https://...` URLs.
 */
export function parseNewsBodySegments(text: string): NewsBodySegment[] {
  if (!text) return []
  const pattern = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"']+)/g
  const segments: NewsBodySegment[] = []
  let lastIndex = 0

  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0
    if (start > lastIndex) {
      segments.push({ type: 'text', text: text.slice(lastIndex, start) })
    }

    if (match[1] && match[2]) {
      segments.push({ type: 'link', label: match[1], href: match[2] })
      lastIndex = start + match[0].length
    } else if (match[3]) {
      // Strip trailing punctuation like `.`, `,`, `!`, `?`, `)`, `;`, `:` from bare URLs
      const rawUrl = match[3]
      const cleanUrl = rawUrl.replace(/[.,!?;:)]+$/, '')
      const trailing = rawUrl.slice(cleanUrl.length)
      segments.push({ type: 'link', label: cleanUrl, href: cleanUrl })
      if (trailing) {
        segments.push({ type: 'text', text: trailing })
      }
      lastIndex = start + rawUrl.length
    }
  }

  if (lastIndex < text.length) {
    segments.push({ type: 'text', text: text.slice(lastIndex) })
  }

  return segments
}
