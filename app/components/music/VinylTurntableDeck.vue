<script setup lang="ts">
export interface TurntableSongInfo {
  id?: string
  title?: string
  code?: string
  side?: string
}

const props = withDefaults(
  defineProps<{
    isPlaying: boolean
    needleAngle: number
    playbackStatus?: string
    song?: TurntableSongInfo | null
  }>(),
  {
    playbackStatus: 'idle',
    song: null,
  },
)

// Vintage 45 RPM label palette per track so each newly loaded single is visually distinct
const LABEL_PALETTES = [
  { bg: 'linear-gradient(135deg, #c8793f, #ebd29c, #c8793f)', fg: '#24190c' }, // Sonet Gold
  { bg: 'linear-gradient(135deg, #991b1b, #dc2626, #b45309)', fg: '#fef3c7' }, // Stax Crimson
  { bg: 'linear-gradient(135deg, #1e3a5f, #3b82f6, #1e3a5f)', fg: '#f8fafc' }, // Blue Note Navy
  { bg: 'linear-gradient(135deg, #14532d, #22c55e, #166534)', fg: '#f0fdf4' }, // Harvest Green
  { bg: 'linear-gradient(135deg, #581c87, #a855f7, #6b21a8)', fg: '#faf5ff' }, // Chess Plum
] as const

const displayedSong = ref<TurntableSongInfo | null>(props.song)
const isChangingRecord = ref(false)
const discTransform = ref('translate3d(0px, 0px, 0) rotateY(0deg)')
const armTipX = ref(44)
const armTipY = ref(156)
const runoutOverrideAngle = ref<number | null>(null)

let cancelActiveAnim: (() => void) | null = null
let isReducedMotion = false

const labelPalette = computed(() => {
  const key = displayedSong.value?.id || displayedSong.value?.code || 'A1'
  let hash = 0
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) % 997
  }
  return LABEL_PALETTES[hash % LABEL_PALETTES.length] ?? LABEL_PALETTES[0]
})

const effectiveNeedleAngle = computed(() => {
  if (isChangingRecord.value) return 0
  if (runoutOverrideAngle.value !== null) return runoutOverrideAngle.value
  return props.needleAngle
})

const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2)
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

const stopAnim = () => {
  if (cancelActiveAnim) {
    cancelActiveAnim()
    cancelActiveAnim = null
  }
}

const animatePhase = (durationMs: number, onFrame: (t: number) => void, onDone?: () => void) => {
  let cancelled = false
  let raf = 0
  const start = performance.now()
  const step = (now: number) => {
    if (cancelled) return
    const t = Math.min(1, (now - start) / durationMs)
    onFrame(t)
    if (t < 1) {
      raf = window.requestAnimationFrame(step)
    } else {
      onDone?.()
    }
  }
  raf = window.requestAnimationFrame(step)
  return () => {
    cancelled = true
    if (raf) window.cancelAnimationFrame(raf)
  }
}

