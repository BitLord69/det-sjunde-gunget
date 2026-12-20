// Only the independently decoded historical WebP is eligible for display.
export const reviewedCoverHash = 'b339e647ce7e84ccd4fb98faffac3ea0ead260d8330aa325479efbd936003cfb'
export const reviewedCoverSize = 363118

export async function loadReviewedCover(url: string, signal: AbortSignal): Promise<Blob> {
  const response = await fetch(url, {
    signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
  })
  if (response.status !== 200 || Number(response.headers.get('content-length')) !== reviewedCoverSize) {
    throw new Error('Unexpected image response')
  }
  const bytes = await response.arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const hex = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
  if (bytes.byteLength !== reviewedCoverSize || hex !== reviewedCoverHash) {
    throw new Error('Unexpected image contents')
  }
  return new Blob([bytes], { type: 'image/webp' })
}
