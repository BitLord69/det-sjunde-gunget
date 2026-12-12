import test from 'node:test'
import assert from 'node:assert/strict'
import { JukeboxAudioController } from '../../app/utils/jukeboxAudioEngine.ts'

class MockAudio {
  constructor(src) {
    this.src = src
    this.loop = false
    this.preload = ''
    this.volume = 1
    this.currentTime = 0
    this.duration = 120
    this.paused = true
    this.playCalls = 0
    this.pauseCalls = 0
    this.listeners = new Map()
    this.nextPlayResult = null
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type).add(fn)
  }
  removeEventListener(type, fn) {
    this.listeners.get(type)?.delete(fn)
  }
  emit(type, payload = {}) {
    for (const fn of [...(this.listeners.get(type) || [])]) {
      fn(payload)
    }
  }
  play() {
    this.playCalls++
    this.paused = false
    if (this.nextPlayResult) {
      const res = this.nextPlayResult
      this.nextPlayResult = null
      return res
    }
    return Promise.resolve()
  }
  pause() {
    this.pauseCalls++
    this.paused = true
  }
}

class MockAudioContext {
  constructor() {
    this.state = 'running'
    this.currentTime = 0
    this.sampleRate = 44100
    this.destination = {}
    this.gainNodes = []
  }
  resume() {
    this.state = 'running'
    return Promise.resolve()
  }
  createGain() {
    const node = {
      gain: {
        value: 1,
        setValueAtTime(v) {
          this.value = v
        },
        exponentialRampToValueAtTime(v) {
          this.value = v
        },
      },
      connect() {},
    }
    this.gainNodes.push(node)
    return node
  }
  createOscillator() {
    return {
      type: 'sine',
      frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
      connect() {},
      start() {},
      stop() {},
    }
  }
  createBiquadFilter() {
    return { type: 'lowpass', frequency: { setValueAtTime() {} }, connect() {} }
  }
  createBuffer(_ch, len) {
    const data = new Float32Array(len)
    return { getChannelData: () => data }
  }
  createBufferSource() {
    return { buffer: null, connect() {}, start() {} }
  }
}

function createFakeTimers() {
  let nextId = 1
  const timeouts = new Map()
  const intervals = new Map()
  return {
    timeouts,
    intervals,
    setTimeoutFn(fn, ms) {
      const id = nextId++
      timeouts.set(id, { fn, ms })
      return id
    },
    clearTimeoutFn(id) {
      timeouts.delete(id)
    },
    setIntervalFn(fn, ms) {
      const id = nextId++
      intervals.set(id, { fn, ms })
      return id
    },
    clearIntervalFn(id) {
      intervals.delete(id)
    },
    flushAllTimeouts() {
      for (const [id, entry] of [...timeouts.entries()]) {
        timeouts.delete(id)
        entry.fn()
      }
    },
    tickIntervals() {
      for (const entry of [...intervals.values()]) {
        entry.fn()
      }
    },
  }
}

function createHarness() {
  const timers = createFakeTimers()
  const createdAudios = []
  const ctx = new MockAudioContext()
  const controller = new JukeboxAudioController(
    { volume: 0.8, isMuted: false, isRepeatEnabled: false },
    {
      createAudio: (src) => {
        const a = new MockAudio(src)
        createdAudios.push(a)
        return a
      },
      createAudioContext: () => ctx,
      setTimeoutFn: timers.setTimeoutFn,
      clearTimeoutFn: timers.clearTimeoutFn,
      setIntervalFn: timers.setIntervalFn,
      clearIntervalFn: timers.clearIntervalFn,
    },
  )
  return { controller, timers, createdAudios, ctx }
}

test('AUDIO-01: rapid track switching during 1.6s lead-in cancels stale timers & old audio cannot hijack current track', async () => {
  const { controller, timers, createdAudios } = createHarness()

  controller.playTrack({ id: 'song-1', code: 'A1', title: 'Track 1', audioUrl: '/a.mp3' })
  const track1Audio = createdAudios.find((a) => a.src === '/a.mp3')
  assert.ok(track1Audio)
  assert.equal(track1Audio.volume, 0, 'File audio starts muted during lead-in')

  // Immediately switch to Track 2 before lead-in finishes
  controller.playTrack({ id: 'song-2', code: 'A2', title: 'Track 2', audioUrl: '/b.mp3' })
  const track2Audio = createdAudios.find((a) => a.src === '/b.mp3')
  assert.ok(track2Audio)
  assert.equal(track1Audio.paused, true, 'Old track audio must be paused')
  assert.equal(track1Audio.listeners.get('timeupdate')?.size || 0, 0, 'Old listeners detached')

  // Stale events on old track do nothing
  track1Audio.currentTime = 99
  track1Audio.emit('timeupdate')
  track1Audio.emit('ended')
  assert.equal(controller.getState().currentSongId, 'song-2')
  assert.equal(controller.getState().isAudioPlaying, true)
  assert.equal(controller.getState().currentTime, 0)

  // Flush lead-in: ONLY Track 2 becomes audible
  timers.flushAllTimeouts()
  assert.equal(track1Audio.volume, 0)
  assert.equal(track2Audio.volume, 0.8)
  assert.equal(controller.getState().currentSongId, 'song-2')
})

