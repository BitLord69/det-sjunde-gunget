<script setup lang="ts">
const { locale } = useI18n()
const localePath = useLocalePath()

interface Song {
  id: string
  title: string
  originalArtist?: string | null
  isOriginal: boolean
  audioUrl?: string | null
  coverImage?: string | null
  embedUrl?: string | null
  embedProvider?: string | null
  releasedAt?: string | null
}

interface Props {
  song: Song
  isPlaying?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  isPlaying: false,
})

const stockholmToday = useStockholmToday()
const isNewRelease = computed(() => isSongNewRelease(props.song, stockholmToday.value))
const externalLink = computed(() => classifyMusicUrl(props.song.embedUrl, props.song.embedProvider))

defineEmits<{
  togglePlay: [song: Song]
}>()

const getSongCover = (song: Song) => {
  if (song.coverImage === 'NONE') return null
  if (song.coverImage && song.coverImage.trim()) return song.coverImage
  const slug = (song.title || '').toLowerCase()
  if (slug.includes('sjunde') || slug.includes('7:e')) return '/images/records/det-sjunde-gunget.jpg'
  if (slug.includes('sväng') || slug.includes('källaren')) return '/images/records/svang-i-kallaren.jpg'
  if (slug.includes('hoochie') || slug.includes('coochie')) return '/images/records/hoochie-coochie-man.jpg'
  if (slug.includes('bad sign') || slug.includes('born')) return '/images/records/born-under-a-bad-sign.jpg'
  if (slug.includes('thrill') || slug.includes('gone')) return '/images/records/the-thrill-is-gone.jpg'
  if (slug.includes('chicago') || slug.includes('sweet')) return '/images/records/sweet-home-chicago.jpg'
  if (slug.includes('pride') || slug.includes('joy')) return '/images/records/pride-and-joy.jpg'
  if (slug.includes('kaffe') || slug.includes('rör')) return '/images/records/kaffe-och-ror.jpg'
  if (slug.includes('himlen') || slug.includes('gråter')) return '/images/records/himlen-grater.jpg'
  return null
}
</script>

