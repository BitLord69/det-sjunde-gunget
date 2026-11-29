<script setup lang="ts">
export interface VoiceMemoIdeaItem {
  id: string
  title: string
  audioUrl: string
  duration?: number | null
  key?: string | null
  bpm?: number | null
  recordedBy?: string | null
  linkedSongId?: string | null
  linkedSongTitle?: string | null
  tags?: string | null
  notes?: string | null
  createdAt: string | number
}

defineProps<{
  filteredIdeas: VoiceMemoIdeaItem[]
  searchQuery: string
  filterKey: string
  filterMember: string
  musicalKeys: string[]
  bandMembers: string[]
  playbackSpeed: Record<string, number>
  formatDate: (d: string | number) => string
  formatTime: (secs: number) => string
}>()

const emit = defineEmits<{
  'update:searchQuery': [val: string]
  'update:filterKey': [val: string]
  'update:filterMember': [val: string]
  setSpeed: [id: string, rate: number, el: HTMLAudioElement]
  edit: [idea: VoiceMemoIdeaItem]
  delete: [id: string, title: string]
}>()

const audioRefs = reactive<Record<string, HTMLAudioElement | null>>({})

const setAudioRef = (id: string, el: unknown) => {
  audioRefs[id] = (el as HTMLAudioElement) || null
}