const setDiscArc = (t: number) => {
  const e = easeInOut(t)
  const dx = lerp(0, -124, e)
  const dy = -Math.sin(Math.PI * e) * 20
  const rotY = lerp(0, 78, e)
  discTransform.value = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) rotateY(${rotY.toFixed(1)}deg)`
  armTipX.value = 186 + dx
  armTipY.value = 156 + dy
}

const setDiscUnderPanel = (s: number) => {
  const e = easeInOut(s)
  const dx = lerp(-124, -196, e)
  discTransform.value = `translate3d(${dx.toFixed(1)}px, 0px, 0) rotateY(84deg)`
  armTipX.value = lerp(62, 44, e)
  armTipY.value = 156
}

const triggerRecordChange = (nextSong: TurntableSongInfo | null) => {
  stopAnim()
  runoutOverrideAngle.value = null

  if (!import.meta.client || isReducedMotion || !nextSong) {
    displayedSong.value = nextSong
    isChangingRecord.value = false
    discTransform.value = 'translate3d(0px, 0px, 0) rotateY(0deg)'
    armTipX.value = 44
    armTipY.value = 156
    return
  }

  isChangingRecord.value = true

  // 1. Swing brass arm to platter center (300ms)
  cancelActiveAnim = animatePhase(
    300,
    (t) => {
      const e = easeInOut(t)
      armTipX.value = lerp(44, 186, e)
      armTipY.value = 156 - Math.sin(Math.PI * e) * 16
    },
    () => {
      // 2. Lift & turn old record toward left panel (480ms)
      cancelActiveAnim = animatePhase(
        480,
        (t) => setDiscArc(t),
        () => {
          // 3. Slide old record cleanly under the left brass panel (260ms)
          cancelActiveAnim = animatePhase(
            260,
            (s) => setDiscUnderPanel(s),
            () => {
              displayedSong.value = nextSong
              // 4. Slide new distinct record out from under the left panel (260ms)
              cancelActiveAnim = animatePhase(
                260,
                (s) => setDiscUnderPanel(1 - s),
                () => {
                  // 5. Swing new record smoothly flat onto the platter spindle (480ms)
                  cancelActiveAnim = animatePhase(
                    480,
                    (t) => setDiscArc(1 - t),
                    () => {
                      // 6. Retract brass arm back to rest (280ms)
                      cancelActiveAnim = animatePhase(
                        280,
                        (t) => {
                          const e = easeInOut(t)
                          armTipX.value = lerp(186, 44, e)
                          armTipY.value = 156 - Math.sin(Math.PI * e) * 14
                        },
                        () => {
                          isChangingRecord.value = false
                          discTransform.value = 'translate3d(0px, 0px, 0) rotateY(0deg)'
                        },
                      )
                    },
                  )
                },
              )
            },
          )
        },
      )
    },
  )
}

watch(
  () => props.song?.id,
  (nextId, prevId) => {
    if (prevId && nextId && nextId !== prevId) {
      triggerRecordChange(props.song ?? null)
    } else {
      displayedSong.value = props.song ?? null
    }
  },
)

// Subtle vinyl runout groove -> tonearm return sequence on natural track completion
watch(
  () => props.playbackStatus,
  (status, prevStatus) => {
    if (!import.meta.client || isReducedMotion) return
    if (status === 'ended' && prevStatus === 'playing' && !isChangingRecord.value) {
      stopAnim()
      runoutOverrideAngle.value = 22.8
      const t1 = window.setTimeout(() => {
        runoutOverrideAngle.value = 0
        const t2 = window.setTimeout(() => {
          runoutOverrideAngle.value = null
        }, 650)
        cancelActiveAnim = () => window.clearTimeout(t2)
      }, 360)
      cancelActiveAnim = () => window.clearTimeout(t1)
    } else if (status === 'playing' || status === 'loading') {
      runoutOverrideAngle.value = null
    }
  },
)

let reducedMotionQuery: MediaQueryList | null = null
const onReducedMotionChange = (e: MediaQueryListEvent) => {
  isReducedMotion = e.matches
  if (isReducedMotion) {
    stopAnim()
    runoutOverrideAngle.value = null
  }
}

onMounted(() => {
  reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
  isReducedMotion = reducedMotionQuery.matches
  reducedMotionQuery.addEventListener?.('change', onReducedMotionChange)
})

onBeforeUnmount(() => {
  stopAnim()
  reducedMotionQuery?.removeEventListener?.('change', onReducedMotionChange)
  reducedMotionQuery = null
})
</script>

<template>
  <div class="flex items-center justify-center relative py-2 w-full min-w-0">
    <!-- Vacuum Tubes Behind Record -->
    <div class="absolute -top-3 left-4 flex items-center gap-2.5 opacity-90 z-0 pointer-events-none">
      <div
        v-for="i in 3"
        :key="i"
        class="w-3.5 h-9 rounded-t-full bg-linear-to-t from-amber-600 via-amber-400 to-transparent border border-amber-400/40 transition-all duration-300 shadow-[0_0_12px_rgba(245,158,11,0.6)]"
        :class="isPlaying ? 'motion-safe:animate-pulse' : 'opacity-40'"
      />
    </div>

    <!-- Turntable Chassis / Plinth Deck -->
    <div
      class="relative w-full max-w-64 sm:max-w-80 aspect-square rounded-3xl bg-linear-to-br from-[#1c140e] via-[#100b08] to-[#080503] border-2 border-primary/40 shadow-2xl p-3 flex items-center justify-center overflow-hidden z-10"
      data-testid="vinyl-turntable-deck"
    >
      <!-- Metallic edge inlay -->
      <div class="absolute inset-1.5 rounded-2xl border border-primary/20 pointer-events-none" />

      <!-- Clean Left Brushed-Brass Side Panel (record smoothly slides under & emerges from here) -->
      <div
        aria-hidden="true"
        class="absolute left-0 top-0 bottom-0 w-[13%] bg-linear-to-r from-[#0b0806] via-[#19120d] to-[#291e16] border-r-2 border-primary/35 z-20 pointer-events-none shadow-[4px_0_14px_rgba(0,0,0,0.75)]"
      />

      <!-- Clipped 3D Vinyl Stage (masks disc cleanly right at the left panel edge) -->
      <div
        class="absolute inset-0 flex items-center justify-center z-10"
        style="perspective: 720px; clip-path: inset(0 0 0 12%);"
      >
        <!-- 45 RPM Vinyl Platter -->
        <div class="relative w-[74%] h-[74%] rounded-full bg-[#0d0907] border-4 border-stone-800/90 shadow-2xl flex items-center justify-center translate-x-[3%]">
          <!-- 3D Swing Carrier -->
          <div
            class="w-[92%] h-[92%] relative flex items-center justify-center will-change-transform"
            :style="{ transform: discTransform, transformStyle: 'preserve-3d' }"
          >
            <!-- 45 RPM Vinyl Record -->
            <div
              class="w-full h-full rounded-full bg-[#0a0a0a] border-2 border-neutral-700/60 shadow-xl flex items-center justify-center relative transition-transform"
              :class="isPlaying && !isChangingRecord ? 'motion-safe:animate-spin' : ''"
              :style="{ animationDuration: '3.5s' }"
            >
              <!-- Vinyl Grooves Rings -->
              <div class="absolute inset-2 rounded-full border border-white/5 pointer-events-none" />
              <div class="absolute inset-5 rounded-full border border-white/10 pointer-events-none" />
              <div class="absolute inset-8 rounded-full border border-white/5 pointer-events-none" />
              <div class="absolute inset-12 rounded-full border border-white/10 pointer-events-none" />

              <!-- Record Center Label (Distinct vintage colour per track) -->
              <div
                class="w-[45%] h-[45%] aspect-square shrink-0 rounded-full p-1.5 shadow-md flex flex-col items-center justify-center text-center"
                :style="{ background: labelPalette.bg, color: labelPalette.fg }"
              >
                <span class="text-[7px] sm:text-[8px] font-mono font-bold tracking-tighter">DET 7<span class="lowercase">:e</span> GUNGET</span>
                <span class="text-[9px] sm:text-[10px] font-heading font-black truncate max-w-[85%] leading-none my-0.5">
                  {{ displayedSong?.title || '45 RPM' }}
                </span>
                <span class="text-[6px] sm:text-[7px] font-mono font-bold opacity-85">
                  {{ displayedSong?.code || 'A1' }} • SIDE {{ displayedSong?.side || 'A' }}
                </span>
                <div class="w-2.5 h-2.5 rounded-full bg-neutral mt-0.5" />
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Brass Mechanical Record-Changer Gripper Arm (visible while changing record) -->
      <svg
        v-if="isChangingRecord"
        viewBox="0 0 320 320"
        class="absolute inset-0 w-full h-full pointer-events-none z-25"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="gungetChangerBrass" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#fff0c2" />
            <stop offset="50%" stop-color="#c89446" />
            <stop offset="100%" stop-color="#6e4a1c" />
          </linearGradient>
        </defs>
        <line
          x1="58"
          y1="286"
          :x2="armTipX"
          :y2="armTipY"
          stroke="url(#gungetChangerBrass)"
          stroke-width="8"
          stroke-linecap="round"
        />
        <circle :cx="armTipX" :cy="armTipY" r="8" fill="#ebd29c" stroke="#24190c" stroke-width="2.5" />
        <circle cx="58" cy="286" r="10" fill="url(#gungetChangerBrass)" stroke="#24190c" stroke-width="2.5" />
      </svg>

      <!-- Tonearm Pivot Base & Arm Assembly -->
      <div class="absolute top-[6%] right-[6%] w-[15%] h-[15%] flex items-center justify-center z-30 pointer-events-none">
        <div class="w-full h-full rounded-full bg-linear-to-br from-stone-300 via-stone-600 to-stone-900 border-2 border-amber-500/50 shadow-xl flex items-center justify-center relative">
          <div class="w-[42%] h-[42%] rounded-full bg-stone-900 border border-amber-400/50 shadow-inner" />

          <div
            class="absolute top-1/2 left-1/2 -translate-x-1/2 origin-top w-2 h-[360%] transition-transform z-20"
            :style="{
              transform: `translateX(-50%) rotate(${effectiveNeedleAngle}deg)`,
              transitionDuration: isPlaying && !isChangingRecord ? '400ms' : '650ms',
              transitionTimingFunction: 'cubic-bezier(0.25, 1, 0.5, 1)',
            }"
          >
            <div class="w-4 h-5 -top-4 -left-1 absolute bg-linear-to-b from-stone-400 via-stone-600 to-stone-800 rounded-sm shadow border border-stone-500/40" />
            <div class="w-1.5 h-full mx-auto bg-linear-to-b from-stone-100 via-stone-400 to-stone-600 rounded-full shadow-lg" />
            <div class="w-4 h-6 bg-linear-to-b from-primary to-amber-700 rounded-sm -bottom-2 -left-1 absolute shadow-lg border border-black/60 flex items-center justify-center">
              <div v-if="isPlaying && !isChangingRecord" class="w-1 h-1 rounded-full bg-amber-200 motion-safe:animate-ping opacity-60" />
            </div>
          </div>
        </div>
      </div>

      <!-- Tonearm Rest Clip -->
      <div class="absolute bottom-[15%] right-[11%] w-3 h-5 border-l-2 border-r-2 border-t-2 border-stone-400/50 rounded-t pointer-events-none opacity-60 z-10" />
    </div>
  </div>
</template>
