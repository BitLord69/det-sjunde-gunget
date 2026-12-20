import { extractEmbeddedMediaUrls, resolveMediaIdentity } from './resolver'

/** Only edit exact, standalone destinations. Never reserialize user text or JSON. */
export function replacementOffsets(text: string, from: string, to: string, env: NodeJS.ProcessEnv) {
  if (text.length > 200000 || /[\s"'<>()[\]\\]/.test(from + to)) return []
  const original = resolveMediaIdentity(from, env)
  if (!original) return []
  // A second spelling (IPX, query string etc.) must not silently escape "everywhere".
  if (extractEmbeddedMediaUrls(text).some(url =>
    url !== from && resolveMediaIdentity(url, env)?.identityKey === original.identityKey,
  )) return []

  const json = /^[\s]*[[{]/.test(text) && !/^\s*\[[^\]\n]*\]\(/.test(text)
  if (json) {
    try {
      JSON.parse(text)
    } catch { return [] }
    // Escaped slashes, unicode escapes and escaped property names are ambiguous.
    if (text.includes('\\')) return []
  } else if (/\x60|<!--|<(?:script|style|code|pre|textarea)\b/i.test(text)) return []

  const offsets: number[] = []
  for (let at = text.indexOf(from); at >= 0; at = text.indexOf(from, at + from.length)) {
    if (offsets.length >= 100) return []
    const before = text.slice(0, at)
    const after = text.slice(at + from.length)
    const quote = before.slice(-1)
    if (json) {
      if (!/"(?:image|imageUrl|image_url|photoUrl|photo_url|src)"\s*:\s*"$/.test(before)
        || !/^"\s*[,}]/.test(after)) return []
    } else if (before.lastIndexOf('<') > before.lastIndexOf('>')) {
      const tag = before.slice(before.lastIndexOf('<'))
      if (!/^<(?:img\s+src|a\s+href)\s*=\s*["']$/i.test(tag)
        || after[0] !== quote || !/^[^<>]*>/.test(after)) return []
    } else {
      const markdown = /\[[^\]\n]*\]\($/.test(before) && after.startsWith(')')
      const plain = /(?:^|\s)$/.test(before) && /^(?:[.,;:!?]*(?:\s|$))/.test(after)
      if (!markdown && !plain) return []
    }
    offsets.push(at)
  }
  return offsets
}