<template>
  <div class="relative group flex flex-col justify-between min-w-0">
    <!-- 1. The 7" Black Vinyl Disc (Pops up on hover; sways left/right & spins when playing) -->
    <div
      class="absolute left-1/2 -translate-x-1/2 w-[84%] aspect-square rounded-full bg-[#0d0b0a] shadow-[0_8px_30px_rgba(0,0,0,0.95)] transition-all duration-300 ease-out pointer-events-none z-0 flex items-center justify-center border border-white/5"
      :class="[
        isPlaying
          ? '-top-10 ring-2 ring-primary/40 shadow-primary/30'
          : 'top-3 group-hover:-top-10 group-hover:rotate-6',
      ]"
    >
      <!-- Spinning & Swaying Inner Disc -->
      <div
        class="relative w-full h-full rounded-full flex items-center justify-center"
        :class="isPlaying ? 'vinyl-playing-sway' : ''"
      >
        <div
          class="relative w-full h-full rounded-full flex items-center justify-center"
          :class="isPlaying ? 'vinyl-disc-spin' : ''"
        >
          <!-- Continuous Grooves Bed & Light Reflection -->
          <div
            class="absolute inset-0 rounded-full pointer-events-none opacity-40"
            style="background: conic-gradient(from 45deg, transparent 0deg, rgba(255,255,255,0.08) 45deg, transparent 90deg, transparent 180deg, rgba(255,255,255,0.08) 225deg, transparent 270deg);"
          />
          <!-- Single Run-out groove -->
          <div class="absolute inset-4 rounded-full border border-white/10" />
          <!-- Circular 45 RPM Center Label -->
          <div class="w-12 h-12 rounded-full bg-linear-to-tr from-secondary via-primary to-secondary text-neutral flex flex-col items-center justify-center text-center p-0.5 shadow-md shrink-0">
            <span class="text-[5px] font-mono font-black tracking-tighter">7<span class="lowercase">:e</span> GUNGET</span>
            <span class="text-[6px] font-heading font-black truncate max-w-9 leading-tight">45 RPM</span>
          </div>
        </div>
      </div>
    </div>

    <!-- 2. Authentic Square 7" Cardboard Single Jacket (Hover 3D Vinyl Pickup + Playing / New Release Amber Aura) -->
    <Hover3DCard
      as="button"
      material="vinyl"
      :aria-label="`${song.title}${isNewRelease ? (locale === 'en' ? ' (New release)' : ' (Nytt släpp)') : ''} — ${isPlaying ? (locale === 'en' ? 'Pause' : 'Pausa') : (locale === 'en' ? 'Preview' : 'Provlyssna')}`"
      :aria-pressed="isPlaying"
      class="relative z-10 w-full cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary text-left"
      :inner-class="[
        'relative w-full aspect-square rounded-md border shadow-2xl transition-all duration-500 overflow-hidden bg-[#140e0a]',
        isPlaying
          ? 'ring-4 ring-primary shadow-primary/40 gunget-amber-aura border-primary/80'
          : isNewRelease
            ? 'gunget-amber-aura-new border-primary/70'
            : 'border-amber-900/40 hover:shadow-2xl border-primary/20',
      ].join(' ')"
      @click="$emit('togglePlay', song)"
    >
      <!-- Restrained Vintage New Release Corner Stamp -->
      <span
        v-if="isNewRelease"
        data-testid="new-release-badge"
        class="gunget-new-stamp absolute top-2 left-2 z-20 rounded px-1.5 py-0.5 font-mono text-[9px] font-black uppercase tracking-wider leading-none pointer-events-none select-none"
      >
        ★ {{ locale === 'en' ? 'NEW' : 'NY' }}
      </span>
      <!-- A. Custom Full-Bleed Artwork Image -->
      <NuxtImg
        v-if="getSongCover(song)"
        :src="getSongCover(song)!"
        :provider="resolveNuxtImgProvider(getSongCover(song))"
        :alt="song.title"
        width="400"
        height="400"
        format="webp"
        class="w-full h-full object-cover rounded-sm select-none"
        loading="lazy"
      />

      <!-- B. Dynamic Vintage Stamped Sleeve fallback -->
      <div
        v-else
        class="w-full h-full p-4 flex flex-col justify-between select-none relative overflow-hidden"
        :class="[
          song.isOriginal
            ? 'bg-linear-to-br from-[#c69352] via-[#9e6d34] to-[#6a421a] text-[#1c0f08]'
            : 'bg-linear-to-br from-[#8e2e1e] via-[#6e1e12] to-[#451007] text-[#fef3c7]',
        ]"
      >
        <div class="absolute inset-3.5 rounded-full border border-black/15 pointer-events-none" />
        <div class="absolute inset-0 bg-radial from-transparent via-black/10 to-black/45 pointer-events-none rounded-md" />
        <div class="absolute left-1.5 top-0 bottom-0 w-px bg-black/25 pointer-events-none" />

        <div
          class="relative z-10 flex items-center justify-between border-b pb-1"
          :class="song.isOriginal ? 'border-black/20' : 'border-white/15'"
        >
          <span class="text-[10px] font-heading font-black tracking-wider">
            DET 7<span class="lowercase">:e</span> GUNGET
          </span>
          <span
            class="text-[8px] font-mono font-bold uppercase tracking-widest px-1.5 py-0.5 rounded"
            :class="song.isOriginal ? 'bg-black/15 text-[#2b1609]' : 'bg-black/30 text-[#fde68a]'"
          >
            45 RPM HI-FI
          </span>
        </div>

        <div class="relative z-10 my-auto text-center space-y-1">
          <div class="w-14 h-14 mx-auto rounded-full border-2 border-black/20 flex items-center justify-center bg-black/10 shadow-inner">
            <span class="text-xl">🎸</span>
          </div>
          <h3
            class="font-heading text-base sm:text-lg font-black line-clamp-2 leading-tight drop-shadow-sm tracking-tight px-1"
            :class="song.isOriginal ? 'text-[#140a04]' : 'text-white'"
          >
            {{ song.title }}
          </h3>
        </div>

        <div
          class="relative z-10 text-center border-t pt-1"
          :class="song.isOriginal ? 'border-black/20' : 'border-white/15'"
        >
          <p
            class="text-[10px] font-mono font-bold truncate uppercase tracking-wider"
            :class="song.isOriginal ? 'text-[#3b1c09]' : 'text-[#fef3c7]/80'"
          >
            {{ song.isOriginal ? (locale === 'en' ? 'Original Composition' : 'Originalkomposition') : ('Cover • ' + (song.originalArtist || (locale === 'en' ? 'Unknown' : 'Okänd'))) }}
          </p>
        </div>
      </div>

      <!-- Subtle Vintage Cardboard Vignette & Ring-wear Sheen Overlay -->
      <div class="absolute inset-0 bg-radial from-transparent via-black/5 to-black/35 pointer-events-none rounded-md" />
      <div class="absolute left-1.5 top-0 bottom-0 w-px bg-black/30 pointer-events-none" />

      <!-- Tactile Retro Play Badge (visual indicator; entire Hover3DCard button is the accessible trigger) -->
      <div class="absolute inset-0 flex items-center justify-center pointer-events-none">
        <span
          aria-hidden="true"
          class="w-14 h-14 sm:w-16 sm:h-16 rounded-full shadow-2xl flex items-center justify-center font-bold text-xl transition-all duration-300 border-2 z-20 backdrop-blur-sm swap swap-rotate"
          :class="[
            isPlaying
              ? 'swap-active bg-primary text-neutral border-white ring-4 ring-primary/60 scale-105'
              : 'bg-black/70 group-hover:bg-primary text-amber-200 group-hover:text-neutral border-primary/60 group-hover:scale-110 opacity-90 group-hover:opacity-100',
          ]"
        >
          <span class="swap-on drop-shadow-md">⏸</span>
          <span class="swap-off drop-shadow-md">▶</span>
        </span>
      </div>

      <!-- "Spelar nu" Live Indicator Pill -->
      <div
        v-if="isPlaying"
        class="absolute bottom-2 left-1/2 -translate-x-1/2 z-20 badge badge-primary font-mono font-black text-[9px] uppercase px-2.5 py-0.5 shadow-lg animate-pulse pointer-events-none"
      >
        {{ locale === 'en' ? 'NOW PLAYING' : 'SPELAR NU' }}
      </div>
    </Hover3DCard>

    <!-- Bottom Meta Links below the sleeve -->
    <div class="relative z-10 pt-2.5 px-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs font-mono">
      <NuxtLink
        :to="localePath({ path: '/music', query: { song: song.id } })"
        class="tooltip tooltip-right text-primary hover:text-amber-300 font-bold flex items-center gap-1 transition-colors text-[11px]"
        :data-tip="locale === 'en' ? 'Listen in the Jukebox with lyrics' : 'Lyssna i Jukeboxen med låttext'"
      >
        <span>📻 Jukebox</span>
      </NuxtLink>

      <span
        class="badge badge-xs font-bold text-[9px] uppercase font-mono px-2 py-0.5 shadow-sm"
        :class="song.isOriginal ? 'badge-primary text-neutral font-black' : 'badge-secondary text-neutral font-bold'"
      >
        {{ song.isOriginal ? 'Original' : 'Cover' }}
      </span>

      <a
        v-if="externalLink.isExternalProvider && externalLink.href && externalLink.providerLabel"
        :href="externalLink.href"
        target="_blank"
        rel="noopener noreferrer"
        class="text-secondary hover:text-primary font-bold flex items-center gap-1 transition-colors text-[11px]"
      >
        <span>{{ externalLink.providerLabel }}</span>
        <span>↗</span>
      </a>
      <span v-else class="text-base-content/50 text-[10px]">
        {{ song.audioUrl || externalLink.isDirectAudio ? (locale === 'en' ? 'Direct audio' : 'Direktljud') : '' }}
      </span>
    </div>
  </div>
</template>

<style scoped>
@keyframes vinyl-groove-sway {
  0%, 100% {
    transform: translateX(0px);
  }
  25% {
    transform: translateX(-3.5px);
  }
  75% {
    transform: translateX(3.5px);
  }
}

.vinyl-playing-sway {
  animation: vinyl-groove-sway 2.4s ease-in-out infinite;
}

.vinyl-disc-spin {
  animation: spin 3.2s linear infinite;
}
</style>
