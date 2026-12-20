<script setup lang="ts">
import type { getLibraryUsage } from '../../../server/utils/media/library'
import type { LibraryItem } from '~/composables/useMediaLibrary'
import { createLatestSelectionGuard } from '~/utils/async-selection-guard'

export interface SelectedLibraryImage {
  id: string
  url: string
  name: string
  width: number | null
  height: number | null
}

type Usage = Awaited<ReturnType<typeof getLibraryUsage>>

const props = withDefaults(defineProps<{
  modelValue: boolean
  currentUrl?: string | null
  title?: string
  confirmLabel?: string
}>(), {
  currentUrl: null,
  title: 'Välj från mediebiblioteket',
  confirmLabel: 'Använd denna bild',
})

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  select: [image: SelectedLibraryImage]
}>()

const dialog = ref<HTMLDialogElement>()
const heading = ref<HTMLElement>()
const bodyRef = ref<HTMLElement>()
const backRef = ref<HTMLButtonElement>()
const search = ref('')
const usageFilter = ref<'all' | 'indexed' | 'unindexed'>('all')
const sort = ref<'newest' | 'oldest' | 'name'>('newest')
const usageFilterOptions = [
  { value: 'all', label: 'Alla bilder' },
  { value: 'indexed', label: 'Med registerträff' },
  { value: 'unindexed', label: 'Utan registerträff' },
] as const
const page = ref(1)
const items = shallowRef<LibraryItem[]>([])
const hasMore = ref(false)
const loading = ref(false)
const listError = ref('')
const selectedItem = shallowRef<LibraryItem | null>(null)
const usage = shallowRef<Usage | null>(null)
const usageLoading = ref(false)
const usageError = ref('')
const mobileDetail = ref(false)

const listGuard = createLatestSelectionGuard()
const usageGuard = createLatestSelectionGuard()
let searchTimer: ReturnType<typeof setTimeout> | undefined
let listAbort: AbortController | undefined
let usageAbort: AbortController | undefined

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

function formatMeta(item: LibraryItem) {
  return [
    item.contentType,
    item.width && item.height ? `${item.width} × ${item.height} px` : null,
    item.sizeBytes == null ? null : formatSize(item.sizeBytes),
  ].filter(Boolean).join(' · ')
}

function tileSummary(item: LibraryItem) {
  if (props.currentUrl && item.previewUrl === props.currentUrl) return 'Nuvarande bild'
  const n = item.indexedReferenceCount
  return n ? `${n} ${n === 1 ? 'registerträff' : 'registerträffar'}` : 'Utan registerträff'
}

function clearUsage() {
  usageGuard.invalidate()
  usageAbort?.abort()
  usage.value = null
  usageLoading.value = false
  usageError.value = ''
}

async function inspectItem(item: LibraryItem, openMobile = false) {
  selectedItem.value = item
  if (openMobile && import.meta.client && window.matchMedia('(max-width: 767px)').matches) {
    mobileDetail.value = true
    await nextTick()
    bodyRef.value?.scrollTo(0, 0)
    backRef.value?.focus({ preventScroll: true })
  }
  clearUsage()
  const token = usageGuard.begin()
  usageAbort = new AbortController()
  usageLoading.value = true
  try {
    const result = await $fetch<Usage>(`/api/admin/media/assets/${encodeURIComponent(item.id)}/usage`, {
      signal: usageAbort.signal, retry: 0, timeout: 20000,
    })
    if (!token.isCurrent()) return
    usage.value = result
  } catch (err) {
    if (!token.isCurrent()) return
    const status = (err as { statusCode?: number })?.statusCode
    usageError.value = status === 401
      ? 'Din inloggning har gått ut. Logga in igen.'
      : 'Användningen kunde inte kontrolleras just nu.'
  } finally {
    if (token.isCurrent()) usageLoading.value = false
  }
}

