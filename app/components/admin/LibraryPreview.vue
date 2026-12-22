<script setup lang="ts">
import { loadReviewedCover } from '../../../shared/utils/reviewed-cover'
import type { LibraryItem } from '~/composables/useMediaLibrary'

const props = defineProps<{ item: LibraryItem; large?: boolean }>()
const failed = ref(false)
const loaded = ref(false)
const reviewed = ref<string>()
const src = computed(() => props.item.previewUrl ?? reviewed.value
  ?? (props.item.type === 'image' ? props.item.archiveSource : null))
const viewer = ref<HTMLDialogElement>()
const zoom = ref(false)
function openViewer() {
  zoom.value = false
  viewer.value?.showModal()
}
watch(src, () => {
  loaded.value = false
})
watch(() => props.item, async (item, _, onCleanup) => {
  viewer.value?.close()
  failed.value = false
  loaded.value = false
  reviewed.value = undefined
  if (!import.meta.client || !item.reviewSource || item.isProtected || item.previewUrl) return
  const controller = new AbortController()
  let objectUrl: string | undefined
  onCleanup(() => {
    controller.abort()
    if (objectUrl) URL.revokeObjectURL(objectUrl)
  })
  try {
    const blob = await loadReviewedCover(item.reviewSource, controller.signal)
    if (controller.signal.aborted) return
    objectUrl = URL.createObjectURL(blob)
    reviewed.value = objectUrl
  } catch {
    if (!controller.signal.aborted) failed.value = true
  }
}, { immediate: true })
const labels: Record<string, string> = {
  image: 'Bild', video: 'Video', audio: 'Ljud', document: 'Dokument', other: 'Fil',
}
</script>

<template>
  <component
    :is="large && src && !failed ? 'button' : 'span'"
    class="preview"
    :class="{ large }"
    :type="large && src ? 'button' : undefined"
    :aria-label="large && src ? 'Öppna hela bilden: ' + item.name : undefined"
    @click="large && src && !failed && openViewer()"
  >
    <span
      v-if="src && !failed && !loaded"
      class="skeleton preview-skeleton motion-reduce:animate-none"
      aria-hidden="true"
    />
    <img
      v-if="src && !failed"
      :src="src"
      :alt="large ? item.name : ''"
      :loading="large ? 'eager' : 'lazy'"
      referrerpolicy="no-referrer"
      :class="{ 'is-loading': !loaded }"
      @load="loaded = true"
      @error="failed = true; loaded = true"
    >
    <audio
      v-else-if="large && item.type === 'audio' && item.archiveSource"
      :key="item.id"
      :src="item.archiveSource"
      controls
      preload="none"
      :aria-label="item.name"
    />
    <span v-else>
      <strong class="font-heading block">{{ labels[item.type] || 'Fil' }}</strong>
      <small v-if="failed">Bilden kunde inte visas</small>
      <small v-else-if="large">Ingen förhandsvisning</small>
    </span>
  </component>
  <Teleport v-if="large && src" to="body">
    <dialog ref="viewer" class="media-viewer" :aria-label="item.name" @click.self="viewer?.close()">
      <header>
        <strong>{{ item.name }}</strong>
        <button type="button" @click="zoom = !zoom">{{ zoom ? 'Anpassa' : 'Originalstorlek' }}</button>
        <button type="button" autofocus @click="viewer?.close()">Stäng ×</button>
      </header>
      <div :class="{ zoom }" tabindex="0">
        <img :src="src" :alt="item.name" referrerpolicy="no-referrer">
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.preview {
  display: grid;
  place-items: center;
  position: relative;
  aspect-ratio: 3 / 2;
  overflow: hidden;
  color: #ebd29c;
  text-align: center;
  background: radial-gradient(ellipse at top, #443425, #1d1814);
  grid-template-rows: minmax(0, 1fr);
  grid-template-columns: minmax(0, 1fr);
}
.preview-skeleton {
  position: absolute;
  inset: 0;
  border-radius: 0;
  background-color: color-mix(in srgb, var(--color-base-300) 80%, transparent);
  pointer-events: none;
}
.preview img { width: 100%; height: 100%; object-fit: cover; transition: opacity 0.2s ease; }
.preview img.is-loading { opacity: 0; }
.large { border-radius: .5rem; width: 100%; }
button.large { padding: 0; cursor: zoom-in; position: relative; }
button.large::after { content: 'Förstora ⤢'; position: absolute; bottom: .4rem; right: .4rem; background: #170f09eb; color: #ffdfa2; padding: .2rem .55rem; border-radius: .35rem; }
audio { max-width: 95%; }
.media-viewer { margin: auto; width: 96vw; max-width: 96vw; height: 94dvh; max-height: 94dvh; color: #ffe3b2; background: #180f0a; border: 1px solid #aa814f; border-radius: .75rem; padding: 0; }
.media-viewer[open] { display: grid; grid-template-rows: auto minmax(0, 1fr); }
.media-viewer::backdrop { background: #090603eb; }
header { display: flex; align-items: center; gap: .6rem; padding: .6rem; flex-wrap: wrap; }
header strong { flex: 1 1 9rem; min-width: 0; text-overflow: ellipsis; overflow: hidden; white-space: nowrap; }
header button { min-height: 44px; padding: 0 .7rem; border: 1px solid #aa814f; background: #261911; color: #ffe3b2; border-radius: .45rem; cursor: pointer; }
header button:hover { border-color: #ffdfa2; background: #342318; }
.media-viewer :focus-visible { outline: 3px solid #ffdfa2; outline-offset: 2px; }
.media-viewer div { display: flex; min-width: 0; min-height: 0; overflow: auto; overscroll-behavior: contain; }
.media-viewer img { max-width: 100%; max-height: 100%; width: auto; height: auto; object-fit: contain; margin: auto; }
.zoom img { max-width: none; max-height: none; }
.large img { object-fit: contain; }
</style>
