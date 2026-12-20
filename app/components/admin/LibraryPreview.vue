<script setup lang="ts">
import type { LibraryItem } from '~/composables/useMediaLibrary'

const props = defineProps<{ item: LibraryItem; large?: boolean }>()
const failed = ref(false)
watch(() => [props.item.id, props.item.previewUrl], () => { failed.value = false })
const labels: Record<string, string> = {
  image: 'Bild', video: 'Video', audio: 'Ljud', document: 'Dokument', other: 'Fil',
}
</script>

<template>
  <span class="preview" :class="{ large }">
    <img
      v-if="item.previewUrl && !failed"
      :src="item.previewUrl"
      :alt="large ? item.name : ''"
      :loading="large ? 'eager' : 'lazy'"
      referrerpolicy="no-referrer"
      @error="failed = true"
    >
    <span v-else>
      <strong class="font-heading block">{{ labels[item.type] || 'Fil' }}</strong>
      <small v-if="failed">Bilden kunde inte visas</small>
      <small v-else-if="large">Ingen förhandsvisning</small>
    </span>
  </span>
</template>

<style scoped>
.preview {
  display: grid;
  place-items: center;
  aspect-ratio: 3 / 2;
  overflow: hidden;
  color: #ebd29c;
  text-align: center;
  background: radial-gradient(ellipse at top, #443425, #1d1814);
  grid-template-rows: minmax(0, 1fr);
  grid-template-columns: minmax(0, 1fr);
}
.preview img { width: 100%; height: 100%; object-fit: cover; }
.large { border-radius: .5rem; }
.large img { object-fit: contain; }
</style>