function loadPage(nextPage = 1, delay = 0) {
  clearTimeout(searchTimer)
  listAbort?.abort()
  const token = listGuard.begin()
  page.value = nextPage
  loading.value = true
  listError.value = ''
  items.value = []
  hasMore.value = false
  selectedItem.value = null
  mobileDetail.value = false
  clearUsage()

  searchTimer = setTimeout(async () => {
    listAbort = new AbortController()
    try {
      const data = await $fetch<{ items: LibraryItem[]; hasMore: boolean }>('/api/admin/media/assets', {
        query: {
          q: search.value.trim(),
          type: 'image',
          usage: usageFilter.value,
          status: 'selectable',
          sort: sort.value,
          page: nextPage,
          limit: 12,
        },
        signal: listAbort.signal,
        retry: 0,
        timeout: 20000,
      })
      if (!token.isCurrent()) return
      const eligible = data.items.filter(item => Boolean(item.previewUrl))
      items.value = eligible
      hasMore.value = data.hasMore
      const matchedCurrent = props.currentUrl
        ? eligible.find(item => item.previewUrl === props.currentUrl)
        : undefined
      const initial = matchedCurrent || eligible[0]
      if (initial && import.meta.client && window.matchMedia('(min-width: 768px)').matches) {
        void inspectItem(initial, false)
      }
    } catch (err) {
      if (!token.isCurrent()) return
      const status = (err as { statusCode?: number })?.statusCode
      listError.value = status === 401
        ? 'Din inloggning har gått ut. Logga in igen.'
        : 'Kunde inte hämta bilder ur mediebiblioteket.'
    } finally {
      if (token.isCurrent()) loading.value = false
    }
  }, delay)
}

function close() {
  if (dialog.value?.open) dialog.value.close()
  emit('update:modelValue', false)
}

function confirmSelection() {
  const item = selectedItem.value
  if (!item?.previewUrl) return
  emit('select', {
    id: item.id,
    url: item.previewUrl,
    name: item.name,
    width: item.width ?? null,
    height: item.height ?? null,
  })
  close()
}

watch(() => props.modelValue, async (open) => {
  if (!import.meta.client) return
  if (open) {
    search.value = ''
    usageFilter.value = 'all'
    sort.value = 'newest'
    await nextTick()
    if (dialog.value && !dialog.value.open) {
      dialog.value.showModal()
    }
    heading.value?.focus({ preventScroll: true })
    loadPage(1, 0)
  } else {
    clearTimeout(searchTimer)
    listAbort?.abort()
    clearUsage()
    if (dialog.value?.open) dialog.value.close()
  }
})

watch(search, () => {
  if (props.modelValue) loadPage(1, 250)
})

watch([sort, usageFilter], () => {
  if (props.modelValue) loadPage(1, 0)
})

onBeforeUnmount(() => {
  clearTimeout(searchTimer)
  listGuard.dispose()
  usageGuard.dispose()
  listAbort?.abort()
  usageAbort?.abort()
})
</script>

