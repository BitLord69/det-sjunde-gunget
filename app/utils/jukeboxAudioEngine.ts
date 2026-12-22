/**
 * Deterministic Jukebox Audio Engine (client-only core)
 *
 * Responsibilities are strictly separated:
 *  - Real Music Engine: plays exclusively actual configured audio recordings via HTMLAudioElement.
 *  - Jukebox Effects Engine: authentic vinyl crackle, needle drop, and mechanical coin chime SFX.
 *  - Playback State: accurately reflects idle, loading, playing, paused, ended, error, and unavailable.
 *
 * Uses monotonic operation IDs (`playbackOpId`) so stale timers, detached HTMLAudioElement
 * events, and superseded play() promise rejections can never affect the currently active track.
 */

export type JukeboxPlaybackStatus =
  | 'idle'
  | 'loading'
  | 'playing'
  | 'paused'
  | 'ended'
  | 'error'
  | 'unavailable'

export type JukeboxAudioErrorCode =
  | 'unavailable'
  | 'load_failed'
  | 'decode_failed'
  | 'autoplay_blocked'
  | 'playback_failed'

export interface JukeboxTrackInput {
  id: string
  code?: string
  title: string
  audioUrl?: string | null
  duration?: number | null
}

export interface JukeboxEngineState {
  status: JukeboxPlaybackStatus
  isAudioPlaying: boolean
  isLoading: boolean
  currentSongId: string | null
  currentTime: number
  duration: number
  volume: number
  isMuted: boolean
  isRepeatEnabled: boolean
  lastError: JukeboxAudioErrorCode | null
}

export type TimerHandle = ReturnType<typeof setTimeout>

export interface JukeboxAudioDeps {
  createAudio?: (src: string) => HTMLAudioElement
  createAudioContext?: () => AudioContext | null
  setTimeoutFn?: (fn: () => void, ms: number) => TimerHandle
  clearTimeoutFn?: (id: TimerHandle) => void
  onStateChange?: (state: JukeboxEngineState) => void
  onTrackPlay?: (song: JukeboxTrackInput) => void
  onTrackEnded?: (song: JukeboxTrackInput | null) => void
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

function sanitizeDuration(value?: number | null): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function classifyMediaError(mediaErr: MediaError | null | undefined): JukeboxAudioErrorCode {
  // MediaError.MEDIA_ERR_DECODE === 3
  if (mediaErr && mediaErr.code === 3) {
    return 'decode_failed'
  }
  return 'load_failed'
}

export class JukeboxAudioController {
  private state: JukeboxEngineState
  private deps: Required<Pick<JukeboxAudioDeps, 'setTimeoutFn' | 'clearTimeoutFn'>> &
    Omit<JukeboxAudioDeps, 'setTimeoutFn' | 'clearTimeoutFn'>

  // Mechanical / vinyl SFX resources (never used for musical replacement)
  private audioCtx: AudioContext | null = null
  private crackleAudio: HTMLAudioElement | null = null
  private crackleFadeTimeout: TimerHandle | null = null
  private analyserNode: AnalyserNode | null = null
  private analyserBuffer: Uint8Array<ArrayBuffer> | null = null
  private attachedMediaElements = new WeakMap<HTMLAudioElement, MediaElementAudioSourceNode>()

  // Real music HTMLAudioElement resources
  private htmlAudio: HTMLAudioElement | null = null
  private htmlAudioListeners: AudioEventEntry[] = []
  private leadInTimeout: TimerHandle | null = null
  private currentPlayingSong: JukeboxTrackInput | null = null
  private playbackOpId = 0
  private inLeadInPhase = false
  private playConfirmed = false

  constructor(initial: Partial<JukeboxEngineState> = {}, deps: JukeboxAudioDeps = {}) {
    this.state = {
      status: 'idle',
      isAudioPlaying: false,
      isLoading: false,
      currentSongId: null,
      currentTime: 0,
      duration: 0,
      volume: initial.volume ?? 0.8,
      isMuted: initial.isMuted ?? false,
      isRepeatEnabled: initial.isRepeatEnabled ?? false,
      lastError: null,
    }
    this.deps = {
      ...deps,
      setTimeoutFn: deps.setTimeoutFn ?? ((fn: () => void, ms: number) => setTimeout(fn, ms)),
      clearTimeoutFn: deps.clearTimeoutFn ?? ((id: TimerHandle) => clearTimeout(id)),
    }
  }

