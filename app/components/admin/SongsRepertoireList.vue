<script setup lang="ts" generic="TSong extends AdminSongListItem">
export type SongSortKey = 'title' | 'cover' | 'isOriginal' | 'originalArtist' | 'embedProvider' | 'playCount'

export interface AdminSongListItem {
  id: string
  title: string
  isOriginal: boolean
  originalArtist?: string | null
  embedProvider?: string | null
  embedUrl?: string | null
  audioUrl?: string | null
  coverImage?: string | null
  lyrics?: string | null
  lyricsEn?: string | null
  chords?: string | null
  duration?: number | null
}

defineProps<{
  songs: TSong[]
  sortKey: SongSortKey
  sortDir: 'asc' | 'desc'
  hasSongCover: (song: TSong) => boolean
  getSongPlayCount: (song: TSong) => number
}>()

const emit = defineEmits<{
  toggleSort: [key: SongSortKey]
  toggleSortDir: []
  coverClick: [song: TSong]
  edit: [song: TSong]
  delete: [id: string]
  share: [song: TSong]
  stats: [song: TSong]
}>()
</script>

<template>
  <!-- Songs Mobile Cards View (md:hidden) -->
  <div class="block md:hidden space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 rounded-2xl bg-base-200/90 border border-primary/20 text-xs font-semibold">
      <div class="flex items-center gap-1.5 text-primary">
        <span>🎶</span>
        <span class="font-bold">{{ songs.length }} låtar</span>
      </div>

      <div class="flex items-center gap-1.5">
        <span class="text-[10px] uppercase font-mono text-secondary font-bold">Sortera:</span>
        <select
          :value="sortKey"
          class="select select-bordered select-xs bg-base-100 text-xs font-semibold rounded-lg"
          @change="emit('toggleSort', ($event.target as HTMLSelectElement).value as SongSortKey)"
        >
          <option value="title">Titel</option>
          <option value="cover">Omslag</option>
          <option value="isOriginal">Typ</option>
          <option value="originalArtist">Artist</option>
          <option value="embedProvider">Plattform</option>
          <option value="playCount">Live</option>
        </select>
        <button
          type="button"
          class="btn btn-ghost btn-xs btn-square font-mono text-xs border border-primary/20"
          :title="sortDir === 'asc' ? 'Stigande ordning' : 'Fallande ordning'"
          @click="emit('toggleSortDir')"
        >
          {{ sortDir === 'asc' ? '↑' : '↓' }}
        </button>
      </div>
    </div>

    <div
      v-for="song in songs"
      :key="song.id"
      class="stage-card p-4 rounded-2xl border border-primary/25 space-y-3 shadow-xs bg-base-100"
    >
      <div class="flex items-start justify-between gap-2.5">
        <div class="flex items-center gap-3 min-w-0">
          <button
            type="button"
            class="w-11 h-11 rounded-xl overflow-hidden border border-primary/30 flex items-center justify-center shrink-0 bg-base-200 cursor-pointer shadow-xs active:scale-95 transition-transform"
            :title="hasSongCover(song) ? 'Klicka för att förhandsgranska skivomslaget' : 'Saknar omslag - Klicka för att skapa i Cover Studio'"
            @click="emit('coverClick', song)"
          >
            <img
              v-if="song.coverImage"
              :src="song.coverImage"
              :alt="song.title"
              class="w-full h-full object-cover"
            >
            <span v-else-if="hasSongCover(song)" class="text-lg">💿</span>
            <span v-else class="text-rose-400 font-mono text-xs font-bold">⨉</span>
          </button>

          <div class="flex flex-col min-w-0">
            <button
              type="button"
              class="text-left font-heading text-base font-bold text-primary hover:text-secondary truncate cursor-pointer leading-tight"
              title="Klicka för att redigera"
              @click="emit('edit', song)"
            >
              {{ song.title }}
            </button>
            <span v-if="!song.isOriginal && song.originalArtist" class="text-xs text-base-content/75 italic truncate mt-0.5">
              av {{ song.originalArtist }}
            </span>
            <span v-else class="text-[11px] text-base-content/60 font-mono mt-0.5">
              Eget hantverk
            </span>
          </div>
        </div>

        <span
          class="badge badge-sm font-mono uppercase text-[9px] font-bold shrink-0"
          :class="song.isOriginal ? 'badge-primary' : 'badge-secondary'"
        >
          {{ song.isOriginal ? 'Original' : 'Cover' }}
        </span>
      </div>

      <div class="flex flex-wrap items-center gap-2 pt-1 border-t border-primary/10 text-xs">
        <span v-if="song.embedProvider" class="badge badge-ghost badge-sm font-mono text-[10px] text-base-content/70">
          {{ song.embedProvider }}
        </span>
        <button
          type="button"
          class="badge badge-ghost badge-sm hover:badge-primary text-[10px] gap-1 cursor-pointer transition-colors"
          title="Klicka för att se vilka gig låten har spelats på"
          @click="emit('stats', song)"
        >
          <span>🎸</span>
          <span>{{ getSongPlayCount(song) }} gig</span>
        </button>
      </div>

      <div class="grid grid-cols-3 gap-1.5 pt-1 border-t border-primary/10">
        <button
          type="button"
          class="btn btn-xs btn-outline btn-secondary rounded-xl font-bold flex items-center justify-center gap-1 px-1.5 py-1.5 h-auto min-w-0 text-[11px] cursor-pointer"
          title="Dela låten till sociala medier"
          @click="emit('share', song)"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" fill="none" stroke-linecap="round" stroke-linejoin="round">
            <path stroke="none" d="M0 0h24v24H0z" fill="none" />
            <circle cx="6" cy="12" r="3" />
            <circle cx="18" cy="6" r="3" />
            <circle cx="18" cy="18" r="3" />
            <line x1="8.7" y1="10.7" x2="15.3" y2="7.3" />
            <line x1="8.7" y1="13.3" x2="15.3" y2="16.7" />
          </svg>
          <span class="truncate">Dela</span>
        </button>
        <button
          type="button"
          class="btn btn-xs btn-outline btn-primary rounded-xl font-bold flex items-center justify-center gap-1 px-1.5 py-1.5 h-auto min-w-0 text-[11px] cursor-pointer"
          title="Redigera låt"
          @click="emit('edit', song)"
        >
          <span class="shrink-0">✏️</span>
          <span class="truncate">Redigera</span>
        </button>
        <button
          type="button"
          class="btn btn-xs btn-outline btn-error rounded-xl font-bold flex items-center justify-center gap-1 px-1.5 py-1.5 h-auto min-w-0 text-[11px] cursor-pointer"
          title="Ta bort låt"
          @click="emit('delete', song.id)"
        >
          <span class="shrink-0">🗑️</span>
          <span class="truncate">Ta bort</span>
        </button>
      </div>
    </div>
  </div>

  <!-- Songs Table with Interactive Sorting (Desktop & Tablet: hidden md:block) -->
  <div class="hidden md:block overflow-x-auto rounded-2xl border border-primary/20 stage-card">
    <table class="table table-zebra w-full text-xs">
      <thead>
        <tr class="text-secondary font-bold uppercase text-[10px] tracking-wider border-b border-primary/20">
          <th
            v-for="col in [
              { key: 'title' as SongSortKey, label: 'Titel', center: false },
              { key: 'cover' as SongSortKey, label: 'Omslag', center: true },
              { key: 'isOriginal' as SongSortKey, label: 'Typ', center: false },
              { key: 'originalArtist' as SongSortKey, label: 'Originalartist', center: false },
              { key: 'embedProvider' as SongSortKey, label: 'Plattform', center: false },
              { key: 'playCount' as SongSortKey, label: 'Live-spelningar', center: true },
            ]"
            :key="col.key"
            :class="col.center ? 'text-center' : ''"
          >
            <button
              type="button"
              class="group inline-flex items-center gap-1.5 font-bold uppercase text-[10px] tracking-wider transition-all cursor-pointer py-1 px-1.5 rounded"
              :class="[
                col.center ? 'mx-auto' : '',
                sortKey === col.key ? 'text-primary font-black bg-primary/10 border-b-2 border-primary' : 'text-secondary hover:text-primary hover:bg-base-300/60',
              ]"
              @click="emit('toggleSort', col.key)"
            >
              <span>{{ col.label }}</span>
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                class="transition-transform duration-300"
                :class="[
                  sortKey === col.key
                    ? sortDir === 'asc'
                      ? 'rotate-0 text-primary drop-shadow-[0_0_5px_rgba(226,189,114,0.8)] opacity-100'
                      : 'rotate-180 text-primary drop-shadow-[0_0_5px_rgba(226,189,114,0.8)] opacity-100'
                    : 'opacity-30 group-hover:opacity-80 rotate-0 text-base-content',
                ]"
              >
                <path d="M12 2C6.5 2 3 5.5 3 10C3 16 10 21.5 12 22.5C14 21.5 21 16 21 10C21 5.5 17.5 2 12 2Z" fill="currentColor" />
              </svg>
            </button>
          </th>
          <th class="text-right">Åtgärd</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="song in songs" :key="song.id">
          <td class="font-bold text-primary">
            <button
              type="button"
              class="text-left font-bold text-primary hover:text-secondary hover:underline cursor-pointer transition-colors"
              title="Klicka för att redigera låten"
              @click="emit('edit', song)"
            >
              {{ song.title }}
            </button>
          </td>
          <td class="text-center">
            <button
              type="button"
              class="btn btn-xs btn-ghost p-1 cursor-pointer transition-transform hover:scale-110"
              :title="hasSongCover(song) ? 'Klicka för att förhandsgranska skivomslaget' : 'Saknar omslag - Klicka för att skapa i Cover Studio'"
              @click="emit('coverClick', song)"
            >
              <span v-if="hasSongCover(song)" class="text-base">💿</span>
              <span v-else class="text-rose-400 font-mono text-[10px] font-bold">⨉</span>
            </button>
          </td>
          <td>
            <span class="badge badge-xs font-mono uppercase text-[9px]" :class="song.isOriginal ? 'badge-primary' : 'badge-secondary'">
              {{ song.isOriginal ? 'Original' : 'Cover' }}
            </span>
          </td>
          <td class="text-base-content/70 italic">{{ song.originalArtist || '—' }}</td>
          <td class="font-mono text-[10px] text-base-content/60">{{ song.embedProvider || '—' }}</td>
          <td class="text-center">
            <button
              type="button"
              class="btn btn-xs btn-ghost font-mono text-[11px] gap-1 px-2 hover:bg-primary/20 hover:text-primary transition-colors cursor-pointer"
              title="Klicka för att se vilka gig låten har spelats på"
              @click="emit('stats', song)"
            >
              <span>🎸</span>
              <span>{{ getSongPlayCount(song) }} ggr</span>
            </button>
          </td>
          <td class="text-right whitespace-nowrap">
            <div class="inline-flex items-center justify-end gap-2">
              <button
                type="button"
                class="btn btn-xs btn-outline btn-secondary rounded cursor-pointer inline-flex items-center justify-center gap-1.5 font-sans"
                title="Dela låten till Facebook & Sociala medier"
                @click="emit('share', song)"
              >
                <svg xmlns="http://www.w3.org/2000/svg" class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" fill="none" stroke-linecap="round" stroke-linejoin="round">
                  <path stroke="none" d="M0 0h24v24H0z" fill="none" />
                  <circle cx="6" cy="12" r="3" />
                  <circle cx="18" cy="6" r="3" />
                  <circle cx="18" cy="18" r="3" />
                  <line x1="8.7" y1="10.7" x2="15.3" y2="7.3" />
                  <line x1="8.7" y1="13.3" x2="15.3" y2="16.7" />
                </svg>
                <span>Dela</span>
              </button>
              <button
                type="button"
                class="btn btn-xs btn-outline btn-primary rounded cursor-pointer inline-flex items-center justify-center font-sans"
                @click="emit('edit', song)"
              >
                Redigera
              </button>
              <button
                type="button"
                class="btn btn-xs btn-outline btn-error rounded cursor-pointer inline-flex items-center justify-center font-sans"
                @click="emit('delete', song.id)"
              >
                Ta bort
              </button>
            </div>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
