<script setup lang="ts">
export interface JukeboxTitleStripItem {
  id: string
  title: string
  isOriginal: boolean
  originalArtist?: string | null
  lyrics?: string | null
  code: string
  side: string
}

defineProps<{
  songs: JukeboxTitleStripItem[]
  activeSongId: string | null
  isAudioPlaying: boolean
  songFilter: 'all' | 'original' | 'cover'
}>()

const emit = defineEmits<{
  (e: 'update:songFilter', value: 'all' | 'original' | 'cover'): void
  (e: 'select', songId: string): void
}>()

const { t, locale } = useI18n()
const localePath = useLocalePath()
</script>

<template>
  <div id="title-strips" class="mt-8 space-y-4 scroll-mt-24">
    <!-- Section Title & Filter Tabs -->
    <div class="flex flex-col sm:flex-row items-center justify-between gap-4 border-b border-primary/20 pb-3">
      <div>
        <h2 class="font-heading text-xl sm:text-2xl text-primary font-bold">
          {{ t('music.title_strips') }}
        </h2>
        <span class="text-xs text-base-content/70">
          {{ t('music.select_track') }}
        </span>
      </div>

      <!-- Filter Tabs -->
      <div class="flex flex-wrap items-center justify-center gap-1.5 bg-base-200/90 dark:bg-neutral p-1 rounded-2xl sm:rounded-full border border-primary/20 text-xs font-bold">
        <button
          type="button"
          class="px-3.5 py-1 rounded-full transition-colors cursor-pointer"
          :class="songFilter === 'all' ? 'bg-primary text-neutral font-bold shadow' : 'text-base-content/70 hover:text-primary'"
          @click="emit('update:songFilter', 'all')"
        >
          {{ t('music.all') }}
        </button>
        <button
          type="button"
          class="px-3.5 py-1 rounded-full transition-colors cursor-pointer"
          :class="songFilter === 'original' ? 'bg-primary text-neutral font-bold shadow' : 'text-base-content/70 hover:text-primary'"
          @click="emit('update:songFilter', 'original')"
        >
          {{ locale === 'en' ? 'Originals' : 'Våra egna' }}
        </button>
        <button
          type="button"
          class="px-3.5 py-1 rounded-full transition-colors cursor-pointer"
          :class="songFilter === 'cover' ? 'bg-primary text-neutral font-bold shadow' : 'text-base-content/70 hover:text-primary'"
          @click="emit('update:songFilter', 'cover')"
        >
          {{ locale === 'en' ? 'Songs we love' : 'Låtar vi älskar' }}
        </button>
      </div>
    </div>

    <!-- Authentic Retro Jukebox Title Strips Grid -->
    <div class="grid sm:grid-cols-2 gap-4">
      <div
        v-for="song in songs"
        :key="song.id"
        class="vintage-title-strip relative rounded-md p-3 sm:p-3.5 transition-all duration-200 cursor-pointer select-none group border"
        :class="
          activeSongId === song.id
            ? 'vintage-strip-active ring-2 ring-primary/80 shadow-2xl scale-[1.01]'
            : 'vintage-strip-inactive hover:brightness-105'
        "
        @click="emit('select', song.id)"
      >
        <div class="strip-perf-left" />
        <div class="strip-perf-right" />

        <div
          class="strip-header h-5 rounded-t-sm flex items-center justify-between px-3 text-[9px] font-mono font-black tracking-widest uppercase shadow-sm"
          :class="song.isOriginal ? 'strip-header-a' : 'strip-header-b'"
        >
          <span class="flex items-center gap-1.5">
            <span class="opacity-70">★</span>
            <span>DET 7<span class="lowercase">:e</span> GUNGET</span>
            <span class="opacity-70">★</span>
          </span>
          <span class="opacity-90 font-mono tracking-wider">{{ song.isOriginal ? (locale === 'en' ? 'ORIGINAL' : 'EGEN LÅT') : (locale === 'en' ? 'SONG WE LOVE' : 'LÅT VI ÄLSKAR') }} • 45 RPM</span>
        </div>

        <div class="pt-2.5 pb-1.5 px-2 flex items-center justify-between gap-3 text-neutral">
          <div
            class="w-8 h-8 rounded font-mono font-black text-sm flex items-center justify-center shadow-inner flex-shrink-0 border"
            :class="song.isOriginal ? 'stamp-badge-a' : 'stamp-badge-b'"
          >
            {{ song.code }}
          </div>

          <div class="flex-grow min-w-0">
            <div class="font-heading font-black text-sm sm:text-base text-[#241a14] truncate group-hover:text-[#6e1e0a] leading-tight strip-title">
              {{ song.title }}
            </div>
            <div class="text-[11px] font-mono font-semibold text-[#665243] truncate mt-0.5">
              {{ song.isOriginal ? t('music.original_composition') : (song.originalArtist ? `${t('music.original_by')} ${song.originalArtist}` : t('music.side_b')) }}
            </div>
          </div>

          <div class="flex-shrink-0 flex items-center gap-2">
            <NuxtLink
              v-if="song.isOriginal || song.lyrics"
              :to="localePath('/lyrics#' + song.id)"
              class="tooltip tooltip-left px-2 py-1 rounded font-mono text-[10px] font-bold text-[#801b1c] bg-[#ebd1be] hover:bg-primary hover:text-neutral transition-colors flex items-center gap-1"
              data-tip="Läs låttext & ackord"
              @click.stop
            >
              <span>📜</span> Text
            </NuxtLink>

            <span
              class="w-7 h-7 rounded-full flex items-center justify-center font-bold text-xs shadow transition-transform border border-amber-900/30"
              :class="
                activeSongId === song.id
                  ? 'bg-gradient-to-br from-amber-400 to-amber-600 text-[#1a1208] shadow-[0_0_10px_rgba(245,158,11,0.8)] animate-pulse'
                  : 'bg-[#d8caa8] text-[#4a3928] group-hover:bg-primary group-hover:text-neutral'
              "
            >
              {{ activeSongId === song.id && isAudioPlaying ? '⏸' : '▶' }}
            </span>
          </div>
        </div>

        <div
          class="h-1 rounded-b-sm"
          :class="song.isOriginal ? 'strip-footer-a' : 'strip-footer-b'"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.vintage-title-strip {
  background: radial-gradient(ellipse at 50% 30%, #f7eedb 0%, #ebe0c8 70%, #decbb0 100%);
  border-color: #9c7a52;
  box-shadow: inset 0 0 10px rgba(110, 80, 45, 0.22), 0 3px 8px rgba(0, 0, 0, 0.45);
  position: relative;
  overflow: hidden;
}

.vintage-strip-inactive {
  border-color: #8c6a40;
}

.vintage-strip-active {
  border-color: #d97706;
  background: radial-gradient(ellipse at 50% 30%, #fff6e0 0%, #f2e4c2 70%, #e6d3a8 100%);
  box-shadow: inset 0 0 12px rgba(180, 110, 30, 0.25), 0 0 20px rgba(245, 158, 11, 0.35);
}

.strip-perf-left,
.strip-perf-right {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 4px;
  background-image: radial-gradient(circle, rgba(60, 40, 20, 0.35) 1px, transparent 1.5px);
  background-size: 4px 6px;
  opacity: 0.6;
  pointer-events: none;
}
.strip-perf-left { left: 1px; }
.strip-perf-right { right: 1px; }

.strip-header-a {
  background: linear-gradient(180deg, #9e2325 0%, #751517 100%);
  color: #fceddb;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.5);
  border-bottom: 1px solid #5a1012;
}
.strip-footer-a {
  background: linear-gradient(180deg, #9e2325 0%, #751517 100%);
}
.stamp-badge-a {
  background: #ecd5c2;
  color: #701618;
  border-color: #a8484a;
  box-shadow: inset 0 1px 3px rgba(112, 22, 24, 0.25);
}

.strip-header-b {
  background: linear-gradient(180deg, #1d4d7a 0%, #113454 100%);
  color: #e8f1fa;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.5);
  border-bottom: 1px solid #0d263d;
}
.strip-footer-b {
  background: linear-gradient(180deg, #1d4d7a 0%, #113454 100%);
}
.stamp-badge-b {
  background: #cedde8;
  color: #0f3252;
  border-color: #3b6b94;
  box-shadow: inset 0 1px 3px rgba(15, 50, 82, 0.25);
}

.strip-title {
  text-shadow: 0 1px 0 rgba(255, 255, 255, 0.5);
}
</style>
