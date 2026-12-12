/**
 * Deterministic Jukebox Audio Engine (client-only core)
 *
 * Uses monotonic operation IDs (`playbackOpId`) so stale timers, detached HTMLAudioElement
 * events, and superseded play() promise rejections can never affect the currently active track.
 */

export interface JukeboxTrackInput {
  id: string
  code?: string
  title: string
  audioUrl?: string | null
}

export interface JukeboxEngineState {
  isAudioPlaying: boolean
  currentSongId: string | null
  currentTime: number
  duration: number
  volume: number
  isMuted: boolean
  isRepeatEnabled: boolean
  audioSourceType: 'synth' | 'file'
  lastError: string | null
}

export type TimerHandle = ReturnType<typeof setTimeout>
export type IntervalHandle = ReturnType<typeof setInterval>

export interface JukeboxAudioDeps {
  createAudio?: (src: string) => HTMLAudioElement
  createAudioContext?: () => AudioContext | null
  setTimeoutFn?: (fn: () => void, ms: number) => TimerHandle
  clearTimeoutFn?: (id: TimerHandle) => void
  setIntervalFn?: (fn: () => void, ms: number) => IntervalHandle
  clearIntervalFn?: (id: IntervalHandle) => void
  onStateChange?: (state: JukeboxEngineState) => void
  onTrackPlay?: (song: JukeboxTrackInput) => void
}

type AudioEventEntry = {
  el: HTMLAudioElement
  type: string
  handler: EventListener
}

const LEAD_IN_DELAY_MS = 1600
const CRACKLE_AUDIO_URL = '/audio/vinyl-crackle.mp3'
const CRACKLE_BED_RATIO = 0.7

function isAbortError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && 'name' in err && (err as { name?: string }).name === 'AbortError')
}

function isNotAllowedError(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && 'name' in err && (err as { name?: string }).name === 'NotAllowedError',
  )
}

export class JukeboxAudioController {
  private state: JukeboxEngineState
  private deps: Required<Pick<JukeboxAudioDeps, 'setTimeoutFn' | 'clearTimeoutFn' | 'setIntervalFn' | 'clearIntervalFn'>> &
    Omit<JukeboxAudioDeps, 'setTimeoutFn' | 'clearTimeoutFn' | 'setIntervalFn' | 'clearIntervalFn'>

  private audioCtx: AudioContext | null = null
  private synthInterval: ReturnType<typeof setInterval> | null = null
  private synthGainNode: GainNode | null = null
  private crackleAudio: HTMLAudioElement | null = null
  private htmlAudio: HTMLAudioElement | null = null
  private htmlAudioListeners: AudioEventEntry[] = []
  private crackleFadeTimeout: ReturnType<typeof setTimeout> | null = null
  private leadInTimeout: ReturnType<typeof setTimeout> | null = null
  private currentPlayingSong: JukeboxTrackInput | null = null
  private playbackOpId = 0
  private inLeadInPhase = false

  constructor(initial: Partial<JukeboxEngineState> = {}, deps: JukeboxAudioDeps = {}) {
    this.state = {
      isAudioPlaying: false,
      currentSongId: null,
      currentTime: 0,
      duration: 30,
      volume: initial.volume ?? 0.8,
      isMuted: initial.isMuted ?? false,
      isRepeatEnabled: initial.isRepeatEnabled ?? false,
      audioSourceType: 'synth',
      lastError: null,
    }
    this.deps = {
      ...deps,
      setTimeoutFn: deps.setTimeoutFn ?? ((fn: () => void, ms: number) => setTimeout(fn, ms)),
      clearTimeoutFn: deps.clearTimeoutFn ?? ((id: TimerHandle) => clearTimeout(id)),
      setIntervalFn: deps.setIntervalFn ?? ((fn: () => void, ms: number) => setInterval(fn, ms)),
      clearIntervalFn: deps.clearIntervalFn ?? ((id: IntervalHandle) => clearInterval(id)),
    }
  }

  getState(): JukeboxEngineState {
    return { ...this.state }
  }

  private emitState() {
    this.deps.onStateChange?.({ ...this.state })
  }

  private createAudioElement(src: string): HTMLAudioElement {
    if (this.deps.createAudio) {
      return this.deps.createAudio(src)
    }
    return new Audio(src)
  }

