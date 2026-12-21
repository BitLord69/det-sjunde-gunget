export interface JukeboxCodeInput {
  id: string
  isOriginal: boolean
  sortOrder?: number | null
}

export type JukeboxCodedSong<T extends JukeboxCodeInput> = T & {
  code: string
  side: 'A' | 'B'
}

/**
 * Assigns independent jukebox selection codes per category:
 * - Original songs: A1, A2, A3, ... (Side A)
 * - Covers ("Låtar vi älskar"): B1, B2, B3, ... (Side B)
 *
 * Preserves existing CMS sortOrder within each category, supports unequal category
 * sizes, empty categories, and double-digit numbers (A10, B12, etc.).
 * Codes are computed on the full catalogue so display filters never renumber songs.
 */
export function assignJukeboxCodes<T extends JukeboxCodeInput>(
  songs: readonly T[] | null | undefined,
): JukeboxCodedSong<T>[] {
  const list = Array.isArray(songs) ? songs : []
  if (list.length === 0) return []

  const bySortOrder = (a: T, b: T) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)

  const originals = list.filter((s) => s.isOriginal).sort(bySortOrder)
  const covers = list.filter((s) => !s.isOriginal).sort(bySortOrder)

  const codedOriginals: JukeboxCodedSong<T>[] = originals.map((song, idx) => ({
    ...song,
    code: `A${idx + 1}`,
    side: 'A',
  }))

  const codedCovers: JukeboxCodedSong<T>[] = covers.map((song, idx) => ({
    ...song,
    code: `B${idx + 1}`,
    side: 'B',
  }))

  return [...codedOriginals, ...codedCovers]
}
