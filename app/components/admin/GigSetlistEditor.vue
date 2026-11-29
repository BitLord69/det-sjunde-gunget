<script setup lang="ts">
export interface GigSetlistTrackItem {
  songId?: string | null
  title: string
  artist?: string
  isOriginal?: boolean
  setName?: string
  notes?: string
}

export interface RepertoireSongOption {
  id: string
  title: string
  isOriginal?: boolean
  originalArtist?: string | null
}

const props = defineProps<{
  tracks: GigSetlistTrackItem[]
  songs: RepertoireSongOption[]
}>()

const emit = defineEmits<{
  (e: 'addTrack', song: RepertoireSongOption | string, setName: string): void
  (e: 'removeTrack', index: number): void
}>()

const activeSetTab = ref<string>('Set 1')
const setTabs = ['Set 1', 'Set 2', 'Extranummer', 'Övrigt']

const onSelectRepertoireSong = (e: Event) => {
  const select = e.target as HTMLSelectElement
  const targetId = select.value
  if (targetId) {
    const found = props.songs.find((s) => s.id === targetId)
    if (found) emit('addTrack', found, activeSetTab.value)
    select.value = ''
  }
}
</script>

<template>
  <div class="sm:col-span-2 p-5 bg-base-200/90 rounded-2xl border border-primary/30 space-y-4">
    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-primary/20 pb-3">
      <div>
        <span class="text-xs font-bold text-primary flex items-center gap-1.5 font-heading text-base">
          <span>🎵</span> Låtlista för giget ({{ tracks.length }} låtar)
        </span>
        <p class="text-[11px] text-base-content/70">
          Bygg setlistan för denna spelning. Visas för fansen på spelkortet och i arkivet.
        </p>
      </div>

      <!-- Quick Add From Existing Songs -->
      <div class="flex items-center gap-2 flex-wrap">
        <select
          class="select select-bordered select-xs bg-base-300 font-mono text-xs"
          @change="onSelectRepertoireSong"
        >
          <option value="">+ Välj från repertoar...</option>
          <option v-for="s in songs" :key="s.id" :value="s.id">
            {{ s.title }} ({{ s.isOriginal ? 'Original' : s.originalArtist || 'Cover' }})
          </option>
        </select>

        <button
          type="button"
          class="btn btn-xs btn-primary font-bold rounded-lg cursor-pointer"
          @click="emit('addTrack', '', activeSetTab)"
        >
          + Egen låttitel
        </button>
      </div>
    </div>

    <!-- Set Tabs -->
    <div class="flex gap-2 text-xs font-bold flex-wrap">
      <button
        v-for="sTab in setTabs"
        :key="sTab"
        type="button"
        class="px-3 py-1 rounded-full cursor-pointer transition-all"
        :class="activeSetTab === sTab ? 'bg-primary text-primary-content shadow' : 'bg-base-300 text-base-content/70'"
        @click="activeSetTab = sTab"
      >
        {{ sTab }} ({{ tracks.filter((t) => (t.setName || 'Set 1') === sTab).length }})
      </button>
    </div>

    <!-- Setlist Track Items List -->
    <div class="space-y-2 max-h-64 overflow-y-auto pr-1">
      <div
        v-for="(track, idx) in tracks"
        v-show="(track.setName || 'Set 1') === activeSetTab"
        :key="idx"
        class="flex items-center gap-2 p-2 bg-base-100 rounded-xl border border-primary/20 text-xs"
      >
        <span class="font-mono text-secondary font-bold w-6 text-center">{{ idx + 1 }}.</span>
        <input
          v-model="track.title"
          type="text"
          placeholder="Låttitel..."
          class="input input-bordered input-xs flex-grow bg-base-200"
        >
        <input
          v-model="track.artist"
          type="text"
          placeholder="Artist / Original..."
          class="input input-bordered input-xs w-32 bg-base-200"
        >
        <input
          v-model="track.notes"
          type="text"
          placeholder="Notering / Cue..."
          class="input input-bordered input-xs w-28 bg-base-200"
        >
        <select
          v-model="track.setName"
          class="select select-bordered select-xs w-28 bg-base-200 text-[10px]"
        >
          <option v-for="sTab in setTabs" :key="sTab" :value="sTab">{{ sTab }}</option>
        </select>
        <button
          type="button"
          class="btn btn-ghost btn-xs text-error font-bold px-1.5 cursor-pointer"
          title="Ta bort från låtlistan"
          @click="emit('removeTrack', idx)"
        >
          ✕
        </button>
      </div>

      <div
        v-if="tracks.filter((t) => (t.setName || 'Set 1') === activeSetTab).length === 0"
        class="text-center py-4 text-base-content/50 italic text-xs"
      >
        Inga låtar tillagda i {{ activeSetTab }}. Välj från dropdownen ovan eller klicka "+ Egen låttitel".
      </div>
    </div>
  </div>
</template>
