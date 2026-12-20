<script setup lang="ts">
import { registerDuplicatePromptHost, useDuplicateUploadPrompt } from '~/composables/useDuplicateUploadPrompt'

const { activePrompt, resolvePrompt } = useDuplicateUploadPrompt()

const dialog = ref<HTMLDialogElement>()
const primaryActionRef = ref<HTMLButtonElement>()
let unregisterHost: (() => void) | null = null

const primary = computed(() => activePrompt.value?.matches[0] ?? null)
const extraDuplicateCount = computed(() => Math.max(0, (activePrompt.value?.matches.length ?? 0) - 1))

const entities: Record<string, string> = {
  song: 'Låt', gallery_item: 'Galleri', gig: 'Spelning', band_member: 'Bandmedlem',
  news_post: 'Nyhet', epk_document: 'Pressdokument', video: 'Video', fan_submission: 'Fan Central',
  site_setting: 'Inställningar', admin: 'Profil', voice_memo: 'Idébank',
}
const fields: Record<string, string> = {
  cover_image: 'Omslag', cover_image_url: 'Omslagsbild', media_url: 'Media', photo_url: 'Foto',
  audio_url: 'Ljud', embed_url: 'Inbäddning', poster_url: 'Affisch', file_url: 'Dokument',
  thumbnail_url: 'Miniatyr', notes_sv: 'Anteckningar', notes_en: 'Anteckningar',
  body_sv: 'Brödtext', body_en: 'Brödtext', url: 'Video',
}
const publication: Record<string, string> = {
  published: 'Publicerad', draft: 'Utkast', scheduled: 'Schemalagd', inactive: 'Inaktiv',
  pending: 'Väntar på granskning', rejected: 'Avvisad', internal: 'Intern',
}
const places: Record<string, string> = { gallery: 'Galleri', band: 'Om bandet', epk: 'Presskit' }

function formatSize(bytes: number) {
  if (bytes < 1000000) {
    return new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 0 }).format(Math.max(1, Math.round(bytes / 1000))) + ' KB'
  }
  return new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 2 }).format(bytes / 1000000) + ' MB'
}

function formatMeta() {
  const item = primary.value?.asset
  if (!item) return ''
  return [
    item.contentType,
    item.width && item.height ? `${item.width} × ${item.height} px` : null,
    item.sizeBytes == null ? null : formatSize(item.sizeBytes),
  ].filter(Boolean).join(' · ')
}

function useExisting() {
  const match = primary.value
  if (!match?.asset.previewUrl) {
    cancel()
    return
  }
  if (dialog.value?.open) dialog.value.close()
  resolvePrompt({
    decision: 'use_existing',
    url: match.asset.previewUrl,
    name: match.asset.name,
    assetId: match.asset.id,
  })
}

function uploadAnyway() {
  if (dialog.value?.open) dialog.value.close()
  resolvePrompt({ decision: 'upload_anyway' })
}

function cancel() {
  if (dialog.value?.open) dialog.value.close()
  resolvePrompt({ decision: 'cancel' })
}

watch(activePrompt, async (next) => {
  if (!import.meta.client) return
  if (next) {
    await nextTick()
    if (dialog.value && !dialog.value.open) {
      dialog.value.showModal()
    }
    primaryActionRef.value?.focus({ preventScroll: true })
  } else if (dialog.value?.open) {
    dialog.value.close()
  }
})

onMounted(() => {
  unregisterHost = registerDuplicatePromptHost()
})

onBeforeUnmount(() => {
  unregisterHost?.()
  unregisterHost = null
})
</script>

