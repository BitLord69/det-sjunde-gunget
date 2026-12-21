import assert from 'node:assert/strict'
import test from 'node:test'
import {
  cycleRepeatMode,
  enqueueSong,
  isDirectPlayableSong,
  moveQueueItem,
  pickShuffledSongId,
  pruneQueue,
  removeQueueIndex,
  resolveAutoAdvanceTrack,
} from '../../app/utils/jukeboxQueue.ts'

const CATALOGUE = [
  { id: 's1', audioUrl: '/audio/s1.mp3' },
  { id: 's2', audioUrl: '/audio/s2.mp3' },
  { id: 's3', audioUrl: '/audio/s3.mp3' },
  { id: 'embed-only', audioUrl: null },
]

test('provider compatibility: only direct audioUrl songs are eligible for queueing and shuffle', () => {
  assert.equal(isDirectPlayableSong(CATALOGUE[0]), true)
  assert.equal(isDirectPlayableSong(CATALOGUE[3]), false)

  let q = enqueueSong([], CATALOGUE[3])
  assert.deepEqual(q, [])
  q = enqueueSong(q, CATALOGUE[0])
  q = enqueueSong(q, CATALOGUE[2])
  assert.deepEqual(q, ['s1', 's3'])
})

test('queue reordering, removal, pruning, and 3-mode repeat cycle', () => {
  assert.equal(cycleRepeatMode('off'), 'track')
  assert.equal(cycleRepeatMode('track'), 'all')
  assert.equal(cycleRepeatMode('all'), 'off')

  let q = ['s1', 's2', 's3']
  q = moveQueueItem(q, 2, -1)
  assert.deepEqual(q, ['s1', 's3', 's2'])
  q = removeQueueIndex(q, 1)
  assert.deepEqual(q, ['s1', 's2'])

  // Prune removes embed-only or deleted songs safely
  assert.deepEqual(pruneQueue(['s1', 'deleted-id', 'embed-only', 's2'], CATALOGUE), ['s1', 's2'])
})

test('auto-advance prioritizes queue, then shuffle (avoiding immediate repeat), then repeat-all, else stops cleanly', () => {
  // 1. Queue takes precedence over shuffle and repeat-all
  const res1 = resolveAutoAdvanceTrack({
    queue: ['s3', 's2'],
    catalogue: CATALOGUE,
    currentSongId: 's1',
    repeatMode: 'all',
    isShuffleEnabled: true,
  })
  assert.equal(res1.nextSongId, 's3')
  assert.deepEqual(res1.nextQueue, ['s2'])

  // 2. Empty queue + shuffle avoids current track and recent tracks
  const picked = pickShuffledSongId(CATALOGUE, 's1', ['s2'], () => 0.1)
  assert.equal(picked, 's3')

  // 3. Single-song catalogue handled cleanly without infinite errors
  assert.equal(pickShuffledSongId([CATALOGUE[0]], 's1'), 's1')
  assert.equal(pickShuffledSongId([CATALOGUE[3]], null), null)

  // 4. Empty queue + shuffle off + repeat all wraps around direct-playable songs only
  const resWrap = resolveAutoAdvanceTrack({
    queue: [],
    catalogue: CATALOGUE,
    currentSongId: 's3',
    repeatMode: 'all',
    isShuffleEnabled: false,
  })
  assert.equal(resWrap.nextSongId, 's1')

  // 5. Empty queue + shuffle off + repeat off stops cleanly
  const resStop = resolveAutoAdvanceTrack({
    queue: [],
    catalogue: CATALOGUE,
    currentSongId: 's3',
    repeatMode: 'off',
    isShuffleEnabled: false,
  })
  assert.equal(resStop.nextSongId, null)
})
