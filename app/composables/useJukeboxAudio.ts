/**
 * Jukebox Audio Engine Composable
 * Wraps the deterministic client-only JukeboxAudioController singleton with Nuxt useState
 * and cookie-persisted user preferences (volume, mute, repeat).
 */
import {
  JukeboxAudioController,
  type JukeboxAudioErrorCode,
  type JukeboxEngineState,
  type JukeboxPlaybackStatus,
  type JukeboxTrackInput,
} from '~/utils/jukeboxAudioEngine'

// Client-only singleton controller (never instantiated on SSR to prevent cross-user state leakage)
let clientController: JukeboxAudioController | null = null
let activeClientConsumers = 0
const trackEndedListeners = new Set<(song: JukeboxTrackInput | null) => void>()

export function useJukeboxAudio() {
  const { trackPublicEvent } = usePublicAnalytics()
  const playbackStatus = useState<JukeboxPlaybackStatus>('jukebox_playback_status', () => 'idle')
  const isAudioPlaying = useState<boolean>('jukebox_is_audio_playing', () => false)
  const isAudioLoading = useState<boolean>('jukebox_is_audio_loading', () => false)
  const currentSongId = useState<string | null>('jukebox_current_song_id', () => null)
  const currentTime = useState<number>('jukebox_current_time', () => 0)
  const duration = useState<number>('jukebox_duration', () => 0)
  const lastAudioError = useState<JukeboxAudioErrorCode | null>('jukebox_last_audio_error', () => null)

  // Persisted preferences via cookies
  const repeatCookie = useCookie<boolean>('jukebox_repeat', {
    default: () => false,
    maxAge: 60 * 60 * 24 * 365,
    sameSite: 'lax',
  })
  const isRepeatEnabled = useState<boolean>('jukebox_repeat_state', () => repeatCookie.value ?? false)

  const volumeCookie = useCookie<number>('jukebox_volume', {
    default: () => 0.8,
    maxAge: 60 * 60 * 24 * 365,
    sameSite: 'lax',
  })
  const volume = useState<number>('jukebox_volume_state', () => volumeCookie.value ?? 0.8)

  const muteCookie = useCookie<boolean>('jukebox_muted', {
    default: () => false,
    maxAge: 60 * 60 * 24 * 365,
    sameSite: 'lax',
  })
  const isMuted = useState<boolean>('jukebox_muted_state', () => muteCookie.value ?? false)

  const syncFromEngine = (state: JukeboxEngineState) => {
    playbackStatus.value = state.status
    isAudioPlaying.value = state.isAudioPlaying
    isAudioLoading.value = state.isLoading
    currentSongId.value = state.currentSongId
    currentTime.value = state.currentTime
    duration.value = state.duration
    volume.value = state.volume
    isMuted.value = state.isMuted
    isRepeatEnabled.value = state.isRepeatEnabled
    lastAudioError.value = state.lastError
  }

  const getController = (): JukeboxAudioController | null => {
    if (import.meta.server) return null
    if (!clientController) {
      clientController = new JukeboxAudioController(
        {
          volume: volume.value,
          isMuted: isMuted.value,
          isRepeatEnabled: isRepeatEnabled.value,
        },
        {
          onStateChange: syncFromEngine,
          onTrackPlay: (song) => {
            trackPublicEvent('jukebox_play', {
              targetId: song.id,
              targetLabel: song.title,
            })
          },
          onTrackEnded: (song) => {
            for (const listener of trackEndedListeners) {
              listener(song)
            }
          },
        },
      )
    }
    return clientController
  }

  const playTrack = (song: JukeboxTrackInput) => {
    getController()?.playTrack(song)
  }

  const retryTrack = (song?: JukeboxTrackInput) => {
    getController()?.retryTrack(song)
  }

  const pauseTrack = () => {
    getController()?.pauseTrack()
  }

  const resumeTrack = (song?: JukeboxTrackInput) => {
    getController()?.resumeTrack(song)
  }

  const playCoinChime = () => {
    getController()?.playCoinChime()
  }

  const playNeedleDrop = () => {
    getController()?.playNeedleDrop()
  }

  const setAudioVolume = (newVol: number) => {
    const clamped = Math.max(0, Math.min(1, newVol))
    volume.value = clamped
    volumeCookie.value = clamped
    getController()?.setVolume(clamped)
  }

  const toggleMute = () => {
    const next = !isMuted.value
    isMuted.value = next
    muteCookie.value = next
    getController()?.setMuted(next)
  }

  const setRepeatEnabled = (enabled: boolean) => {
    isRepeatEnabled.value = enabled
    repeatCookie.value = enabled
    getController()?.setRepeatEnabled(enabled)
  }

  const toggleRepeat = () => {
    setRepeatEnabled(!isRepeatEnabled.value)
  }

  const onTrackEnded = (listener: (song: JukeboxTrackInput | null) => void) => {
    if (!import.meta.client) return () => {}
    trackEndedListeners.add(listener)
    onUnmounted(() => {
      trackEndedListeners.delete(listener)
    })
    return () => {
      trackEndedListeners.delete(listener)
    }
  }

  const seek = (seconds: number) => {
    getController()?.seek(seconds)
  }

  const getAudioAmplitudeLevel = (): number => {
    return getController()?.getAudioAmplitudeLevel() ?? 0
  }

  if (import.meta.client) {
    activeClientConsumers++
    onUnmounted(() => {
      activeClientConsumers = Math.max(0, activeClientConsumers - 1)
      if (activeClientConsumers === 0 && clientController) {
        clientController.pauseTrack()
      }
    })
  }

  return {
    playbackStatus,
    isAudioPlaying,
    isAudioLoading,
    currentSongId,
    currentTime,
    duration,
    volume,
    isMuted,
    isRepeatEnabled,
    lastAudioError,
    playTrack,
    retryTrack,
    pauseTrack,
    resumeTrack,
    stopSong: pauseTrack,
    playCoinChime,
    playNeedleDrop,
    setAudioVolume,
    toggleMute,
    toggleRepeat,
    setRepeatEnabled,
    onTrackEnded,
    getAudioAmplitudeLevel,
    seek,
  }
}
