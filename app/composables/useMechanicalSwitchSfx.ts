const STORAGE_KEY = 'gunget-ui-sfx-muted'
const MASTER_VOLUME = 0.32

let sharedAudioCtx: AudioContext | null = null

function getAudioContext(): AudioContext | null {
  if (!import.meta.client) return null
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  try {
    if (!sharedAudioCtx) {
      sharedAudioCtx = new Ctor()
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume().catch(() => {})
    }
    return sharedAudioCtx
  } catch {
    return null
  }
}

/**
 * Option 4: Soft Brass Tick (Studio Console Relay)
 * Pure Web Audio synthesis — zero file downloads, instant tactile feedback.
 */
function synthesizeSoftBrassTick(): void {
  const c = getAudioContext()
  if (!c) return

  try {
    const t = c.currentTime

    // 1. Subtle damped brass body tone (310 Hz -> 140 Hz, 24ms)
    const osc = c.createOscillator()
    const oscGain = c.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(310, t)
    osc.frequency.exponentialRampToValueAtTime(140, t + 0.024)
    oscGain.gain.setValueAtTime(0.24 * MASTER_VOLUME, t)
    oscGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.024)
    osc.connect(oscGain).connect(c.destination)
    osc.start(t)
    osc.stop(t + 0.03)

    // 2. Tiny high-Q metallic contact transient (2200 Hz bandpass, 14ms)
    const duration = 0.014
    const len = Math.max(1, Math.floor(c.sampleRate * duration))
    const buf = c.createBuffer(1, len, c.sampleRate)
    const data = buf.getChannelData(0)
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.28))
    }
    const src = c.createBufferSource()
    src.buffer = buf

    const filter = c.createBiquadFilter()
    filter.type = 'bandpass'
    filter.frequency.setValueAtTime(2200, t)
    filter.Q.setValueAtTime(3.8, t)

    const noiseGain = c.createGain()
    noiseGain.gain.setValueAtTime(0.20 * MASTER_VOLUME, t)
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, t + duration)

    src.connect(filter).connect(noiseGain).connect(c.destination)
    src.start(t)
  } catch {
    // Never let optional UI audio break interaction
  }
}

export function useMechanicalSwitchSfx() {
  const isSfxMuted = useState<boolean>('gunget-ui-sfx-muted', () => false)
  const isInitialized = useState<boolean>('gunget-ui-sfx-init', () => false)

  if (import.meta.client && !isInitialized.value) {
    isInitialized.value = true
    try {
      isSfxMuted.value = localStorage.getItem(STORAGE_KEY) === 'true'
    } catch {
      // Ignore storage access errors in private browsing
    }
  }

  const playSwitchTick = () => {
    if (!import.meta.client || isSfxMuted.value) return
    synthesizeSoftBrassTick()
  }

  const toggleSfxMute = () => {
    isSfxMuted.value = !isSfxMuted.value
    if (import.meta.client) {
      try {
        localStorage.setItem(STORAGE_KEY, String(isSfxMuted.value))
      } catch {
        // Ignore storage write errors
      }
      if (!isSfxMuted.value) {
        synthesizeSoftBrassTick()
      }
    }
  }

  return {
    isSfxMuted,
    playSwitchTick,
    toggleSfxMute,
  }
}
