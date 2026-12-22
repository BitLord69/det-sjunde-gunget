/**
 * Pure Jukebox Queue, 3-Mode Repeat, Shuffle & Navigation State Machine
 *
 * Provider honesty:
 * - Only recordings with a direct `audioUrl` are eligible for automatic queue progression
 *   and shuffle playback. Third-party embed-only tracks (Spotify / YouTube / Bandcamp)
 *   are never faked or auto-advanced.
 */

export type JukeboxRepeatMode = 'off' | 'track' | 'all'

export interface QueueCandidateSong {
  id: string
  audioUrl?: string | null
}

export const MAX_JUKEBOX_QUEUE_LENGTH = 50

export function isDirectPlayableSong(song: QueueCandidateSong | null | undefined): boolean {
  return Boolean(song && typeof song.audioUrl === 'string' && song.audioUrl.trim().length > 0)
}

export function cycleRepeatMode(current: JukeboxRepeatMode): JukeboxRepeatMode {
  if (current === 'off') return 'track'
  if (current === 'track') return 'all'
  return 'off'
}

export interface EnqueueSongResult {
  queue: string[]
  accepted: boolean
  reason?: 'not_playable' | 'queue_full'
}

export function enqueueSongWithStatus(
  queue: readonly string[],
  song: QueueCandidateSong | null | undefined,
): EnqueueSongResult {
  if (!isDirectPlayableSong(song) || !song) {
    return { queue: [...queue], accepted: false, reason: 'not_playable' }
  }
  if (queue.length >= MAX_JUKEBOX_QUEUE_LENGTH) {
    return { queue: [...queue], accepted: false, reason: 'queue_full' }
  }
  return { queue: [...queue, song.id], accepted: true }
}

export function enqueueSong(
  queue: readonly string[],
  song: QueueCandidateSong | null | undefined,
): string[] {
  return enqueueSongWithStatus(queue, song).queue
}

export function removeQueueIndex(queue: readonly string[], index: number): string[] {
  if (index < 0 || index >= queue.length) return [...queue]
  return queue.filter((_, idx) => idx !== index)
}

export function moveQueueItem(
  queue: readonly string[],
  index: number,
  delta: -1 | 1,
): string[] {
  const target = index + delta
  if (index < 0 || index >= queue.length || target < 0 || target >= queue.length) {
    return [...queue]
  }
  const next = [...queue]
  const [moved] = next.splice(index, 1)
  if (moved === undefined) return [...queue]
  next.splice(target, 0, moved)
  return next
}

export function pruneQueue(
  queue: readonly string[],
  catalogue: readonly QueueCandidateSong[],
): string[] {
  const playableIds = new Set(catalogue.filter(isDirectPlayableSong).map((s) => s.id))
  return queue.filter((id) => playableIds.has(id))
}

export function pickShuffledSongId(
  catalogue: readonly QueueCandidateSong[],
  currentSongId: string | null,
  recentIds: readonly string[] = [],
  randomFn: () => number = Math.random,
): string | null {
  const eligible = catalogue.filter(isDirectPlayableSong)
  if (eligible.length === 0) return null
  if (eligible.length === 1) return eligible[0]!.id

  const recentSet = new Set(recentIds)
  let pool = eligible.filter((s) => s.id !== currentSongId && !recentSet.has(s.id))
  if (pool.length === 0) {
    pool = eligible.filter((s) => s.id !== currentSongId)
  }
  if (pool.length === 0) {
    pool = eligible
  }
  const idx = Math.floor(Math.max(0, Math.min(0.999999, randomFn())) * pool.length)
  return pool[idx]?.id ?? pool[0]!.id
}

export interface AutoAdvanceResult {
  nextSongId: string | null
  nextQueue: string[]
}

export function resolveAutoAdvanceTrack(params: {
  queue: readonly string[]
  catalogue: readonly QueueCandidateSong[]
  currentSongId: string | null
  repeatMode: JukeboxRepeatMode
  isShuffleEnabled: boolean
  recentShuffleIds?: readonly string[]
  randomFn?: () => number
}): AutoAdvanceResult {
  const {
    queue,
    catalogue,
    currentSongId,
    repeatMode,
    isShuffleEnabled,
    recentShuffleIds = [],
    randomFn = Math.random,
  } = params

  const cleanedQueue = pruneQueue(queue, catalogue)
  if (cleanedQueue.length > 0) {
    const [nextSongId, ...rest] = cleanedQueue
    return {
      nextSongId: nextSongId ?? null,
      nextQueue: rest,
    }
  }

  const playable = catalogue.filter(isDirectPlayableSong)
  if (playable.length === 0) {
    return { nextSongId: null, nextQueue: [] }
  }

  if (isShuffleEnabled) {
    if (playable.length === 1 && repeatMode !== 'all') {
      return { nextSongId: null, nextQueue: [] }
    }
    const picked = pickShuffledSongId(playable, currentSongId, recentShuffleIds, randomFn)
    return { nextSongId: picked, nextQueue: [] }
  }

  if (repeatMode === 'all') {
    const currentIdx = playable.findIndex((s) => s.id === currentSongId)
    const nextIdx = currentIdx >= 0 ? (currentIdx + 1) % playable.length : 0
    return { nextSongId: playable[nextIdx]?.id ?? null, nextQueue: [] }
  }

  return { nextSongId: null, nextQueue: [] }
}
