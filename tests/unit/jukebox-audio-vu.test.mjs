import assert from 'node:assert/strict'
import test from 'node:test'
import { JukeboxAudioController } from '../../app/utils/jukeboxAudioEngine.ts'
import {
  enqueueSongWithStatus,
  MAX_JUKEBOX_QUEUE_LENGTH,
} from '../../app/utils/jukeboxQueue.ts'

class FakeAudioElement {
  src = ''
  crossOrigin = null
  preload = 'auto'
  volume = 1
  currentTime = 0
  duration = 120
  paused = true
  listeners = new Map()

  addEventListener(type, handler) {
    const list = this.listeners.get(type) ?? []
    list.push(handler)
    this.listeners.set(type, list)
  }

  removeEventListener(type, handler) {
    const list = this.listeners.get(type) ?? []
    this.listeners.set(type, list.filter((h) => h !== handler))
  }

  emit(type) {
    for (const h of this.listeners.get(type) ?? []) {
      h(new Event(type))
    }
  }

  play() {
    this.paused = false
    this.emit('playing')
    return Promise.resolve()
  }

  pause() {
    this.paused = true
  }

  removeAttribute(name) {
    if (name === 'src') this.src = ''
  }

  load() {}
}

function createMockAudioContext() {
  const createdSources = []
  let activeSourceCount = 0
  let analyserDisconnected = false

  const analyserNode = {
    fftSize: 256,
    smoothingTimeConstant: 0.78,
    frequencyBinCount: 128,
    connect() {},
    disconnect() {
      analyserDisconnected = true
    },
    getByteTimeDomainData(buf) {
      // Emit nonzero signal ONLY when at least one active source is connected!
      const value = activeSourceCount > 0 ? 196 : 128
      buf.fill(value)
    },
  }

  const ctx = {
    state: 'running',
    destination: {},
    resume: () => Promise.resolve(),
    createAnalyser: () => analyserNode,
    createMediaElementSource: (el) => {
      let connected = false
      const node = {
        el,
        disconnected: false,
        connect() {
          if (!connected) {
            connected = true
            activeSourceCount++
          }
        },
        disconnect() {
          if (connected) {
            connected = false
            activeSourceCount--
          }
          this.disconnected = true
        },
      }
      createdSources.push(node)
      return node
    },
  }

  return {
    ctx,
    createdSources,
    getActiveSourceCount: () => activeSourceCount,
    isAnalyserDisconnected: () => analyserDisconnected,
  }
}

test('M06: VU analyser attaches to every new track element, disconnects retired sources, and cleans up on dispose', async () => {
  const mock = createMockAudioContext()
  const createdElements = []
  const timers = []

  const engine = new JukeboxAudioController({}, {
    createAudio: (src) => {
      const el = new FakeAudioElement()
      el.crossOrigin = 'anonymous'
      el.src = src
      createdElements.push(el)
      return el
    },
    createAudioContext: () => mock.ctx,
    setTimeoutFn: (fn) => {
      const id = timers.length + 1
      timers.push({ id, fn, cleared: false })
      return id
    },
    clearTimeoutFn: (id) => {
      const entry = timers.find((t) => t.id === id)
      if (entry) entry.cleared = true
    },
  })

  const flushTimers = () => {
    for (const t of [...timers]) {
      if (!t.cleared) {
        t.cleared = true
        t.fn()
      }
    }
  }

  // Track 1
  engine.playTrack({ id: 'song-1', title: 'Track 1', audioUrl: '/media/track1.mp3', duration: 180 })
  flushTimers()
  const level1 = engine.getAudioAmplitudeLevel()
  assert.ok(level1 > 0, `Expected nonzero VU level on track 1, got ${level1}`)
  assert.equal(mock.createdSources.length, 1)

  // Pause & resume must NOT create duplicate MediaElementAudioSourceNode for track 1
  engine.pauseTrack()
  assert.equal(engine.getAudioAmplitudeLevel(), 0)
  engine.resumeTrack()
  assert.ok(engine.getAudioAmplitudeLevel() > 0)
  assert.equal(mock.createdSources.length, 1)

  // Track 2 (replaces HTMLAudioElement while reusing analyserNode)
  engine.playTrack({ id: 'song-2', title: 'Track 2', audioUrl: '/media/track2.mp3', duration: 200 })
  flushTimers()
  assert.equal(mock.createdSources[0].disconnected, true, 'Track 1 source must be disconnected on switch')
  const level2 = engine.getAudioAmplitudeLevel()
  assert.ok(level2 > 0, `Expected nonzero VU level on track 2, got ${level2}`)
  assert.equal(mock.createdSources.length, 2)
  assert.equal(mock.getActiveSourceCount(), 1)

  // Dispose cleans up active source and analyser
  engine.dispose()
  assert.equal(mock.createdSources[1].disconnected, true)
  assert.equal(mock.isAnalyserDisconnected(), true)
  assert.equal(engine.getAudioAmplitudeLevel(), 0)
})

test('L01: enqueueSongWithStatus enforces 50/51 boundary and reports rejection cleanly', () => {
  let queue = []
  for (let i = 0; i < MAX_JUKEBOX_QUEUE_LENGTH; i++) {
    const res = enqueueSongWithStatus(queue, { id: `song-${i}`, audioUrl: `/audio/${i}.mp3` })
    assert.equal(res.accepted, true)
    queue = res.queue
  }
  assert.equal(queue.length, MAX_JUKEBOX_QUEUE_LENGTH)

  // Entry 51 must be refused with reason='queue_full'
  const refused = enqueueSongWithStatus(queue, { id: 'song-51', audioUrl: '/audio/51.mp3' })
  assert.equal(refused.accepted, false)
  assert.equal(refused.reason, 'queue_full')
  assert.equal(refused.queue.length, MAX_JUKEBOX_QUEUE_LENGTH)

  // Non-playable song refused with reason='not_playable'
  const nonPlayable = enqueueSongWithStatus([], { id: 'embed-1', audioUrl: null })
  assert.equal(nonPlayable.accepted, false)
  assert.equal(nonPlayable.reason, 'not_playable')
})