test('AUDIO-01: pausing or stopping during lead-in prevents pending callbacks from restarting playback', () => {
  const { controller, timers, createdAudios } = createHarness()

  controller.playTrack({ id: 'synth-1', code: 'B1', title: 'Synth Track', audioUrl: null })
  assert.equal(controller.getState().isAudioPlaying, true)

  controller.pauseTrack()
  assert.equal(controller.getState().isAudioPlaying, false)
  assert.equal(timers.timeouts.size, 0, 'All lead-in & crackle timers must be cleared on pause')

  timers.flushAllTimeouts()
  assert.equal(controller.getState().isAudioPlaying, false)
  assert.equal(timers.intervals.size, 0, 'Synth interval must NOT start after pause')

  const crackle = createdAudios.find((a) => a.src.includes('vinyl-crackle'))
  assert.equal(crackle?.paused, true)
})

test('AUDIO-01: muting during lead-in keeps synth and file muted when lead-in completes', () => {
  const { controller, timers, createdAudios, ctx } = createHarness()

  controller.playTrack({ id: 'song-m', code: 'A1', title: 'Muted Track', audioUrl: '/m.mp3' })
  controller.toggleMute()
  assert.equal(controller.getState().isMuted, true)

  timers.flushAllTimeouts()
  const trackAudio = createdAudios.find((a) => a.src === '/m.mp3')
  assert.equal(trackAudio.volume, 0)

  // Now switch to synth while still muted
  const beforeCount = ctx.gainNodes.length
  controller.playTrack({ id: 'synth-m', code: 'A2', title: 'Muted Synth', audioUrl: null })
  timers.flushAllTimeouts()
  const masterSynthGain = ctx.gainNodes[beforeCount]
  assert.equal(masterSynthGain.gain.value, 0, 'Master synth gain must respect muted state')
})

test('AUDIO-02: NotAllowedError autoplay rejection resets isAudioPlaying to false instead of lying to UI', async () => {
  const timers = createFakeTimers()
  const createdAudios = []
  const origWarn = console.warn
  console.warn = () => {}
  try {
    const controller = new JukeboxAudioController(
      { volume: 0.8 },
      {
        createAudio: (src) => {
          const a = new MockAudio(src)
          if (src === '/blocked.mp3') {
            a.nextPlayResult = Promise.reject(Object.assign(new Error('Autoplay blocked'), { name: 'NotAllowedError' }))
          }
          createdAudios.push(a)
          return a
        },
        createAudioContext: () => new MockAudioContext(),
        setTimeoutFn: timers.setTimeoutFn,
        clearTimeoutFn: timers.clearTimeoutFn,
        setIntervalFn: timers.setIntervalFn,
        clearIntervalFn: timers.clearIntervalFn,
      },
    )

    controller.playTrack({ id: 'blocked', code: 'A1', title: 'Blocked', audioUrl: '/blocked.mp3' })
    await Promise.resolve()
    await Promise.resolve()

    assert.equal(controller.getState().isAudioPlaying, false)
    assert.equal(controller.getState().lastError, 'autoplay_blocked')
  } finally {
    console.warn = origWarn
  }
})

test('AUDIO-02: superseded play() rejection from Track 1 does NOT start synth over Track 2', async () => {
  const timers = createFakeTimers()
  let rejectTrack1
  const origWarn = console.warn
  console.warn = () => {}
  try {
    const controller = new JukeboxAudioController(
      { volume: 0.8 },
      {
        createAudio: (src) => {
          const a = new MockAudio(src)
          if (src === '/slow-fail.mp3') {
            a.nextPlayResult = new Promise((_, reject) => {
              rejectTrack1 = reject
            })
          }
          return a
        },
        createAudioContext: () => new MockAudioContext(),
        setTimeoutFn: timers.setTimeoutFn,
        clearTimeoutFn: timers.clearTimeoutFn,
        setIntervalFn: timers.setIntervalFn,
        clearIntervalFn: timers.clearIntervalFn,
      },
    )

    controller.playTrack({ id: 't1', code: 'A1', title: 'T1', audioUrl: '/slow-fail.mp3' })
    controller.playTrack({ id: 't2', code: 'A2', title: 'T2', audioUrl: '/good.mp3' })

    // Now Track 1's old promise rejects with a network error
    rejectTrack1(new Error('Network failure on old track'))
    await Promise.resolve()
    await Promise.resolve()

    assert.equal(controller.getState().currentSongId, 't2')
    assert.equal(controller.getState().audioSourceType, 'file')
    assert.equal(timers.intervals.size, 0, 'Stale Track 1 error must NOT launch synth')
  } finally {
    console.warn = origWarn
  }
})

test('AUDIO-01 & AUDIO-02: repeat on/off, seeking, and clean dispose', async () => {
  const { controller, timers, createdAudios } = createHarness()

  controller.playTrack({ id: 's1', code: 'A1', title: 'S1', audioUrl: '/s1.mp3' })
  timers.flushAllTimeouts()
  const audio = createdAudios.find((a) => a.src === '/s1.mp3')

  // Seeking updates state & audio element
  controller.seek(42)
  assert.equal(controller.getState().currentTime, 42)
  assert.equal(audio.currentTime, 42)

  // With repeat enabled, ended restarts playback
  controller.toggleRepeat()
  const beforePlayCalls = audio.playCalls
  audio.emit('ended')
  assert.equal(audio.currentTime, 0)
  assert.equal(audio.playCalls, beforePlayCalls + 1)

  // With repeat disabled, ended pauses & resets to 0
  controller.toggleRepeat()
  audio.emit('ended')
  assert.equal(controller.getState().isAudioPlaying, false)
  assert.equal(controller.getState().currentTime, 0)

  // Dispose cleans everything
  controller.dispose()
  assert.equal(timers.timeouts.size, 0)
  assert.equal(timers.intervals.size, 0)
})