const triggerSpeed = (id: string, rate: number) => {
  const el = audioRefs[id]
  if (el) emit('setSpeed', id, rate, el)
}
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-col md:flex-row md:items-center justify-between gap-3 bg-base-200/60 p-3 rounded-2xl border border-primary/20">
      <div class="flex-grow max-w-md">
        <input
          :value="searchQuery"
          type="text"
          placeholder="🔍 Sök idéer, tonarter, munspel, anteckningar..."
          class="input input-sm input-bordered w-full rounded-xl bg-base-100 text-xs"
          @input="emit('update:searchQuery', ($event.target as HTMLInputElement).value)"
        >
      </div>

      <div class="flex items-center gap-2 overflow-x-auto text-xs">
        <select
          :value="filterKey"
          class="select select-xs select-bordered rounded-xl bg-base-100 font-mono font-bold"
          @change="emit('update:filterKey', ($event.target as HTMLSelectElement).value)"
        >
          <option value="ALL">Alla tonarter</option>
          <option v-for="k in musicalKeys" :key="k" :value="k">Tonart: {{ k }}</option>
        </select>

        <select
          :value="filterMember"
          class="select select-xs select-bordered rounded-xl bg-base-100"
          @change="emit('update:filterMember', ($event.target as HTMLSelectElement).value)"
        >
          <option value="ALL">Alla medlemmar</option>
          <option v-for="m in bandMembers" :key="m" :value="m">{{ m }}</option>
        </select>
      </div>
    </div>

    <div v-if="filteredIdeas.length === 0" class="text-center py-12 bg-base-200/40 rounded-3xl border border-dashed border-primary/30 p-8 space-y-3">
      <span class="text-5xl opacity-40">📼</span>
      <h3 class="text-lg font-bold font-heading text-primary">Inga sparade riff eller idéer hittades</h3>
      <p class="text-xs text-base-content/60 max-w-sm mx-auto">
        Starta en inspelning ovan med mikrofonen eller ladda upp en röstmemo-fil för att bygga upp replokals-arkivet.
      </p>
    </div>

    <div v-else class="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div
        v-for="idea in filteredIdeas"
        :key="idea.id"
        class="bg-base-200/90 rounded-2xl p-4 border border-primary/30 shadow-md hover:border-primary/60 transition-all space-y-3 flex flex-col justify-between"
      >
        <div class="space-y-2">
          <div class="flex items-start justify-between gap-2">
            <div class="space-y-0.5">
              <div class="flex items-center gap-2">
                <span class="text-base">📼</span>
                <h3 class="font-bold font-heading text-primary text-base leading-snug">
                  {{ idea.title }}
                </h3>
              </div>
              <div class="flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-base-content/60">
                <span>📅 {{ formatDate(idea.createdAt) }}</span>
                <span>•</span>
                <span>👤 {{ idea.recordedBy || 'Bandet' }}</span>
                <span v-if="idea.duration">• ⏱️ {{ formatTime(idea.duration) }}</span>
              </div>
            </div>

            <span
              v-if="idea.key"
              class="badge badge-warning font-mono font-black text-xs px-2.5 py-2 shadow-sm rounded-lg"
            >
              {{ idea.key }}
            </span>
          </div>

          <div v-if="idea.linkedSongTitle" class="text-xs font-semibold text-amber-300 flex items-center gap-1 bg-base-300/80 px-2.5 py-1 rounded-lg border border-primary/20">
            <span>🎵 Kopplad till låt:</span>
            <span class="underline font-bold">{{ idea.linkedSongTitle }}</span>
          </div>

          <p v-if="idea.notes" class="text-xs text-base-content/80 bg-base-100/60 p-2.5 rounded-xl border border-primary/10 whitespace-pre-line font-sans italic">
            "{{ idea.notes }}"
          </p>

          <div class="flex flex-wrap items-center gap-1 text-[11px]">
            <span v-if="idea.bpm" class="badge badge-xs bg-base-300 text-primary font-mono font-bold">
              🥁 {{ idea.bpm }} BPM
            </span>
            <span
              v-for="t in (idea.tags || '').split(',').map((s: string) => s.trim()).filter(Boolean)"
              :key="t"
              class="badge badge-xs bg-base-100 text-base-content/70 border border-primary/20"
            >
              #{{ t }}
            </span>
          </div>
        </div>

        <div class="space-y-2 pt-2 border-t border-primary/10">
          <div class="flex items-center gap-2 bg-base-300/90 p-2 rounded-xl border border-primary/20">
            <audio
              :ref="(el) => setAudioRef(idea.id, el)"
              :src="idea.audioUrl"
              controls
              class="w-full h-8"
            />
          </div>

          <div class="flex flex-wrap items-center justify-between text-xs pt-1 gap-2">
            <div class="flex items-center gap-1 text-[10px] font-mono flex-shrink-0">
              <span class="text-base-content/50">Tempo:</span>
              <button
                type="button"
                class="btn btn-ghost btn-xs px-1.5 py-0 h-5 min-h-0 rounded font-bold"
                :class="playbackSpeed[idea.id] === 0.75 ? 'bg-primary text-primary-content' : 'text-base-content/70'"
                @click="triggerSpeed(idea.id, 0.75)"
              >
                0.75x
              </button>
              <button
                type="button"
                class="btn btn-ghost btn-xs px-1.5 py-0 h-5 min-h-0 rounded font-bold"
                :class="!playbackSpeed[idea.id] || playbackSpeed[idea.id] === 1.0 ? 'bg-primary text-primary-content' : 'text-base-content/70'"
                @click="triggerSpeed(idea.id, 1.0)"
              >
                1.0x
              </button>
              <button
                type="button"
                class="btn btn-ghost btn-xs px-1.5 py-0 h-5 min-h-0 rounded font-bold"
                :class="playbackSpeed[idea.id] === 1.25 ? 'bg-primary text-primary-content' : 'text-base-content/70'"
                @click="triggerSpeed(idea.id, 1.25)"
              >
                1.25x
              </button>
            </div>

            <div class="flex items-center gap-1 flex-shrink-0">
              <a
                :href="idea.audioUrl"
                download
                class="btn btn-ghost btn-xs text-base-content/60 hover:text-primary whitespace-nowrap"
                title="Ladda ner ljudfil"
              >
                ⬇️
              </a>
              <button
                type="button"
                class="btn btn-ghost btn-xs text-base-content/70 hover:text-primary font-bold whitespace-nowrap"
                @click="emit('edit', idea)"
              >
                ✏️ Ändra
              </button>
              <button
                type="button"
                class="btn btn-ghost btn-xs text-error font-bold whitespace-nowrap"
                @click="emit('delete', idea.id, idea.title)"
              >
                🗑️ Radera
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