<template>
  <dialog
    ref="dialog"
    class="dup-dialog bg-base-100 text-base-content"
    aria-labelledby="dup-dialog-title"
    aria-describedby="dup-dialog-desc"
    @cancel.prevent="cancel"
    @click.self="cancel"
  >
    <div v-if="activePrompt && primary" class="dup-shell">
      <header class="dup-header">
        <div>
          <h2 id="dup-dialog-title" class="font-heading text-xl text-primary font-bold">
            Bilden finns redan i mediebiblioteket.
          </h2>
          <p id="dup-dialog-desc" class="text-sm text-base-content/90 mt-1">
            Vill du använda den befintliga bilden?
          </p>
        </div>
        <button type="button" class="dup-btn dup-close" aria-label="Avbryt" @click="cancel">
          Stäng ×
        </button>
      </header>

      <div class="dup-body">
        <div class="dup-preview">
          <AdminLibraryPreview :key="primary.asset.id" :item="primary.asset" large />
        </div>

        <div class="dup-info">
          <h3 class="font-heading text-lg text-primary font-bold break-words">
            {{ primary.asset.name }}
          </h3>
          <small v-if="primary.asset.customName && primary.asset.originalName" class="block text-xs opacity-75 break-all">
            Originalfil: {{ primary.asset.originalName }}
          </small>
          <small class="block text-xs opacity-85">{{ formatMeta() }}</small>
          <small class="block text-xs opacity-80">
            Registrerad {{ new Date(primary.asset.createdAt).toLocaleDateString('sv-SE') }}
          </small>
          <small v-if="extraDuplicateCount > 0" class="block text-xs text-primary/90 font-medium">
            + {{ extraDuplicateCount }} {{ extraDuplicateCount === 1 ? 'annan identisk kopia' : 'andra identiska kopior' }} finns i biblioteket.
          </small>

          <div class="dup-usage">
            <h4 class="font-heading text-sm text-primary font-bold">
              Användning · {{ primary.usage.counts.verifiedFields }} fält
            </h4>
            <p v-if="!primary.usage.locations.length" class="text-xs opacity-80">
              Ingen användning hittad i kontrollerat innehåll.
            </p>
            <ul v-else class="dup-usage-list">
              <li v-for="(loc, idx) in primary.usage.locations.slice(0, 6)" :key="idx">
                <strong class="block text-xs">
                  {{ entities[loc.entityType] || loc.entityType }}<template v-if="loc.label"> · {{ loc.label }}</template>
                </strong>
                <small class="block text-[11px] opacity-80">
                  {{ fields[loc.fieldName || ''] || 'Fil' }} {{ loc.locale?.toUpperCase() }} · {{ publication[loc.publicationStatus] || loc.publicationStatus }}
                </small>
                <small v-if="loc.presentations?.length" class="block text-[11px] opacity-85">
                  {{ loc.presentations.map(key => places[key] || key).join(' · ') }}
                </small>
              </li>
            </ul>
            <small v-if="primary.usage.locations.length > 6" class="block text-[11px] opacity-75">
              …och {{ primary.usage.locations.length - 6 }} fler platser.
            </small>
          </div>
        </div>
      </div>

      <footer class="dup-actions">
        <button
          ref="primaryActionRef"
          type="button"
          class="dup-btn dup-primary"
          @click="useExisting"
        >
          Använd befintlig bild
        </button>
        <button
          type="button"
          class="dup-btn dup-secondary"
          @click="uploadAnyway"
        >
          Ladda upp ändå
        </button>
        <button
          type="button"
          class="dup-btn dup-cancel"
          @click="cancel"
        >
          Avbryt
        </button>
      </footer>
    </div>
  </dialog>
</template>

<style scoped>
.dup-dialog {
  margin: auto;
  width: min(40rem, 94vw);
  max-width: 94vw;
  max-height: 92dvh;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--color-primary) 55%, transparent);
  border-radius: 1rem;
  overflow: hidden;
  box-shadow: 0 24px 60px #000000a6;
}
.dup-dialog::backdrop {
  background: #0d0804cc;
  backdrop-filter: blur(4px);
}
.dup-shell {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  max-height: 92dvh;
}
.dup-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: .75rem;
  padding: .95rem 1.15rem;
  border-bottom: 1px solid color-mix(in srgb, var(--color-primary) 28%, transparent);
  background: var(--color-base-200);
}
.dup-body {
  display: grid;
  grid-template-columns: minmax(170px, 42%) minmax(0, 1fr);
  gap: 1rem;
  padding: 1rem 1.15rem;
  overflow: auto;
  min-height: 0;
}
.dup-preview,
.dup-info {
  min-width: 0;
}
.dup-info {
  display: grid;
  align-content: start;
  gap: .3rem;
}
.dup-usage {
  margin-top: .5rem;
  padding-top: .5rem;
  border-top: 1px solid color-mix(in srgb, var(--color-primary) 25%, transparent);
  display: grid;
  gap: .35rem;
}
.dup-usage-list li {
  padding: .35rem 0;
  border-top: 1px solid color-mix(in srgb, var(--color-primary) 18%, transparent);
}
.dup-actions {
  display: flex;
  flex-wrap: wrap;
  gap: .55rem;
  padding: .9rem 1.15rem;
  border-top: 1px solid color-mix(in srgb, var(--color-primary) 28%, transparent);
  background: var(--color-base-200);
}
.dup-btn {
  min-height: 44px;
  padding: .55rem .95rem;
  border-radius: .6rem;
  font-weight: 600;
  font-size: .875rem;
  cursor: pointer;
  border: 1px solid color-mix(in srgb, var(--color-primary) 38%, transparent);
  background: var(--color-base-100);
  color: var(--color-base-content);
}
.dup-btn:hover {
  border-color: var(--color-primary);
}
.dup-btn:focus-visible {
  outline: 3px solid var(--color-primary);
  outline-offset: 2px;
}
.dup-primary {
  background: var(--color-primary);
  color: var(--color-primary-content);
  border-color: var(--color-primary);
  font-weight: 700;
}
.dup-close {
  flex-shrink: 0;
}
.dup-cancel {
  margin-left: auto;
}
@media (max-width: 640px) {
  .dup-body {
    grid-template-columns: minmax(0, 1fr);
  }
  .dup-actions {
    flex-direction: column;
  }
  .dup-btn {
    width: 100%;
  }
  .dup-close {
    width: auto;
  }
  .dup-cancel {
    margin-left: 0;
  }
}
</style>
