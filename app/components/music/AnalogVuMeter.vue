<script setup lang="ts">
const props = defineProps<{
  isPlaying: boolean
  isDirectAudio: boolean
  getLevel: () => number
}>()

const { locale } = useI18n()

// Rest angle: -42deg (far left -20 dB); Peak angle: +40deg (+3 dB red zone)
const REST_ANGLE = -42
const MAX_ANGLE = 40

const needleAngle = ref(REST_ANGLE)
let rafId = 0
let smoothedLevel = 0
let isReducedMotion = false

const stopLoop = () => {
  if (rafId) {
    window.cancelAnimationFrame(rafId)
    rafId = 0
  }
}

const tick = () => {
  if (!import.meta.client) return
  if (document.hidden || isReducedMotion || !props.isPlaying || !props.isDirectAudio) {
    smoothedLevel = 0
    needleAngle.value = REST_ANGLE
    rafId = 0
    return
  }

  const rawLevel = Math.max(0, Math.min(1, props.getLevel()))
  // Realistic analog VU meter ballistics: faster attack, smoother weighted decay
  const alpha = rawLevel > smoothedLevel ? 0.35 : 0.14
  smoothedLevel = smoothedLevel + (rawLevel - smoothedLevel) * alpha
  needleAngle.value = REST_ANGLE + smoothedLevel * (MAX_ANGLE - REST_ANGLE)

  rafId = window.requestAnimationFrame(tick)
}

const syncLoop = () => {
  if (!import.meta.client) return
  if (props.isPlaying && props.isDirectAudio && !isReducedMotion && !document.hidden) {
    if (!rafId) {
      rafId = window.requestAnimationFrame(tick)
    }
  } else {
    stopLoop()
    smoothedLevel = 0
    needleAngle.value = REST_ANGLE
  }
}

const onVisibilityChange = () => {
  syncLoop()
}

watch(
  () => [props.isPlaying, props.isDirectAudio],
  () => syncLoop(),
)

let reducedMotionQuery: MediaQueryList | null = null
const onReducedMotionChange = (e: MediaQueryListEvent) => {
  isReducedMotion = e.matches
  syncLoop()
}

onMounted(() => {
  reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
  isReducedMotion = reducedMotionQuery.matches
  reducedMotionQuery.addEventListener?.('change', onReducedMotionChange)
  document.addEventListener('visibilitychange', onVisibilityChange)
  syncLoop()
})

onBeforeUnmount(() => {
  stopLoop()
  if (import.meta.client) {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    reducedMotionQuery?.removeEventListener?.('change', onReducedMotionChange)
    reducedMotionQuery = null
  }
})
</script>

<template>
  <div
    class="rounded-xl border border-primary/35 bg-[#0d0907] p-2.5 shadow-inner space-y-1.5"
    data-testid="jukebox-analog-vu-meter"
  >
    <div
      class="relative h-20 sm:h-22 rounded-lg overflow-hidden border border-[#5a3e1c] shadow-[inset_0_0_16px_rgba(200,121,63,0.35)]"
      style="background: radial-gradient(circle at 50% 95%, #fff6d9 0%, #f1d9a2 58%, #cda661 100%);"
    >
      <svg viewBox="0 0 260 95" class="w-full h-full block" aria-hidden="true">
        <!-- Main scale arc -->
        <path d="M 32 78 A 108 108 0 0 1 228 78" fill="none" stroke="#3b2612" stroke-width="2.4" />
        <!-- Red peak zone (+0 to +3 dB) -->
        <path d="M 184 35 A 108 108 0 0 1 228 78" fill="none" stroke="#b91c1c" stroke-width="4.8" />
        <text x="34" y="64" font-size="9" font-family="monospace" font-weight="700" fill="#3b2612">-20</text>
        <text x="86" y="34" font-size="9" font-family="monospace" font-weight="700" fill="#3b2612">-7</text>
        <text x="130" y="24" font-size="10" font-family="monospace" font-weight="900" fill="#3b2612" text-anchor="middle">0</text>
        <text x="184" y="34" font-size="9" font-family="monospace" font-weight="900" fill="#b91c1c">+3</text>
        <text x="130" y="54" font-size="13" font-family="Georgia, serif" font-weight="900" fill="#5a3c1a" text-anchor="middle">VU</text>

        <!-- Damped physical needle -->
        <g
          :style="{
            transformOrigin: '130px 90px',
            transform: `rotate(${needleAngle.toFixed(1)}deg)`,
            transition: isPlaying ? 'none' : 'transform 320ms cubic-bezier(0.25, 1, 0.5, 1)',
          }"
        >
          <line x1="130" y1="92" x2="130" y2="18" stroke="#18120e" stroke-width="2.6" stroke-linecap="round" />
        </g>
        <circle cx="130" cy="90" r="8" fill="#24190c" stroke="#b5833e" stroke-width="2" />
      </svg>
    </div>

    <div class="flex items-center justify-between text-[9.5px] font-mono uppercase tracking-wider text-primary/80 px-0.5">
      <span>TUBE OUTPUT LEVEL</span>
      <span>
        {{
          !isDirectAudio
            ? (locale === 'en' ? '○ External player' : '○ Extern spelare')
            : isPlaying
              ? (locale === 'en' ? '● Live signal' : '● Direktljud')
              : (locale === 'en' ? '○ Standby' : '○ Vila')
        }}
      </span>
    </div>
  </div>
</template>
