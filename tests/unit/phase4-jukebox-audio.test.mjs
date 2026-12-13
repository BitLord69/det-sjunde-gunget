import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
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
    this.readyState = 4
    this.networkState = 1
    this.error = null
    this.playCalls = 0
    this.pauseCalls = 0
    this.loadCalls = 0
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
  removeAttribute(name) {
    if (name === 'src') this.src = ''
  }
  load() {
    this.loadCalls++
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
    this.oscillatorStarts = 0
    this.bufferSourceStarts = 0
  }
  resume() {
    this.state = 'running'
    return Promise.resolve()
  }
  createGain() {
    return {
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
  }
  createOscillator() {
    const ctx = this
    return {
      type: 'sine',
      frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
      connect() {},
      start() {
        ctx.oscillatorStarts++
      },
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
    const ctx = this
    return {
      buffer: null,
      connect() {},
      start() {
        ctx.bufferSourceStarts++
      },
    }
  }
}

function createFakeTimers() {
  let nextId = 1
  const timeouts = new Map()
  return {
    timeouts,
    setTimeoutFn(fn, ms) {
      const id = nextId++
      timeouts.set(id, { fn, ms })
      return id
    },
    clearTimeoutFn(id) {
      timeouts.delete(id)
    },
    flushAllTimeouts() {
      for (const [id, entry] of [...timeouts.entries()]) {
        timeouts.delete(id)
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
    },
  )
  return { controller, timers, createdAudios, ctx }
}

test('JB-01 / BW-01: constructor creates ZERO audio elements and starts idle with 0 duration (no fake 30s)', () => {
  const { controller, createdAudios } = createHarness()
  const state = controller.getState()
  assert.equal(createdAudios.length, 0)
  assert.equal(state.status, 'idle')
  assert.equal(state.isAudioPlaying, false)
  assert.equal(state.isLoading, false)
  assert.equal(state.duration, 0)
  assert.equal(state.currentTime, 0)
  assert.equal(state.lastError, null)
})

test('JB-02 & JB-03: real playback enters loading during lead-in, transitions to playing only after real play() resolves, and preserves vinyl crackle & coin chime SFX', async () => {
  const { controller, timers, createdAudios, ctx } = createHarness()

  // Coin chime SFX preserved
  controller.playCoinChime()
  assert.ok(ctx.oscillatorStarts > 0, 'Mechanical coin chime SFX must remain functional')

  controller.playTrack({ id: 'song-1', code: 'A1', title: 'Track 1', audioUrl: '/a.mp3' })

  // Immediately after click: LOADING, NOT playing (needle drop / crackle must not masquerade as PLAYING)
  assert.equal(controller.getState().status, 'loading')
  assert.equal(controller.getState().isAudioPlaying, false)
  assert.equal(controller.getState().isLoading, true)

  const crackle = createdAudios.find((a) => a.src.includes('vinyl-crackle'))
  const track1 = createdAudios.find((a) => a.src === '/a.mp3')
  assert.ok(crackle, 'Vinyl crackle SFX element created on Play')
  assert.equal(crackle.preload, 'none')
  assert.ok(track1)
  assert.equal(track1.preload, 'none')
  assert.equal(track1.volume, 0, 'Track starts muted during 1.6s vinyl lead-in')

  // Wait for play() promise microtask, then finish lead-in
  await Promise.resolve()
  timers.flushAllTimeouts()

  assert.equal(controller.getState().status, 'playing')
  assert.equal(controller.getState().isAudioPlaying, true)
  assert.equal(track1.volume, 0.8)
  assert.ok(crackle.volume < 0.8 && crackle.volume > 0, 'Crackle fades to background bed ratio')
})

test('JB-18 / AUDIO-01: rapid track switching during lead-in cancels stale timers & old audio cannot hijack current track', async () => {
  const { controller, timers, createdAudios } = createHarness()

  controller.playTrack({ id: 'song-1', code: 'A1', title: 'Track 1', audioUrl: '/a.mp3' })
  const track1Audio = createdAudios.find((a) => a.src === '/a.mp3')
  assert.ok(track1Audio)

  // Immediately switch to Track 2 before lead-in finishes
  controller.playTrack({ id: 'song-2', code: 'A2', title: 'Track 2', audioUrl: '/b.mp3' })
  const track2Audio = createdAudios.find((a) => a.src === '/b.mp3')
  assert.ok(track2Audio)
  assert.equal(track1Audio.paused, true, 'Old track audio must be paused')
  assert.equal(track1Audio.src, '', 'Old track src must be cleared to abort in-flight downloads')
  assert.equal(track1Audio.listeners.get('timeupdate')?.size || 0, 0, 'Old listeners detached')

  // Stale events on old track do nothing
  track1Audio.currentTime = 99
  track1Audio.emit('timeupdate')
  track1Audio.emit('ended')
  assert.equal(controller.getState().currentSongId, 'song-2')
  assert.equal(controller.getState().currentTime, 0)

  await Promise.resolve()
  timers.flushAllTimeouts()
  assert.equal(track2Audio.volume, 0.8)
  assert.equal(controller.getState().status, 'playing')
  assert.equal(controller.getState().currentSongId, 'song-2')
})

test('JB-12 & JB-26: missing audioUrl enters unavailable state with NO synthetic music, NO crackle loop, and NO fake duration', () => {
  const { controller, timers, createdAudios, ctx } = createHarness()
  const oscBefore = ctx.oscillatorStarts

  controller.playTrack({ id: 'no-audio', code: 'B2', title: 'No Audio Track', audioUrl: null })

  assert.equal(controller.getState().status, 'unavailable')
  assert.equal(controller.getState().isAudioPlaying, false)
  assert.equal(controller.getState().lastError, 'unavailable')
  assert.equal(controller.getState().duration, 0)
  assert.equal(createdAudios.length, 0, 'No audio elements created for missing recording')
  assert.equal(timers.timeouts.size, 0, 'No timers scheduled for missing recording')
  assert.equal(ctx.oscillatorStarts, oscBefore, 'No synthetic music oscillators created')
})

test('JB-13, JB-14 & JB-26: HTTP load failure and decode failure stop crackle, report error, NEVER start synthetic music, and allow clean retry', async () => {
  const { controller, timers, createdAudios, ctx } = createHarness()
  const origErr = console.error
  console.error = () => {}
  try {
    const oscBefore = ctx.oscillatorStarts
    controller.playTrack({ id: 'broken-1', code: 'A1', title: 'Broken', audioUrl: '/broken-403.mp3' })
    const brokenAudio = createdAudios.find((a) => a.src === '/broken-403.mp3')
    brokenAudio.error = { code: 4, message: 'MEDIA_ERR_SRC_NOT_SUPPORTED' }
    brokenAudio.emit('error')

    assert.equal(controller.getState().status, 'error')
    assert.equal(controller.getState().isAudioPlaying, false)
    assert.equal(controller.getState().lastError, 'load_failed')
    assert.equal(controller.getState().currentTime, 0)
    assert.equal(timers.timeouts.size, 0, 'Pending timers cleared on error')
    assert.equal(ctx.oscillatorStarts, oscBefore, 'No synthetic music started on load error')
    const crackle = createdAudios.find((a) => a.src.includes('vinyl-crackle'))
    assert.equal(crackle?.paused, true, 'Crackle must stop when playback fails')

    // Decode failure classification (code 3)
    controller.playTrack({ id: 'corrupt-1', code: 'A2', title: 'Corrupt', audioUrl: '/corrupt.mp3' })
    const corruptAudio = createdAudios.find((a) => a.src === '/corrupt.mp3')
    corruptAudio.error = { code: 3, message: 'MEDIA_ERR_DECODE' }
    corruptAudio.emit('error')
    assert.equal(controller.getState().status, 'error')
    assert.equal(controller.getState().lastError, 'decode_failed')

    // Retry while loading does not spawn duplicate audio elements (BW-11)
    controller.retryTrack({ id: 'corrupt-1', code: 'A2', title: 'Corrupt', audioUrl: '/corrupt.mp3' })
    const countAfterFirstRetry = createdAudios.filter((a) => a.src === '/corrupt.mp3').length
    controller.retryTrack({ id: 'corrupt-1', code: 'A2', title: 'Corrupt', audioUrl: '/corrupt.mp3' })
    const countAfterSecondRetry = createdAudios.filter((a) => a.src === '/corrupt.mp3').length
    assert.equal(countAfterSecondRetry, countAfterFirstRetry, 'Duplicate retry while loading must be ignored')
  } finally {
    console.error = origErr
  }
})

test('JB-04, JB-05 & BW-06: pauseTrack() and resumeTrack() reuse the existing buffered HTMLAudioElement without re-downloading', async () => {
  const { controller, timers, createdAudios } = createHarness()

  controller.playTrack({ id: 'song-resume', code: 'A1', title: 'Resume Track', audioUrl: '/resume.mp3' })
  await Promise.resolve()
  timers.flushAllTimeouts()

  const resumeAudiosBefore = createdAudios.filter((a) => a.src === '/resume.mp3')
  assert.equal(resumeAudiosBefore.length, 1)
  const audio = resumeAudiosBefore[0]
  audio.duration = 6
  audio.currentTime = 1.2
  audio.emit('timeupdate')
  assert.equal(controller.getState().currentTime, 1.2)

  controller.pauseTrack()
  assert.equal(controller.getState().status, 'paused')
  assert.equal(controller.getState().isAudioPlaying, false)

  controller.resumeTrack()
  await Promise.resolve()
  assert.equal(controller.getState().status, 'playing')
  assert.equal(controller.getState().isAudioPlaying, true)

  // Must NOT create a second HTMLAudioElement for the same track
  const resumeAudiosAfter = createdAudios.filter((a) => a.src === '/resume.mp3')
  assert.equal(resumeAudiosAfter.length, 1, 'Resume must reuse existing buffered HTMLAudioElement')

  // Subsequent timeupdate & ended events continue to work after resume
  audio.currentTime = 2.5
  audio.emit('timeupdate')
  assert.equal(controller.getState().currentTime, 2.5)

  audio.emit('ended')
  assert.equal(controller.getState().status, 'ended')
  assert.equal(controller.getState().isAudioPlaying, false)
  assert.equal(controller.getState().currentTime, 0)
})

test('AUDIO-02: NotAllowedError autoplay rejection sets paused + autoplay_blocked without false playing state', async () => {
  const timers = createFakeTimers()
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
          return a
        },
        createAudioContext: () => new MockAudioContext(),
        setTimeoutFn: timers.setTimeoutFn,
        clearTimeoutFn: timers.clearTimeoutFn,
      },
    )

    controller.playTrack({ id: 'blocked', code: 'A1', title: 'Blocked', audioUrl: '/blocked.mp3' })
    await Promise.resolve()
    await Promise.resolve()

    assert.equal(controller.getState().isAudioPlaying, false)
    assert.equal(controller.getState().status, 'paused')
    assert.equal(controller.getState().lastError, 'autoplay_blocked')
  } finally {
    console.warn = origWarn
  }
})