  getState(): JukeboxEngineState {
    return { ...this.state }
  }

  private emitState() {
    this.state.isAudioPlaying = this.state.status === 'playing'
    this.state.isLoading = this.state.status === 'loading'
    this.deps.onStateChange?.({ ...this.state })
  }

  private createAudioElement(src: string): HTMLAudioElement {
    if (this.deps.createAudio) {
      return this.deps.createAudio(src)
    }
    const audio = new Audio()
    audio.preload = 'none'
    // Enable CORS for same-origin or Vercel Blob storage URLs so Web Audio VU analysis works safely
    if (this.isCorsSafeAudioUrl(src)) {
      audio.crossOrigin = 'anonymous'
    }
    audio.src = src
    return audio
  }

  private isCorsSafeAudioUrl(src: string): boolean {
    if (typeof window === 'undefined') return false
    try {
      const parsed = new URL(src, window.location.origin)
      if (parsed.origin === window.location.origin) return true
      if (parsed.hostname.endsWith('.public.blob.vercel-storage.com')) return true
      return false
    } catch {
      return false
    }
  }

  private attachAnalyserIfSupported(audioEl: HTMLAudioElement) {
    if ((typeof window === 'undefined' && !this.deps.createAudioContext) || !audioEl.crossOrigin) return
    const ctx = this.getAudioContext()
    if (!ctx || typeof ctx.createMediaElementSource !== 'function' || typeof ctx.createAnalyser !== 'function') return
    try {
      if (!this.analyserNode) {
        const analyser = ctx.createAnalyser()
        analyser.fftSize = 256
        analyser.smoothingTimeConstant = 0.78
        analyser.connect(ctx.destination)
        this.analyserNode = analyser
        this.analyserBuffer = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount))
      }
      if (!this.attachedMediaElements.has(audioEl)) {
        const source = ctx.createMediaElementSource(audioEl)
        source.connect(this.analyserNode)
        this.attachedMediaElements.set(audioEl, source)
      }
    } catch {
      // Never break playback if Web Audio attachment is unavailable or restricted
    }
  }

  /**
   * Returns real-time RMS audio amplitude (0..1) from the Web Audio AnalyserNode
   * when playing a compatible direct recording, or 0 when paused/stopped/unavailable.
   */
  getAudioAmplitudeLevel(): number {
    if (this.state.status !== 'playing' || !this.htmlAudio) return 0
    if (!this.attachedMediaElements.has(this.htmlAudio)) {
      this.attachAnalyserIfSupported(this.htmlAudio)
    }
    if (!this.analyserNode || !this.analyserBuffer) return 0
    try {
      this.analyserNode.getByteTimeDomainData(this.analyserBuffer)
      let sumSquares = 0
      for (let i = 0; i < this.analyserBuffer.length; i++) {
        const norm = (this.analyserBuffer[i]! - 128) / 128
        sumSquares += norm * norm
      }
      const rms = Math.sqrt(sumSquares / this.analyserBuffer.length)
      return Math.max(0, Math.min(1, rms * 2.6))
    } catch {
      return 0
    }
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
      const oldAudio = this.htmlAudio
      this.htmlAudio = null
      const attachedSource = this.attachedMediaElements.get(oldAudio)
      if (attachedSource) {
        try {
          attachedSource.disconnect()
        } catch {
          // Ignore disconnect error on mock or already-disconnected node
        }
        this.attachedMediaElements.delete(oldAudio)
      }
      try {
        oldAudio.pause()
      } catch {
        // Ignore pause error during cleanup
      }
      // Abort any in-flight network download on the discarded element
      try {
        if (typeof oldAudio.removeAttribute === 'function') {
          oldAudio.removeAttribute('src')
        }
        if (typeof oldAudio.load === 'function') {
          oldAudio.load()
        }
      } catch {
        // Ignore cleanup errors on mock or detached audio elements
      }
    }
    this.playConfirmed = false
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

  // =========================================================================
  // JUKEBOX EFFECTS ENGINE (Mechanical Coin Chime, Needle Drop, Vinyl Crackle)
  // =========================================================================

  /** Mechanical coin insert chime SFX */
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

  /** Mechanical needle-drop acoustic thump fallback if local crackle MP3 cannot play */
  private playMechanicalNeedleDropFallback(durationSeconds = 1.5) {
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
      console.warn('[JukeboxAudio] playMechanicalNeedleDropFallback failed:', err)
    }
  }

  /** Authentic local vinyl needle drop & groove crackle SFX (/audio/vinyl-crackle.mp3) */
  playNeedleDrop(expectedOpId: number = this.playbackOpId) {
    try {
      if (this.crackleFadeTimeout !== null) {
        this.deps.clearTimeoutFn(this.crackleFadeTimeout)
        this.crackleFadeTimeout = null
      }
      if (!this.crackleAudio) {
        this.crackleAudio = this.createAudioElement(CRACKLE_AUDIO_URL)
        this.crackleAudio.loop = true
        this.crackleAudio.preload = 'none'
      }
      this.crackleAudio.currentTime = 0
      this.crackleAudio.volume = Math.min(1, this.effectiveVolume())

      const playPromise = this.crackleAudio.play()
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch((err) => {
          if (expectedOpId !== this.playbackOpId || isAbortError(err)) return
          console.warn('[JukeboxAudio] crackleAudio.play failed, using mechanical needle drop:', err)
          this.playMechanicalNeedleDropFallback()
        })
      }

      this.crackleFadeTimeout = this.deps.setTimeoutFn(() => {
        this.crackleFadeTimeout = null
        if (
          expectedOpId !== this.playbackOpId ||
          (this.state.status !== 'playing' && this.state.status !== 'loading')
        ) {
          return
        }
        if (this.crackleAudio) {
          this.crackleAudio.volume = Math.min(1, this.effectiveVolume() * CRACKLE_BED_RATIO)
        }
      }, LEAD_IN_DELAY_MS)
    } catch (err) {
      if (expectedOpId !== this.playbackOpId) return
      console.warn('[JukeboxAudio] playNeedleDrop caught error:', err)
      this.playMechanicalNeedleDropFallback()
    }
  }

  // =========================================================================
  // REAL MUSIC ENGINE (Actual Recordings Only — No Synthetic Fallback)
  // =========================================================================

  private activateAudiblePlayback(audioEl: HTMLAudioElement, opId: number, resetToStart: boolean) {
    if (opId !== this.playbackOpId || this.htmlAudio !== audioEl) return
    if (this.state.status === 'paused' || this.state.status === 'error' || this.state.status === 'unavailable') {
      return
    }
    this.inLeadInPhase = false
    if (resetToStart) {
      try {
        audioEl.currentTime = 0
      } catch {
        // Ignore seek error before metadata is available
      }
      this.state.currentTime = 0
    }
    audioEl.volume = this.effectiveVolume()
    if (this.crackleAudio) {
      this.crackleAudio.volume = Math.min(1, this.effectiveVolume() * CRACKLE_BED_RATIO)
    }
    this.state.status = 'playing'
    this.state.lastError = null
    this.emitState()
  }

  private handlePlaybackFailure(opId: number, errorCode: JukeboxAudioErrorCode, nextStatus: JukeboxPlaybackStatus = 'error') {
    if (opId !== this.playbackOpId) return
    this.clearTimers()
    this.stopCrackle()
    if (nextStatus === 'error' || nextStatus === 'unavailable') {
      this.detachHtmlAudio()
    } else if (this.htmlAudio) {
      try {
        this.htmlAudio.pause()
      } catch {
        // Ignore pause error
      }
    }
    this.state.status = nextStatus
    this.state.currentTime = 0
    this.state.lastError = errorCode
    this.emitState()
  }

  playTrack(song: JukeboxTrackInput) {
    // Advance operation ID FIRST so every previous timer, listener, and promise is invalidated
    const opId = ++this.playbackOpId

    this.clearTimers()
    this.stopCrackle()
    this.detachHtmlAudio()

    this.currentPlayingSong = song
    this.state.currentSongId = song.id
    this.state.currentTime = 0
    this.state.duration = sanitizeDuration(song.duration)
    this.state.lastError = null

    const trimmedUrl = typeof song.audioUrl === 'string' ? song.audioUrl.trim() : ''
    if (!trimmedUrl) {
      this.state.status = 'unavailable'
      this.state.lastError = 'unavailable'
      this.emitState()
      return
    }

    // Enter LOADING state — never report PLAYING until real recording playback is confirmed
    this.state.status = 'loading'
    this.inLeadInPhase = true
    this.playConfirmed = false
    this.emitState()

    this.deps.onTrackPlay?.(song)

    // Play tactile needle drop & vinyl groove lead-in
    this.playNeedleDrop(opId)

    const audioEl = this.createAudioElement(trimmedUrl)
    audioEl.preload = 'none'
    // Start muted at 0 volume during the 1.6s lead-in so play() still runs synchronously inside user gesture
    audioEl.volume = 0
    this.htmlAudio = audioEl

    const onLoadedMetadata: EventListener = () => {
      if (this.htmlAudio !== audioEl || opId !== this.playbackOpId) return
      if (Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
        this.state.duration = audioEl.duration
        this.emitState()
      }
    }

    const onPlaying: EventListener = () => {
      if (this.htmlAudio !== audioEl || opId !== this.playbackOpId) return
      this.playConfirmed = true
      if (!this.inLeadInPhase && this.state.status !== 'playing') {
        this.activateAudiblePlayback(audioEl, opId, false)
      }
    }

    const onWaiting: EventListener = () => {
      if (this.htmlAudio !== audioEl || opId !== this.playbackOpId) return
      if (this.state.status === 'playing') {
        this.state.status = 'loading'
        this.emitState()
      }
    }

    const onTimeUpdate: EventListener = () => {
      if (this.htmlAudio !== audioEl || opId !== this.playbackOpId) return
      if (!this.inLeadInPhase && this.state.status === 'playing') {
        this.state.currentTime = audioEl.currentTime
      }
      if (Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
        this.state.duration = audioEl.duration
      }
      this.emitState()
    }

    const onEnded: EventListener = () => {
      if (this.htmlAudio !== audioEl || opId !== this.playbackOpId) return
      const endedOpId = this.playbackOpId
      if (this.state.isRepeatEnabled) {
        audioEl.currentTime = 0
        const repeatPromise = audioEl.play()
        if (repeatPromise && typeof repeatPromise.catch === 'function') {
          repeatPromise.catch((err) => {
            if (endedOpId !== this.playbackOpId || isAbortError(err)) return
            console.warn('[JukeboxAudio] Repeat playback failed:', err)
            if (isNotAllowedError(err)) {
              this.handlePlaybackFailure(endedOpId, 'autoplay_blocked', 'paused')
            } else {
              this.handlePlaybackFailure(endedOpId, 'playback_failed', 'error')
            }
          })
        }
      } else {
        this.clearTimers()
        this.stopCrackle()
        try {
          audioEl.pause()
        } catch {
          // Ignore pause error
        }
        this.state.status = 'ended'
        this.state.currentTime = 0
        this.emitState()
        if (endedOpId === this.playbackOpId) {
          this.deps.onTrackEnded?.(this.currentPlayingSong)
        }
      }
    }

    const onError: EventListener = () => {
      if (this.htmlAudio !== audioEl || opId !== this.playbackOpId) return
      const mediaErr = audioEl.error
      console.error('[JukeboxAudio] HTML5 audio error loading song:', trimmedUrl, {
        code: mediaErr?.code ?? null,
        message: mediaErr?.message || null,
        readyState: audioEl.readyState,
        networkState: audioEl.networkState,
      })
      this.handlePlaybackFailure(opId, classifyMediaError(mediaErr), 'error')
    }

    audioEl.addEventListener('loadedmetadata', onLoadedMetadata)
    audioEl.addEventListener('playing', onPlaying)
    audioEl.addEventListener('waiting', onWaiting)
    audioEl.addEventListener('timeupdate', onTimeUpdate)
    audioEl.addEventListener('ended', onEnded)
    audioEl.addEventListener('error', onError)
    this.htmlAudioListeners = [
      { el: audioEl, type: 'loadedmetadata', handler: onLoadedMetadata },
      { el: audioEl, type: 'playing', handler: onPlaying },
      { el: audioEl, type: 'waiting', handler: onWaiting },
      { el: audioEl, type: 'timeupdate', handler: onTimeUpdate },
      { el: audioEl, type: 'ended', handler: onEnded },
      { el: audioEl, type: 'error', handler: onError },
    ]

    // Capture browser gesture permission immediately inside user action
    const playPromise = audioEl.play()
    if (playPromise && typeof playPromise.then === 'function') {
      playPromise.then(
        () => {
          if (opId !== this.playbackOpId || this.htmlAudio !== audioEl) return
          this.playConfirmed = true
          if (!this.inLeadInPhase && this.state.status !== 'playing') {
            this.activateAudiblePlayback(audioEl, opId, true)
          }
        },
        (err) => {
          if (opId !== this.playbackOpId || isAbortError(err)) return
          if (isNotAllowedError(err)) {
            console.warn('[JukeboxAudio] Browser autoplay restriction blocked playback:', err)
            this.handlePlaybackFailure(opId, 'autoplay_blocked', 'paused')
            return
          }
          console.warn('[JukeboxAudio] HTML5 audio playback failed:', err)
          this.handlePlaybackFailure(opId, classifyMediaError(audioEl.error), 'error')
        },
      )
    } else {
      // Non-promise play() (legacy environments)
      this.playConfirmed = true
    }

    this.leadInTimeout = this.deps.setTimeoutFn(() => {
      this.leadInTimeout = null
      if (opId !== this.playbackOpId || this.htmlAudio !== audioEl) return
      if (this.state.status !== 'loading') return
      this.inLeadInPhase = false
      if (this.playConfirmed) {
        this.activateAudiblePlayback(audioEl, opId, true)
      }
      // If play() has not resolved yet (e.g. slow network / buffering), stay in 'loading'
      // until the play() promise resolves or 'playing' event fires.
    }, LEAD_IN_DELAY_MS)
  }

  /**
   * Deliberate visitor-initiated retry for the currently selected song.
   * Ignores duplicate clicks while a loading attempt is already in progress.
   */
  retryTrack(song?: JukeboxTrackInput) {
    const targetSong = song || this.currentPlayingSong
    if (!targetSong) return
    if (this.state.status === 'loading' && this.currentPlayingSong?.id === targetSong.id) {
      return
    }
    this.playTrack(targetSong)
  }

  pauseTrack() {
    // Invalidate any pending lead-in / fade timers so they can never restart sound after pause
    this.playbackOpId++
    this.clearTimers()
    this.stopCrackle()
    if (this.htmlAudio) {
      try {
        this.htmlAudio.pause()
      } catch {
        // Ignore pause errors
      }
    }
    if (this.state.status === 'playing' || this.state.status === 'loading') {
      this.state.status = 'paused'
    }
    this.emitState()
  }

  resumeTrack(song?: JukeboxTrackInput) {
    const targetSong = song || this.currentPlayingSong
    if (!targetSong) return

    const trimmedUrl = typeof targetSong.audioUrl === 'string' ? targetSong.audioUrl.trim() : ''
    if (!trimmedUrl) {
      this.playTrack(targetSong)
      return
    }

    // Prevent duplicate simultaneous loads when already loading the same song
    if (this.state.status === 'loading' && this.currentPlayingSong?.id === targetSong.id) {
      return
    }

    // Reuse existing buffered HTMLAudioElement when resuming a paused or ended track
    const canReuseElement =
      Boolean(this.htmlAudio) &&
      this.currentPlayingSong?.id === targetSong.id &&
      (this.state.status === 'paused' || this.state.status === 'ended') &&
      this.playConfirmed

    if (!canReuseElement || !this.htmlAudio) {
      this.playTrack(targetSong)
      return
    }

    const opId = ++this.playbackOpId
    const audioEl = this.htmlAudio
    this.currentPlayingSong = targetSong
    this.state.currentSongId = targetSong.id
    this.state.lastError = null
    this.inLeadInPhase = false

    // Re-bind active element listeners to the new opId without discarding buffered media
    for (const entry of this.htmlAudioListeners) {
      try {
        entry.el.removeEventListener(entry.type, entry.handler)
      } catch {
        // Ignore
      }
    }
    this.htmlAudioListeners = []

    const onLoadedMetadata: EventListener = () => {
      if (this.htmlAudio !== audioEl || opId !== this.playbackOpId) return
      if (Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
        this.state.duration = audioEl.duration
        this.emitState()
      }
    }

    const onPlaying: EventListener = () => {
      if (this.htmlAudio !== audioEl || opId !== this.playbackOpId) return
      if (this.state.status !== 'playing') {
        this.state.status = 'playing'
        this.emitState()
      }
    }

    const onWaiting: EventListener = () => {
      if (this.htmlAudio !== audioEl || opId !== this.playbackOpId) return
      if (this.state.status === 'playing') {
        this.state.status = 'loading'
        this.emitState()
      }
    }

    const onTimeUpdate: EventListener = () => {
      if (this.htmlAudio !== audioEl || opId !== this.playbackOpId) return
      if (this.state.status === 'playing') {
        this.state.currentTime = audioEl.currentTime
      }
      if (Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
        this.state.duration = audioEl.duration
      }
      this.emitState()
    }

    const onEnded: EventListener = () => {
      if (this.htmlAudio !== audioEl || opId !== this.playbackOpId) return
      const endedOpId = this.playbackOpId
      if (this.state.isRepeatEnabled) {
        audioEl.currentTime = 0
        const repeatPromise = audioEl.play()
        if (repeatPromise && typeof repeatPromise.catch === 'function') {
          repeatPromise.catch((err) => {
            if (endedOpId !== this.playbackOpId || isAbortError(err)) return
            this.handlePlaybackFailure(
              endedOpId,
              isNotAllowedError(err) ? 'autoplay_blocked' : 'playback_failed',
              isNotAllowedError(err) ? 'paused' : 'error',
            )
          })
        }
      } else {
        this.clearTimers()
        this.stopCrackle()
        try {
          audioEl.pause()
        } catch {
          // Ignore
        }
        this.state.status = 'ended'
        this.state.currentTime = 0
        this.emitState()
        if (endedOpId === this.playbackOpId) {
          this.deps.onTrackEnded?.(this.currentPlayingSong)
        }
      }
    }

    const onError: EventListener = () => {
      if (this.htmlAudio !== audioEl || opId !== this.playbackOpId) return
      this.handlePlaybackFailure(opId, classifyMediaError(audioEl.error), 'error')
    }

    audioEl.addEventListener('loadedmetadata', onLoadedMetadata)
    audioEl.addEventListener('playing', onPlaying)
    audioEl.addEventListener('waiting', onWaiting)
    audioEl.addEventListener('timeupdate', onTimeUpdate)
    audioEl.addEventListener('ended', onEnded)
    audioEl.addEventListener('error', onError)
    this.htmlAudioListeners = [
      { el: audioEl, type: 'loadedmetadata', handler: onLoadedMetadata },
      { el: audioEl, type: 'playing', handler: onPlaying },
      { el: audioEl, type: 'waiting', handler: onWaiting },
      { el: audioEl, type: 'timeupdate', handler: onTimeUpdate },
      { el: audioEl, type: 'ended', handler: onEnded },
      { el: audioEl, type: 'error', handler: onError },
    ]

    if (this.state.status === 'ended') {
      audioEl.currentTime = 0
      this.state.currentTime = 0
    }
    audioEl.volume = this.effectiveVolume()
    this.state.status = 'loading'
    this.emitState()

    const playPromise = audioEl.play()
    if (playPromise && typeof playPromise.then === 'function') {
      playPromise.then(
        () => {
          if (opId !== this.playbackOpId || this.htmlAudio !== audioEl) return
          this.state.status = 'playing'
          this.emitState()
          if (this.crackleAudio) {
            this.crackleAudio.volume = Math.min(1, this.effectiveVolume() * CRACKLE_BED_RATIO)
            Promise.resolve(this.crackleAudio.play()).catch(() => {
              // Auxiliary crackle failure should never interrupt real music playback
            })
          }
        },
        (err) => {
          if (opId !== this.playbackOpId || isAbortError(err)) return
          if (isNotAllowedError(err)) {
            this.handlePlaybackFailure(opId, 'autoplay_blocked', 'paused')
            return
          }
          console.warn('[JukeboxAudio] Error resuming HTML5 audio:', err)
          this.handlePlaybackFailure(opId, classifyMediaError(audioEl.error), 'error')
        },
      )
    } else {
      this.state.status = 'playing'
      this.emitState()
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
    if (!this.htmlAudio || this.state.status === 'error' || this.state.status === 'unavailable') {
      return
    }
    const maxDur = this.state.duration > 0 ? this.state.duration : Number.POSITIVE_INFINITY
    const safeSeconds = Math.max(0, Math.min(maxDur, Number.isFinite(seconds) ? seconds : 0))
    this.state.currentTime = safeSeconds
    this.htmlAudio.currentTime = safeSeconds
    this.emitState()
  }

  dispose() {
    this.playbackOpId++
    this.clearTimers()
    this.detachHtmlAudio()
    if (this.analyserNode) {
      try {
        this.analyserNode.disconnect()
      } catch {
        // Ignore disconnect error on mock/closed node
      }
      this.analyserNode = null
    }
    this.analyserBuffer = null
    if (this.crackleAudio) {
      try {
        this.crackleAudio.pause()
      } catch {
        // Ignore pause error
      }
      this.crackleAudio = null
    }
    this.state.status = 'idle'
    this.state.currentTime = 0
    this.state.lastError = null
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
  }
}
