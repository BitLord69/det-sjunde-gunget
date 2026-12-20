<script setup lang="ts">
export interface PreviewCoverSongItem {
  id?: string
  title: string
  coverImage?: string | null
  isOriginal: boolean
  originalArtist?: string | null
  audioUrl?: string | null
}

export interface SongLiveStatsModalData {
  song: { id?: string; title: string } | null
  totalPlays: number
  history: Array<{
    id?: string
    venue?: string
    city?: string
    date: string | number | Date
    setName?: string | null
  }>
}

const props = defineProps<{
  previewSong: PreviewCoverSongItem | null
  statsModal: SongLiveStatsModalData | null
}>()

const emit = defineEmits<{
  closePreview: []
  openCoverStudio: []
  closeStats: []
}>()

const previewDialogRef = ref<HTMLElement | null>(null)
const statsDialogRef = ref<HTMLElement | null>(null)
const isPreviewOpen = computed(() => Boolean(props.previewSong))
const isStatsOpen = computed(() => Boolean(props.statsModal))

useModalFocusTrap(isPreviewOpen, previewDialogRef, {
  onClose: () => emit('closePreview'),
})

useModalFocusTrap(isStatsOpen, statsDialogRef, {
  onClose: () => emit('closeStats'),
})
</script>

<template>
  <!-- COVER PREVIEW MODAL -->
  <div
    v-if="previewSong"
    ref="previewDialogRef"
    role="dialog"
    aria-modal="true"
    :aria-label="`Förhandsvisning: ${previewSong.title}`"
    tabindex="-1"
    class="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex items-center justify-center p-4"
    @click="emit('closePreview')"
  >
    <div
      class="stage-card max-w-md w-full p-6 rounded-3xl border border-primary/50 shadow-2xl space-y-4 text-center bg-base-100"
      @click.stop
    >
      <div class="flex items-center justify-between border-b border-primary/20 pb-3">
        <h3 class="font-heading text-lg text-primary font-bold truncate">{{ previewSong.title }}</h3>
        <button type="button" class="btn btn-xs btn-circle btn-ghost cursor-pointer" @click="emit('closePreview')">✕</button>
      </div>

      <div class="aspect-square bg-base-300 rounded-2xl overflow-hidden shadow-2xl border border-primary/30 relative">
        <NuxtImg
          v-if="previewSong.coverImage"
          :src="previewSong.coverImage"
          :provider="resolveNuxtImgProvider(previewSong.coverImage)"
          :alt="previewSong.title"
          class="w-full h-full object-cover"
        />
        <div v-else class="flex flex-col items-center justify-center h-full p-6 text-center space-y-3 bg-base-200/50">
          <span class="text-5xl animate-bounce">💿</span>
          <div class="space-y-1">
            <span class="text-sm font-bold text-primary block">Inget skivomslag tilldelat än</span>
            <p class="text-[11px] text-base-content/70 max-w-xs">Skapa ett autentiskt retro 7"-singelomslag med låtens titel och bandnamn!</p>
          </div>
          <button
            type="button"
            class="btn btn-sm btn-primary rounded-full font-bold gap-1.5 shadow-md hover:scale-105 transition-transform cursor-pointer"
            @click="emit('openCoverStudio')"
          >
            <span>🎨</span>
            <span>Skapa i Cover Studio</span>
          </button>
        </div>
      </div>

      <div class="flex items-center justify-between text-xs text-base-content/70 pt-1">
        <span class="truncate">{{ previewSong.isOriginal ? 'Originalkomposition av Det 7:e Gunget' : `Cover av ${previewSong.originalArtist || 'Okänd'}` }}</span>
        <button
          v-if="previewSong.coverImage"
          type="button"
          class="btn btn-xs btn-outline btn-secondary rounded-full font-bold gap-1 cursor-pointer shrink-0 ml-2"
          title="Öppna och anpassa i Cover Studio"
          @click="emit('openCoverStudio')"
        >
          <span>🎨</span>
          <span>Ändra i Cover Studio</span>
        </button>
      </div>
    </div>
  </div>

  <!-- SONG LIVE PLAY STATISTICS MODAL -->
  <div
    v-if="statsModal"
    ref="statsDialogRef"
    role="dialog"
    aria-modal="true"
    :aria-label="`Livestatistik: ${statsModal.song?.title || 'Låt'}`"
    tabindex="-1"
    class="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex items-center justify-center p-4"
    @click="emit('closeStats')"
  >
    <div
      class="stage-card max-w-xl w-full p-6 sm:p-8 rounded-3xl border border-primary/40 shadow-2xl space-y-5 bg-base-100 max-h-[90vh] overflow-y-auto"
      @click.stop
    >
      <div class="flex items-start justify-between gap-4 border-b border-primary/20 pb-4">
        <div>
          <span class="text-xs font-mono uppercase text-secondary font-bold">Live-statistik</span>
          <h3 class="font-heading text-2xl text-primary font-bold">{{ statsModal.song?.title }}</h3>
          <span class="text-xs text-base-content/70">
            Spelad totalt <strong class="text-amber-300 font-bold font-mono">{{ statsModal.totalPlays }} gånger</strong> live.
          </span>
        </div>
        <button type="button" class="btn btn-sm btn-circle btn-ghost cursor-pointer" @click="emit('closeStats')">✕</button>
      </div>

      <div class="space-y-3">
        <h4 class="font-heading text-sm text-primary font-bold">Spelhistorik:</h4>
        <div v-if="statsModal.history?.length > 0" class="space-y-2">
          <div
            v-for="(gig, gIdx) in statsModal.history"
            :key="gIdx"
            class="p-3 bg-base-200/80 rounded-xl border border-primary/20 flex items-center justify-between text-xs"
          >
            <div>
              <span class="font-bold text-primary block">{{ gig.venue }}, {{ gig.city }}</span>
              <span class="text-[11px] text-base-content/60 font-mono">{{ new Date(gig.date).toLocaleDateString('sv-SE', { year: 'numeric', month: 'long', day: 'numeric' }) }}</span>
            </div>
            <span class="badge badge-sm badge-primary font-mono text-[10px]">{{ gig.setName || 'Set 1' }}</span>
          </div>
        </div>
        <div v-else class="text-center py-6 text-base-content/60 italic text-xs">
          Låten finns ännu inte inlagd i något genomfört eller planerat gig.
        </div>
      </div>
    </div>
  </div>
</template>