test('JB-20: superseded play() rejection from Track 1 does NOT overwrite Track 2 state or show error', async () => {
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
      },
    )

    controller.playTrack({ id: 't1', code: 'A1', title: 'T1', audioUrl: '/slow-fail.mp3' })
    controller.playTrack({ id: 't2', code: 'A2', title: 'T2', audioUrl: '/good.mp3' })

    rejectTrack1(new Error('Network failure on old track'))
    await Promise.resolve()
    await Promise.resolve()
    timers.flushAllTimeouts()

    assert.equal(controller.getState().currentSongId, 't2')
    assert.equal(controller.getState().status, 'playing')
    assert.equal(controller.getState().lastError, null)
  } finally {
    console.warn = origWarn
  }
})

test('JB-26: production jukebox source contains zero references to removed synthetic replacement music', () => {
  const engineSrc = fs.readFileSync(path.resolve('app/utils/jukeboxAudioEngine.ts'), 'utf-8')
  const musicPageSrc = fs.readFileSync(path.resolve('app/pages/music.vue'), 'utf-8')
  for (const forbidden of ['startBluesSynth', 'stopSynth', 'Blues Preview Groove', 'synthGainNode', 'synthInterval']) {
    assert.equal(engineSrc.includes(forbidden), false, `Engine must not contain ${forbidden}`)
    assert.equal(musicPageSrc.includes(forbidden), false, `music.vue must not contain ${forbidden}`)
  }
})