<template>
  <dialog
    ref="dialog"
    class="picker bg-base-100 text-base-content"
    :aria-label="title"
    @cancel.prevent="close"
    @click.self="close"
  >
    <div class="picker-shell" :class="{ inspecting: mobileDetail }">
      <div class="picker-header">
        <div>
          <h2 ref="heading" tabindex="-1" class="font-heading text-xl sm:text-2xl text-primary font-bold">
            {{ title }}
          </h2>
          <p class="text-xs text-base-content/75">
            Återanvänd en verifierad bild från biblioteket utan duplicering. Inget sparas förrän du sparar i formuläret.
          </p>
        </div>
        <button type="button" class="picker-btn" @click="close">
          Stäng ×
        </button>
      </div>

      <div ref="bodyRef" class="picker-body">
        <section aria-label="Sökbara bilder" class="picker-catalogue">
          <div class="picker-tools">
            <input
              v-model="search"
              type="search"
              maxlength="100"
              placeholder="Sök efter namn eller filnamn…"
              aria-label="Sök efter bild i mediebiblioteket"
            >
            <select v-model="sort" aria-label="Sortera bilder">
              <option value="newest">Senaste först</option>
              <option value="oldest">Äldsta först</option>
              <option value="name">Namn A–Ö</option>
            </select>
          </div>

          <div class="picker-filters" role="group" aria-label="Filtrera på registerträffar">
            <button
              v-for="opt in usageFilterOptions"
              :key="opt.value"
              type="button"
              class="picker-chip"
              :aria-pressed="usageFilter === opt.value"
              @click="usageFilter = opt.value"
            >
              {{ opt.label }}
            </button>
          </div>

          <div role="status" class="text-xs text-base-content/80 my-2">
            <template v-if="loading">Hämtar bilder…</template>
            <template v-else-if="listError">
              {{ listError }}
              <button type="button" class="picker-btn ml-2" @click="loadPage(page, 0)">Försök igen</button>
            </template>
            <template v-else-if="!items.length">
              {{ search.trim() || usageFilter !== 'all' ? 'Inga verifierade bilder matchade sökningen eller filtret.' : 'Inga valbara bilder hittades.' }}
            </template>
            <template v-else>
              Välj en bild för att se användning och förhandsvisa i full storlek.
            </template>
          </div>

          <div v-if="loading && !items.length" class="picker-tiles" aria-hidden="true">
            <div v-for="n in 6" :key="n" class="picker-skeleton">
              <div class="skeleton picker-skeleton-thumb motion-reduce:animate-none" />
              <div class="p-2.5 space-y-1.5">
                <div class="skeleton h-3 w-4/5 bg-base-300 motion-reduce:animate-none" />
                <div class="skeleton h-2.5 w-3/5 bg-base-300 motion-reduce:animate-none" />
              </div>
            </div>
          </div>

          <div v-else class="picker-tiles">
            <button
              v-for="item in items"
              :key="item.id"
              type="button"
              class="picker-tile"
              :aria-pressed="selectedItem?.id === item.id"
              @click="inspectItem(item, true)"
            >
              <AdminLibraryPreview :item="item" />
              <span class="block px-2.5 pt-2 pb-2.5">
                <strong class="block text-xs leading-snug">{{ item.name }}</strong>
                <small class="inline-flex items-center gap-1.5 text-[11px] opacity-85">
                  <span
                    class="status status-xs shrink-0"
                    :class="props.currentUrl && item.previewUrl === props.currentUrl ? 'status-info' : 'status-success'"
                    aria-hidden="true"
                  />
                  <span>{{ tileSummary(item) }}</span>
                </small>
              </span>
            </button>
          </div>

          <nav v-if="page > 1 || hasMore" aria-label="Bildsidor" class="flex justify-center mt-4">
            <div class="join">
              <button type="button" class="picker-btn join-item" :disabled="page === 1 || loading" @click="loadPage(page - 1, 0)">
                ← Föregående
              </button>
              <span class="picker-page-indicator join-item" aria-current="page">Sida {{ page }}</span>
              <button type="button" class="picker-btn join-item" :disabled="!hasMore || loading" @click="loadPage(page + 1, 0)">
                Nästa →
              </button>
            </div>
          </nav>
        </section>

        <aside aria-label="Vald bild" aria-live="polite" class="picker-detail">
          <button ref="backRef" type="button" class="picker-btn picker-back" @click="mobileDetail = false">
            ← Alla bilder
          </button>

          <p v-if="!selectedItem" class="text-sm text-base-content/75">
            Välj en bild i listan för att förhandsgranska den och se var den används.
          </p>

          <template v-else>
            <AdminLibraryPreview :key="selectedItem.id" :item="selectedItem" large />
            <div class="space-y-1">
              <h3 class="font-heading text-lg text-primary font-bold break-words">
                {{ selectedItem.name }}
              </h3>
              <small v-if="selectedItem.customName && selectedItem.originalName" class="block text-xs opacity-75 break-all">
                Originalfil: {{ selectedItem.originalName }}
              </small>
              <small class="block text-xs opacity-85">{{ formatMeta(selectedItem) }}</small>
              <small class="inline-flex items-center gap-1.5 text-xs opacity-85">
                <span class="status status-xs status-success shrink-0" aria-hidden="true" />
                <span>Verifierad · Registrerad {{ new Date(selectedItem.createdAt).toLocaleDateString('sv-SE') }}</span>
              </small>
            </div>

            <button
              type="button"
              class="picker-confirm"
              :disabled="!selectedItem.previewUrl"
              @click="confirmSelection"
            >
              {{ confirmLabel }}
            </button>

            <div class="picker-usage">
              <div v-if="usageLoading" class="text-xs opacity-80">Kontrollerar användning…</div>
              <div v-else-if="usageError" role="alert" class="text-xs text-error space-y-1">
                <p>{{ usageError }}</p>
                <button type="button" class="picker-btn" @click="inspectItem(selectedItem, false)">Försök igen</button>
              </div>
              <template v-else-if="usage">
                <h4 class="font-heading text-sm text-primary font-bold">
                  Användning · {{ usage.counts.verifiedFields }} fält
                </h4>
                <p v-if="!usage.locations.length" class="text-xs opacity-80">
                  Ingen användning hittad i kontrollerat innehåll.
                </p>
                <ul v-else class="picker-usage-list">
                  <li v-for="(loc, idx) in usage.locations" :key="idx">
                    <strong class="block text-xs">
                      {{ entities[loc.entityType] || loc.entityType }}<template v-if="loc.label"> · {{ loc.label }}</template>
                    </strong>
                    <small v-if="loc.restricted" class="block text-[11px] opacity-80">
                      Begränsad information · {{ publication[loc.publicationStatus] || loc.publicationStatus }}
                    </small>
                    <template v-else>
                      <small class="block text-[11px] opacity-80">
                        {{ fields[loc.fieldName || ''] || 'Fil' }} {{ loc.locale?.toUpperCase() }} · {{ publication[loc.publicationStatus] || loc.publicationStatus }}
                      </small>
                      <small v-if="loc.presentations?.length" class="block text-[11px] opacity-85">
                        {{ loc.presentations.map(key => places[key] || key).join(' · ') }}
                      </small>
                    </template>
                  </li>
                </ul>
              </template>
            </div>
          </template>
        </aside>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.picker {
  margin: auto;
  width: min(72rem, 96vw);
  max-width: 96vw;
  height: min(54rem, 92dvh);
  max-height: 92dvh;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--color-primary) 55%, transparent);
  border-radius: 1rem;
  overflow: hidden;
  box-shadow: 0 24px 60px #000000a6;
}
.picker::backdrop {
  background: #0d0804cc;
  backdrop-filter: blur(4px);
}
.picker-shell {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  height: 100%;
  overflow: hidden;
}
.picker-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: .75rem;
  padding: .9rem 1.1rem;
  border-bottom: 1px solid color-mix(in srgb, var(--color-primary) 28%, transparent);
  background: var(--color-base-200);
}
.picker-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(270px, 35%);
  min-height: 0;
  overflow: hidden;
}
.picker-catalogue,
.picker-detail {
  min-width: 0;
  min-height: 0;
  overflow: auto;
  padding: 1rem 1.1rem;
}
.picker-detail {
  display: grid;
  align-content: start;
  gap: .75rem;
  border-left: 1px solid color-mix(in srgb, var(--color-primary) 25%, transparent);
  background: var(--color-base-200);
}
.picker-tools {
  display: grid;
  grid-template-columns: minmax(10em, 1fr) auto;
  gap: .5rem;
}
.picker-filters {
  display: flex;
  flex-wrap: wrap;
  gap: .35rem;
  margin-top: .55rem;
}
.picker-chip {
  min-height: 40px;
  padding: .3rem .75rem;
  border-radius: 999px;
  font-size: .78rem;
  font-weight: 600;
  border: 1px solid color-mix(in srgb, var(--color-primary) 35%, transparent);
  background: var(--color-base-200);
  color: var(--color-base-content);
}
.picker-chip[aria-pressed='true'] {
  background: var(--color-primary);
  color: var(--color-primary-content);
  border-color: var(--color-primary);
  font-weight: 700;
}
.picker-skeleton {
  border: 1px solid color-mix(in srgb, var(--color-primary) 24%, transparent);
  background: var(--color-base-200);
  border-radius: .6rem;
  overflow: hidden;
}
.picker-skeleton-thumb {
  aspect-ratio: 3 / 2;
  width: 100%;
  border-radius: 0;
  background-color: var(--color-base-300);
}
.picker-page-indicator {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: .5rem .85rem;
  background: var(--color-primary);
  color: var(--color-primary-content);
  border: 1px solid var(--color-primary);
  font-size: .78rem;
  font-weight: 700;
}
.picker .join .join-item {
  border-radius: 0;
}
.picker .join .join-item:first-child {
  border-top-left-radius: .6rem;
  border-bottom-left-radius: .6rem;
}
.picker .join .join-item:last-child {
  border-top-right-radius: .6rem;
  border-bottom-right-radius: .6rem;
}
.picker :is(input, select, button.picker-btn, button.picker-tile, button.picker-confirm) {
  min-height: 44px;
  min-width: 0;
  max-width: 100%;
  border-radius: .6rem;
}
.picker :is(input, select, button.picker-btn) {
  padding: .5rem .75rem;
  border: 1px solid color-mix(in srgb, var(--color-primary) 35%, transparent);
  background: var(--color-base-200);
  color: var(--color-base-content);
}
.picker :is(button, select):enabled {
  cursor: pointer;
}
.picker button:disabled {
  opacity: .55;
  cursor: not-allowed;
}
.picker :focus-visible {
  outline: 3px solid var(--color-primary);
  outline-offset: 2px;
}
.picker-tiles {
  display: grid;
  gap: .75rem;
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.picker-tile {
  padding: 0;
  overflow: hidden;
  text-align: left;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  border: 1px solid color-mix(in srgb, var(--color-primary) 30%, transparent);
  background: var(--color-base-200);
  color: var(--color-base-content);
}
.picker-tile strong {
  overflow-wrap: anywhere;
}
.picker-tile[aria-pressed='true'] {
  border-color: var(--color-primary);
  box-shadow: 0 0 0 2px var(--color-primary);
}
.picker-confirm {
  padding: .6rem 1rem;
  background: var(--color-primary);
  color: var(--color-primary-content);
  border: 1px solid var(--color-primary);
  font-weight: 700;
  width: 100%;
}
.picker-usage {
  border-top: 1px solid color-mix(in srgb, var(--color-primary) 25%, transparent);
  padding-top: .65rem;
  display: grid;
  gap: .4rem;
}
.picker-usage-list li {
  padding: .45rem 0;
  border-top: 1px solid color-mix(in srgb, var(--color-primary) 20%, transparent);
}
.picker-back {
  display: none;
  justify-self: start;
}
@media (max-width: 1024px) {
  .picker-tiles {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 767px) {
  .picker {
    width: 96vw;
    height: 94dvh;
  }
  .picker-body {
    display: block;
    overflow: auto;
  }
  .picker-catalogue,
  .picker-detail {
    overflow: visible;
    border-left: 0;
  }
  .picker-tools {
    grid-template-columns: minmax(0, 1fr);
  }
  .picker-back {
    display: inline-flex;
    align-items: center;
  }
  .inspecting .picker-catalogue,
  .picker-shell:not(.inspecting) .picker-detail {
    display: none;
  }
}
</style>