  private getAudioContext(): AudioContext | null {
    if (typeof window === 'undefined' && !this.deps.createAudioContext) return null
    if (!this.audioCtx) {
      if (this.deps.createAudioContext) {
        this.audioCtx = this.deps.createAudioContext()
      } else {
        const AudioCtxClass =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        if (AudioCtxClass) {
          this.audioCtx = new AudioCtxClass()
        }
      }
    }
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      Promise.resolve(this.audioCtx.resume()).catch((err) => {
        if (!isAbortError(err)) {
          console.warn('[JukeboxAudio] AudioContext.resume() failed:', err)
        }
      })
    }
    return this.audioCtx
  }

  private clearTimers() {
    if (this.leadInTimeout !== null) {
      this.deps.clearTimeoutFn(this.leadInTimeout)
      this.leadInTimeout = null
    }
    if (this.crackleFadeTimeout !== null) {
      this.deps.clearTimeoutFn(this.crackleFadeTimeout)
      this.crackleFadeTimeout = null
    }
    this.inLeadInPhase = false
  }

  private detachHtmlAudio() {
    for (const entry of this.htmlAudioListeners) {
      try {
        entry.el.removeEventListener(entry.type, entry.handler)
      } catch {
        // Ignore listener detachment errors
      }
    }
    this.htmlAudioListeners = []

    if (this.htmlAudio) {
      try {
        this.htmlAudio.pause()
      } catch {
        // Ignore pause error during cleanup
      }
      this.htmlAudio = null
    }
  }

  private stopSynth() {
    if (this.synthInterval !== null) {
      this.deps.clearIntervalFn(this.synthInterval)
      this.synthInterval = null
    }
    if (this.synthGainNode) {
      try {
        this.synthGainNode.gain.setValueAtTime(0, this.audioCtx?.currentTime || 0)
      } catch {
        // Ignore audio context timing errors when stopping synth
      }
      this.synthGainNode = null
    }
  }

  private stopCrackle() {
    if (this.crackleFadeTimeout !== null) {
      this.deps.clearTimeoutFn(this.crackleFadeTimeout)
      this.crackleFadeTimeout = null
    }
    if (this.crackleAudio) {
      try {
        this.crackleAudio.pause()
      } catch {
        // Ignore pause error
      }
    }
  }

  private effectiveVolume(): number {
    return this.state.isMuted ? 0 : Math.max(0, Math.min(1, this.state.volume))
  }

  // 1. Coin Insert Chime SFX
  playCoinChime() {
    const ctx = this.getAudioContext()
    if (!ctx) return
    const vol = this.effectiveVolume()
    if (vol <= 0) return

    try {
      const now = ctx.currentTime
      const osc1 = ctx.createOscillator()
      const gain1 = ctx.createGain()
      osc1.type = 'triangle'
      osc1.frequency.setValueAtTime(1400, now)
      osc1.frequency.exponentialRampToValueAtTime(800, now + 0.08)
      gain1.gain.setValueAtTime(0.3 * vol, now)
      gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.08)
      osc1.connect(gain1)
      gain1.connect(ctx.destination)
      osc1.start(now)
      osc1.stop(now + 0.08)

      const pings = [
        { freq: 1760, time: now + 0.06, dur: 0.35 },
        { freq: 2637, time: now + 0.14, dur: 0.45 },
      ]

      for (const p of pings) {
        const osc = ctx.createOscillator()
        const gain = ctx.createGain()
        osc.type = 'sine'
        osc.frequency.setValueAtTime(p.freq, p.time)
        gain.gain.setValueAtTime(0.25 * vol, p.time)
        gain.gain.exponentialRampToValueAtTime(0.0001, p.time + p.dur)
        osc.connect(gain)
        gain.connect(ctx.destination)
        osc.start(p.time)
        osc.stop(p.time + p.dur)
      }
    } catch (err) {
      console.warn('[JukeboxAudio] playCoinChime failed:', err)
    }
  }

  // Web Audio fallback for needle drop
  private playSynthNeedleDrop(durationSeconds = 1.5) {
    const ctx = this.getAudioContext()
    if (!ctx) return
    const vol = this.effectiveVolume()
    if (vol <= 0) return

    try {
      const now = ctx.currentTime
      const sampleRate = ctx.sampleRate
      const bufferSize = Math.floor(sampleRate * durationSeconds)
      const buffer = ctx.createBuffer(1, bufferSize, sampleRate)
      const data = buffer.getChannelData(0)
      let b0 = 0
      for (let i = 0; i < bufferSize; i++) {
        const t = i / sampleRate
        const thump = Math.exp(-t * 30) * Math.sin(t * 55 * 2 * Math.PI) * 0.5
        const white = Math.random() * 2 - 1
        b0 = b0 * 0.95 + white * 0.05
        const pop = Math.random() < 0.0015 ? (Math.random() * 2 - 1) * 0.25 : 0
        data[i] = thump + (b0 * 0.2 + pop)
      }
      const noise = ctx.createBufferSource()
      noise.buffer = buffer
      const filter = ctx.createBiquadFilter()
      filter.type = 'lowpass'
      filter.frequency.setValueAtTime(850, now)
      const gain = ctx.createGain()
      gain.gain.setValueAtTime(0.28 * vol, now)
      gain.gain.exponentialRampToValueAtTime(0.001, now + durationSeconds)
      noise.connect(filter)
      filter.connect(gain)
      gain.connect(ctx.destination)
      noise.start(now)
    } catch (err) {
      console.warn('[JukeboxAudio] playSynthNeedleDrop failed:', err)
    }
  }

  // 2. Authentic Real Vinyl Needle Drop & Continuous Background Groove Crackle
  playNeedleDrop(expectedOpId: number = this.playbackOpId) {
    try {
      if (this.crackleFadeTimeout !== null) {
        this.deps.clearTimeoutFn(this.crackleFadeTimeout)
        this.crackleFadeTimeout = null
      }
      if (!this.crackleAudio) {
        this.crackleAudio = this.createAudioElement(CRACKLE_AUDIO_URL)
        this.crackleAudio.loop = true
        this.crackleAudio.preload = 'auto'
      }
      this.crackleAudio.currentTime = 0
      this.crackleAudio.volume = Math.min(1, this.effectiveVolume())

      const playPromise = this.crackleAudio.play()
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch((err) => {
          if (expectedOpId !== this.playbackOpId || isAbortError(err)) return
          console.warn('[JukeboxAudio] crackleAudio.play failed, falling back to synth needle drop:', err)
          this.playSynthNeedleDrop()
        })
      }

      this.crackleFadeTimeout = this.deps.setTimeoutFn(() => {
        this.crackleFadeTimeout = null
        if (expectedOpId !== this.playbackOpId || !this.state.isAudioPlaying) return
        if (this.crackleAudio) {
          this.crackleAudio.volume = Math.min(1, this.effectiveVolume() * CRACKLE_BED_RATIO)
        }
      }, LEAD_IN_DELAY_MS)
    } catch (err) {
      if (expectedOpId !== this.playbackOpId) return
      console.warn('[JukeboxAudio] playNeedleDrop caught error:', err)
      this.playSynthNeedleDrop()
    }
  }

  // 3. Web Audio 12-Bar Blues Synthesizer Preview Riff
  private startBluesSynth(seedKey: string, opId: number) {
    if (opId !== this.playbackOpId || !this.state.isAudioPlaying) return
    this.stopSynth()

    const ctx = this.getAudioContext()
    if (!ctx) {
      this.state.isAudioPlaying = false
      this.state.lastError = 'audio_context_unavailable'
      this.emitState()
      return
    }

    this.state.audioSourceType = 'synth'
    this.state.duration = 30
    this.state.currentTime = 0
    this.emitState()

    this.synthGainNode = ctx.createGain()
    this.synthGainNode.gain.setValueAtTime(this.effectiveVolume() * 0.22, ctx.currentTime)
    this.synthGainNode.connect(ctx.destination)

    const baseFreq = seedKey.includes('B') ? 98.0 : 110.0
    const bassRiff = [
      baseFreq,
      baseFreq * 1.25,
      baseFreq * 1.5,
      baseFreq * 1.68,
      baseFreq * 1.78,
      baseFreq * 1.68,
      baseFreq * 1.5,
      baseFreq * 1.25,
    ]

    let step = 0
    const tempoMs = 280

    const playStep = () => {
      if (opId !== this.playbackOpId || !this.state.isAudioPlaying || !this.synthGainNode || !this.audioCtx) {
        return
      }

      if (this.state.currentTime >= this.state.duration) {
        if (this.state.isRepeatEnabled) {
          this.state.currentTime = 0
          step = 0
        } else {
          this.pauseTrack()
          this.state.currentTime = 0
          this.emitState()
          return
        }
      }

      const now = this.audioCtx.currentTime
      const bassNote = bassRiff[step % bassRiff.length] ?? baseFreq

      const bassOsc = this.audioCtx.createOscillator()
      const bassGain = this.audioCtx.createGain()
      bassOsc.type = 'triangle'
      bassOsc.frequency.setValueAtTime(bassNote / 2, now)
      bassGain.gain.setValueAtTime(0.4, now)
      bassGain.gain.exponentialRampToValueAtTime(0.01, now + 0.25)
      bassOsc.connect(bassGain)
      bassGain.connect(this.synthGainNode)
      bassOsc.start(now)
      bassOsc.stop(now + 0.26)

      if (step % 2 === 0) {
        const chordPitches = [bassNote, bassNote * 1.25, bassNote * 1.5, bassNote * 1.78]
        for (const freq of chordPitches) {
          if (!this.audioCtx || !this.synthGainNode || !freq) continue
          const chordOsc = this.audioCtx.createOscillator()
          const chordGain = this.audioCtx.createGain()
          chordOsc.type = 'sawtooth'
          chordOsc.frequency.setValueAtTime(freq * 2, now)

          const chordFilter = this.audioCtx.createBiquadFilter()
          chordFilter.type = 'lowpass'
          chordFilter.frequency.setValueAtTime(1400, now)

          chordGain.gain.setValueAtTime(0.12, now)
          chordGain.gain.exponentialRampToValueAtTime(0.001, now + 0.18)

          chordOsc.connect(chordFilter)
          chordFilter.connect(chordGain)
          chordGain.connect(this.synthGainNode)

          chordOsc.start(now)
          chordOsc.stop(now + 0.2)
        }
      }

      const snareBuffer = this.audioCtx.createBuffer(
        1,
        Math.max(1, Math.floor(this.audioCtx.sampleRate * 0.08)),
        this.audioCtx.sampleRate,
      )
      const sData = snareBuffer.getChannelData(0)
      for (let i = 0; i < sData.length; i++) {
        sData[i] = (Math.random() * 2 - 1) * Math.exp(-i / (this.audioCtx.sampleRate * 0.02))
      }
      const snareSource = this.audioCtx.createBufferSource()
      snareSource.buffer = snareBuffer
      const sFilter = this.audioCtx.createBiquadFilter()
      sFilter.type = step % 4 === 2 ? 'bandpass' : 'highpass'
      sFilter.frequency.setValueAtTime(step % 4 === 2 ? 2200 : 6000, now)
      const sGain = this.audioCtx.createGain()
      sGain.gain.setValueAtTime(step % 4 === 2 ? 0.25 : 0.08, now)
      snareSource.connect(sFilter)
      sFilter.connect(sGain)
      sGain.connect(this.synthGainNode)
      snareSource.start(now)

      step++
      this.state.currentTime = this.state.currentTime + tempoMs / 1000
      this.emitState()
    }

    playStep()
    this.synthInterval = this.deps.setIntervalFn(playStep, tempoMs)
  }

  // 4. Direct Audio Playback & Transport Controls
  playTrack(song: JukeboxTrackInput) {
    // Advance operation ID FIRST so every previous timer, listener, and promise is invalidated
    const opId = ++this.playbackOpId

    this.clearTimers()
    this.stopSynth()
    this.detachHtmlAudio()

    this.currentPlayingSong = song
    this.state.currentSongId = song.id
    this.state.currentTime = 0
    this.state.lastError = null
    this.state.isAudioPlaying = true
    this.inLeadInPhase = true
    this.emitState()

    this.deps.onTrackPlay?.(song)

    // Play tactile needle drop & continuous vinyl rasp immediately
    this.playNeedleDrop(opId)

    if (song.audioUrl) {
      this.state.audioSourceType = 'file'
      const audioEl = this.createAudioElement(song.audioUrl)
      audioEl.preload = 'auto'
      // Start muted at 0 volume during the 1.6s lead-in so play() still runs synchronously inside user gesture
      audioEl.volume = 0
      this.htmlAudio = audioEl

      const onTimeUpdate: EventListener = () => {
        if (opId !== this.playbackOpId || this.htmlAudio !== audioEl) return
        if (!this.inLeadInPhase) {
          this.state.currentTime = audioEl.currentTime
        }
        if (Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
          this.state.duration = audioEl.duration
        }
        this.emitState()
      }

      const onEnded: EventListener = () => {
        if (opId !== this.playbackOpId || this.htmlAudio !== audioEl) return
        if (this.state.isRepeatEnabled) {
          audioEl.currentTime = 0
          const repeatPromise = audioEl.play()
          if (repeatPromise && typeof repeatPromise.catch === 'function') {
            repeatPromise.catch((err) => {
              if (opId !== this.playbackOpId || isAbortError(err)) return
              console.warn('[JukeboxAudio] Repeat playback failed:', err)
              this.pauseTrack()
              this.state.lastError = isNotAllowedError(err) ? 'autoplay_blocked' : 'playback_failed'
              this.emitState()
            })
          }
        } else {
          this.pauseTrack()
          this.state.currentTime = 0
          this.emitState()
        }
      }

      const onError: EventListener = (err) => {
        if (opId !== this.playbackOpId || this.htmlAudio !== audioEl) return
        console.error('[JukeboxAudio] HTML5 audio error loading song:', song.audioUrl, err)
        this.detachHtmlAudio()
        if (this.state.isAudioPlaying) {
          this.inLeadInPhase = false
          this.startBluesSynth(song.code || 'A1', opId)
        }
      }

      audioEl.addEventListener('timeupdate', onTimeUpdate)
      audioEl.addEventListener('ended', onEnded)
      audioEl.addEventListener('error', onError)
      this.htmlAudioListeners = [
        { el: audioEl, type: 'timeupdate', handler: onTimeUpdate },
        { el: audioEl, type: 'ended', handler: onEnded },
        { el: audioEl, type: 'error', handler: onError },
      ]

      // Capture browser gesture permission immediately
      const playPromise = audioEl.play()
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch((err) => {
          if (opId !== this.playbackOpId || isAbortError(err)) return
          if (isNotAllowedError(err)) {
            console.warn('[JukeboxAudio] Browser autoplay restriction blocked playback:', err)
            this.clearTimers()
            this.stopCrackle()
            this.state.isAudioPlaying = false
            this.state.lastError = 'autoplay_blocked'
            this.emitState()
            return
          }
          console.warn('[JukeboxAudio] HTML5 audio direct play failed, falling back to synth:', err)
          this.detachHtmlAudio()
          this.inLeadInPhase = false
          this.startBluesSynth(song.code || 'A1', opId)
        })
      }

      this.leadInTimeout = this.deps.setTimeoutFn(() => {
        this.leadInTimeout = null
        if (opId !== this.playbackOpId || !this.state.isAudioPlaying || this.htmlAudio !== audioEl) {
          return
        }
        this.inLeadInPhase = false
        audioEl.currentTime = 0
        audioEl.volume = this.effectiveVolume()
        this.state.currentTime = 0
        this.emitState()
      }, LEAD_IN_DELAY_MS)
    } else {
      this.state.audioSourceType = 'synth'
      this.emitState()
      this.leadInTimeout = this.deps.setTimeoutFn(() => {
        this.leadInTimeout = null
        if (opId !== this.playbackOpId || !this.state.isAudioPlaying) return
        this.inLeadInPhase = false
        this.startBluesSynth(song.code || 'A1', opId)
      }, LEAD_IN_DELAY_MS)
    }
  }

  pauseTrack() {
    // Invalidate any pending lead-in / fade timers so they can never restart sound after pause
    this.playbackOpId++
    this.clearTimers()
    this.stopSynth()
    this.stopCrackle()
    if (this.htmlAudio) {
      try {
        this.htmlAudio.pause()
      } catch {
        // Ignore pause errors
      }
    }
    this.state.isAudioPlaying = false
    this.emitState()
  }

  resumeTrack(song?: JukeboxTrackInput) {
    const targetSong = song || this.currentPlayingSong
    if (!targetSong) return

    // If no audio element is loaded for a file track, or track changed, or paused before lead-in finished, do a clean start
    if (
      (targetSong.audioUrl && (!this.htmlAudio || this.currentPlayingSong?.id !== targetSong.id)) ||
      (this.currentPlayingSong?.id !== targetSong.id)
    ) {
      this.playTrack(targetSong)
      return
    }

    const opId = ++this.playbackOpId
    this.currentPlayingSong = targetSong
    this.state.currentSongId = targetSong.id
    this.state.lastError = null
    this.state.isAudioPlaying = true
    this.inLeadInPhase = false
    this.emitState()

    if (this.htmlAudio && this.state.audioSourceType === 'file') {
      const audioEl = this.htmlAudio
      audioEl.volume = this.effectiveVolume()
      const playPromise = audioEl.play()
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch((err) => {
          if (opId !== this.playbackOpId || isAbortError(err)) return
          if (isNotAllowedError(err)) {
            this.state.isAudioPlaying = false
            this.state.lastError = 'autoplay_blocked'
            this.stopCrackle()
            this.emitState()
            return
          }
          console.warn('[JukeboxAudio] Error resuming HTML5 audio, falling back to synth:', err)
          this.detachHtmlAudio()
          this.startBluesSynth(targetSong.code || 'A1', opId)
        })
      }
      if (this.crackleAudio) {
        this.crackleAudio.volume = Math.min(1, this.effectiveVolume() * CRACKLE_BED_RATIO)
        Promise.resolve(this.crackleAudio.play()).catch(() => {
          // Auxiliary crackle failure should never interrupt music playback
        })
      }
    } else if (targetSong.audioUrl) {
      this.playTrack(targetSong)
    } else {
      this.startBluesSynth(targetSong.code || 'A1', opId)
      if (this.crackleAudio) {
        this.crackleAudio.volume = Math.min(1, this.effectiveVolume() * CRACKLE_BED_RATIO)
        Promise.resolve(this.crackleAudio.play()).catch(() => {
          // Auxiliary crackle failure should never interrupt music playback
        })
      }
    }
  }

  setVolume(newVol: number) {
    this.state.volume = Math.max(0, Math.min(1, newVol))
    this.applyVolumeToActiveNodes()
    this.emitState()
  }

  setMuted(muted: boolean) {
    this.state.isMuted = muted
    this.applyVolumeToActiveNodes()
    this.emitState()
  }

  toggleMute() {
    this.setMuted(!this.state.isMuted)
  }

  setRepeatEnabled(enabled: boolean) {
    this.state.isRepeatEnabled = enabled
    this.emitState()
  }

  toggleRepeat() {
    this.setRepeatEnabled(!this.state.isRepeatEnabled)
  }

  seek(seconds: number) {
    const safeSeconds = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
    this.state.currentTime = safeSeconds
    if (this.htmlAudio && this.state.audioSourceType === 'file') {
      this.htmlAudio.currentTime = safeSeconds
    }
    this.emitState()
  }

  dispose() {
    this.playbackOpId++
    this.clearTimers()
    this.stopSynth()
    this.detachHtmlAudio()
    if (this.crackleAudio) {
      try {
        this.crackleAudio.pause()
      } catch {
        // Ignore pause error
      }
      this.crackleAudio = null
    }
    this.state.isAudioPlaying = false
    this.emitState()
  }

  private applyVolumeToActiveNodes() {
    const vol = this.effectiveVolume()
    if (this.htmlAudio && !this.inLeadInPhase) {
      this.htmlAudio.volume = vol
    }
    if (this.crackleAudio) {
      this.crackleAudio.volume = Math.min(1, vol * (this.inLeadInPhase ? 1 : CRACKLE_BED_RATIO))
    }
    if (this.synthGainNode && this.audioCtx) {
      try {
        this.synthGainNode.gain.setValueAtTime(vol * 0.22, this.audioCtx.currentTime)
      } catch {
        // Ignore timing errors
      }
    }
  }
}
