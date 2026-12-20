<script setup lang="ts">
import type { PosterThemeKey } from '~/utils/gig-poster-canvas'

defineProps<{
  selectedTheme: PosterThemeKey
  topPresenter: string
  headline: string
  subheadline: string
  customNotes: string
  includeBandMembers: boolean
  posterUrl?: string | null
  isAdmin: boolean
  isGenerating: boolean
  isSavingOfficialPoster: boolean
  isPublishingStory: boolean
  copyToast: boolean
  officialPosterSavedResult: { success: boolean; message: string } | null
  storyPublishResult: { success: boolean; message: string } | null
  posterConflictMessage?: string | null
  hasCachedUploadedPoster?: boolean
  isReloadingGig?: boolean
}>()

const emit = defineEmits<{
  'update:topPresenter': [val: string]
  'update:headline': [val: string]
  'update:subheadline': [val: string]
  'update:customNotes': [val: string]
  'update:includeBandMembers': [val: boolean]
  saveOfficial: []
  reloadLatestGig: []
  overwriteOfficialAfterConflict: []
  publishStory: []
  download: []
  copy: []
  print: []
}>()
</script>

<template>
  <!-- 3. Custom Text Fields -->
  <div class="space-y-2.5 p-3.5 rounded-2xl bg-base-200/60 border border-primary/20">
    <label class="block font-bold text-secondary uppercase tracking-wider text-[11px]">
      3. Text & Affischdetaljer
    </label>

    <div v-if="selectedTheme === 'sunburst'">
      <label class="block font-semibold text-base-content/80 mb-0.5 text-[11px]">
        Arrangör / Topprad i solstrålarna (valfritt)
      </label>
      <input
        :value="topPresenter"
        type="text"
        class="input input-bordered input-sm w-full bg-base-100 text-xs"
        placeholder="t.ex. PUB 666 PRESENTS (lämna tom för ren sol)"
        @input="emit('update:topPresenter', ($event.target as HTMLInputElement).value)"
      >
    </div>

    <div>
      <label class="block font-semibold text-base-content/80 mb-0.5 text-[11px]">
        {{ selectedTheme === 'sunburst' ? 'Kallelse före spelställe (t.ex. LIVE PÅ / LIVE AT)' : 'Topprubrik / Kallelse' }}
      </label>
      <input
        :value="headline"
        type="text"
        class="input input-bordered input-sm w-full bg-base-100 text-xs"
        :placeholder="selectedTheme === 'sunburst' ? 'LIVE PÅ' : 'LIVE PÅ SCEN'"
        @input="emit('update:headline', ($event.target as HTMLInputElement).value)"
      >
    </div>

    <div>
      <label class="block font-semibold text-base-content/80 mb-0.5 text-[11px]">
        {{ selectedTheme === 'sunburst' ? 'Gatuadress eller hålltider under datum (valfritt)' : 'Bandets undertitel' }}
      </label>
      <input
        :value="subheadline"
        type="text"
        class="input input-bordered input-sm w-full bg-base-100 text-xs"
        :placeholder="selectedTheme === 'sunburst' ? 't.ex. IDROTTSGATAN 11 eller KL 20:00' : 'ÄKTA BLUES & SVÄNGIG ROCK \'N\' ROLL'"
        @input="emit('update:subheadline', ($event.target as HTMLInputElement).value)"
      >
    </div>

    <div>
      <label class="block font-semibold text-base-content/80 mb-0.5 text-[11px]">
        {{ selectedTheme === 'sunburst' ? 'Nedersta rader mellan mikrofonerna (valfritt)' : 'Biljett- & entréinfo (valfritt)' }}
      </label>
      <input
        :value="customNotes"
        type="text"
        class="input input-bordered input-sm w-full bg-base-100 text-xs"
        :placeholder="selectedTheme === 'sunburst' ? 't.ex. BBQ, LIVE MUSIC, KARAOKE • PARTY TILL YOU DROP!' : 't.ex. Fri entré • Dörrarna öppnar kl 19'"
        @input="emit('update:customNotes', ($event.target as HTMLInputElement).value)"
      >
    </div>

    <label class="flex items-center gap-2 cursor-pointer pt-1">
      <input
        :checked="includeBandMembers"
        type="checkbox"
        class="checkbox checkbox-primary checkbox-xs"
        @change="emit('update:includeBandMembers', ($event.target as HTMLInputElement).checked)"
      >
      <span class="font-bold text-base-content/80 text-[11px]">
        {{ selectedTheme === 'sunburst' ? 'Visa webbadress (WWW.SJUNDEGUNGET.SE) längst ner' : 'Inkludera medlemsrad (Janis, Marcus, Bosse, Jonas)' }}
      </span>
    </label>
  </div>

  <!-- 4. Quick Actions Panel -->
  <div class="pt-1 flex flex-col gap-2">
    <div
      v-if="posterConflictMessage"
      role="alert"
      class="p-3.5 rounded-xl border bg-warning/15 border-warning/50 text-base-content text-xs space-y-2.5"
    >
      <div class="font-bold text-warning flex items-start gap-1.5">
        <span>⚠️</span>
        <span>{{ posterConflictMessage }}</span>
      </div>
      <p class="text-[11px] text-base-content/80 leading-relaxed">
        Dina affischändringar<span v-if="hasCachedUploadedPoster"> och den uppladdade bilden</span> finns kvar. Välj hur du vill fortsätta utan att skriva över något av misstag:
      </p>
      <div class="flex flex-wrap gap-2">
        <button
          type="button"
          class="btn btn-outline btn-xs rounded-lg font-bold cursor-pointer"
          :disabled="isReloadingGig || isSavingOfficialPoster"
          @click="emit('reloadLatestGig')"
        >
          <span v-if="isReloadingGig" class="loading loading-spinner loading-xs" />
          <span>↻ Ladda senaste spelningen</span>
        </button>
        <button
          type="button"
          class="btn btn-warning btn-xs rounded-lg font-bold text-stone-900 cursor-pointer"
          :disabled="isReloadingGig || isSavingOfficialPoster"
          @click="emit('overwriteOfficialAfterConflict')"
        >
          <span>💾 Spara min affisch ändå</span>
        </button>
      </div>
    </div>

    <div
      v-if="officialPosterSavedResult && !posterConflictMessage"
      role="status"
      class="p-3 rounded-xl border text-xs font-bold transition-all"
      :class="officialPosterSavedResult.success ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-400' : 'bg-rose-500/10 border-rose-500/40 text-rose-400'"
    >
      {{ officialPosterSavedResult.message }}
    </div>

    <div
      v-if="storyPublishResult"
      role="status"
      class="p-3 rounded-xl border text-xs font-bold transition-all"
      :class="storyPublishResult.success ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-400' : 'bg-rose-500/10 border-rose-500/40 text-rose-400'"
    >
      {{ storyPublishResult.message }}
    </div>

    <div
      v-if="posterUrl"
      class="flex items-center justify-between px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-[11px] font-bold"
    >
      <span class="flex items-center gap-1.5">
        <span>✓</span>
        <span>Officiell affisch finns sparad</span>
      </span>
      <a
        :href="posterUrl"
        target="_blank"
        class="underline hover:text-emerald-300 font-mono text-[10px]"
      >
        Visa ↗
      </a>
    </div>

    <button
      v-if="isAdmin"
      type="button"
      class="btn btn-warning btn-sm rounded-xl font-bold flex items-center justify-center gap-2 shadow-md shadow-warning/20 cursor-pointer text-stone-900"
      :disabled="isSavingOfficialPoster"
      @click="emit('saveOfficial')"
    >
      <span v-if="isSavingOfficialPoster" class="loading loading-spinner loading-xs" />
      <span v-else>💾</span>
      <span>{{ isSavingOfficialPoster ? 'Sparar till giget...' : 'Spara som officiell affisch' }}</span>
    </button>

    <button
      v-if="isAdmin"
      type="button"
      class="btn btn-secondary btn-sm rounded-xl font-bold flex items-center justify-center gap-2 shadow-md shadow-secondary/25 cursor-pointer"
      :disabled="isPublishingStory"
      @click="emit('publishStory')"
    >
      <span v-if="isPublishingStory" class="loading loading-spinner loading-xs" />
      <span v-else>🚀</span>
      <span>{{ isPublishingStory ? 'Publicerar Story...' : 'Publicera Story (FB & IG 24h)' }}</span>
    </button>

    <button
      type="button"
      class="btn btn-primary btn-sm rounded-xl font-bold flex items-center justify-center gap-2 shadow-md shadow-primary/25 cursor-pointer"
      :disabled="isGenerating"
      @click="emit('download')"
    >
      <span>📥</span>
      <span>Ladda ner affisch (PNG)</span>
    </button>

    <div class="grid grid-cols-2 gap-2">
      <button
        type="button"
        class="btn btn-outline btn-secondary btn-sm rounded-xl font-bold flex items-center justify-center gap-1.5"
        @click="emit('copy')"
      >
        <span>📋</span>
        <span>{{ copyToast ? '✓ Kopierad!' : 'Kopiera bild' }}</span>
      </button>

      <button
        type="button"
        class="btn btn-outline btn-ghost btn-sm rounded-xl font-bold flex items-center justify-center gap-1.5"
        @click="emit('print')"
      >
        <span>🖨️</span>
        <span>Skriv ut (A4)</span>
      </button>
    </div>
  </div>
</template>
