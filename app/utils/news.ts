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
