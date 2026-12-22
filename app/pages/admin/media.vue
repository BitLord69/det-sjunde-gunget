<script setup lang="ts">
import type { LibraryItem } from '~/composables/useMediaLibrary'

definePageMeta({ layout: 'admin', middleware: 'admin-auth' })
useSeoMeta({ title: 'Mediebibliotek | Det 7:e Gunget Admin' })

const { filters, page, items, hasMore, loading, error, selected, asset, usage,
  detailError, usageError, load, select, renameAsset } = useMediaLibrary()
const large = ref(false)
const mobileDetail = ref(false)
const replacing = ref(false)
const editingName = ref(false)
const draftName = ref('')
const savingName = ref(false)
const renameError = ref('')
const renameInputRef = ref<HTMLInputElement>()
function closeReplacement(refresh: boolean) {
  replacing.value = false
  if (refresh) changePage(page.value)
}
async function startRename() {
  if (!asset.value?.canRename) return
  draftName.value = asset.value.customName || asset.value.originalName || asset.value.name
  renameError.value = ''
  editingName.value = true
  await nextTick()
  renameInputRef.value?.focus({ preventScroll: true })
  renameInputRef.value?.select()
}
function cancelRename() {
  editingName.value = false
  renameError.value = ''
}
async function saveDisplayName(nextValue: string | null) {
  if (!asset.value || savingName.value) return
  savingName.value = true
  renameError.value = ''
  try {
    await renameAsset(asset.value.id, nextValue)
    editingName.value = false
  } catch (err: unknown) {
    const e = err as { data?: { message?: string }; message?: string }
    renameError.value = e?.data?.message || e?.message || 'Kunde inte spara visningsnamnet.'
  } finally {
    savingName.value = false
  }
}
const back = ref<HTMLButtonElement>()
const title = ref<HTMLElement>()
let trigger: HTMLButtonElement | null = null
let scroll = 0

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
const verification: Record<string, string> = {
  VERIFIED: 'Verifierad', UNVERIFIED: 'Ej verifierad', MISSING: 'Saknas',
  ERROR: 'Kontroll misslyckades', MISMATCH: 'Avvikelse',
}
const typeOptions = [
  { value: 'all', label: 'Alla' },
  { value: 'image', label: 'Bilder' },
  { value: 'audio', label: 'Ljud' },
  { value: 'video', label: 'Video' },
  { value: 'document', label: 'Dokument' },
  { value: 'other', label: 'Övrigt' },
] as const

const registryOptions = [
  { value: 'all', label: 'Alla', dot: '' },
  { value: 'indexed', label: 'Med träff', dot: 'status-success' },
  { value: 'unindexed', label: 'Utan träff', dot: 'status-neutral' },
  { value: 'protected', label: 'Skyddade', dot: 'status-warning' },
  { value: 'review', label: 'Kontroll', dot: 'status-error' },
  { value: 'pending', label: 'Väntar', dot: 'status-info' },
  { value: 'verified', label: 'Verifierade', dot: 'status-success' },
] as const

const registryFilter = computed({
  get: () => {
    if (filters.usage !== 'all') return filters.usage
    if (filters.status !== 'all') return filters.status
    return 'all'
  },
  set: (value: string) => {
    filters.usage = ['indexed', 'unindexed'].includes(value) ? value : 'all'
    filters.status = ['protected', 'pending', 'review', 'verified'].includes(value) ? value : 'all'
  },
})

const hasActiveFilter = computed(() =>
  Boolean(filters.q.trim()) || filters.type !== 'all' || filters.usage !== 'all' || filters.status !== 'all',
)

function statusTone(item: LibraryItem) {
  if (item.isProtected) return 'status-warning'
  if (item.classification === 'EXTERNAL_PROVIDER') return 'status-info'
  if (item.lifecycleStatus === 'PENDING_UPLOAD' || item.lifecycleStatus === 'UPLOADED_UNVERIFIED') return 'status-info'
  if (!item.ownershipConfirmed || item.lifecycleStatus === 'REQUIRES_REVIEW') return 'status-error'
  if (['MISSING', 'ERROR', 'MISMATCH'].includes(item.verificationStatus)) return 'status-error'
  if (item.verificationStatus === 'VERIFIED') return 'status-success'
  return 'status-neutral'
}

function summary(item: LibraryItem) {
  if (item.isProtected) return 'Skyddad'
  if (item.classification === 'EXTERNAL_PROVIDER') return 'Extern'
  if (item.lifecycleStatus === 'PENDING_UPLOAD') return 'Uppladdning pågår'
  if (!item.ownershipConfirmed || item.lifecycleStatus === 'REQUIRES_REVIEW') return 'Behöver kontrolleras'
  if (item.verificationStatus !== 'VERIFIED') return verification[item.verificationStatus] || 'Ej verifierad'
  const n = item.indexedReferenceCount
  return n ? n + (n === 1 ? ' registerträff' : ' registerträffar') : 'Utan registerträff'
}

function formatSize(bytes: number) {
  if (bytes < 1000000) {
    return new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 0 }).format(Math.max(1, Math.round(bytes / 1000))) + ' KB'
  }
  return new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 2 }).format(bytes / 1000000) + ' MB'
}

function metadata(item: LibraryItem) {
  return [
    item.contentType,
    item.width && item.height ? item.width + ' × ' + item.height + ' px' : null,
    item.sizeBytes == null ? null : formatSize(item.sizeBytes),
    item.durationSeconds == null ? null : item.durationSeconds + ' s',
  ].filter(Boolean).join(' · ')
}

function focusTop(el?: HTMLElement) {
  el?.focus({ preventScroll: true })
  el?.scrollIntoView({ block: 'start' })
}
async function openFile(id: string, event: MouseEvent) {
  trigger = event.currentTarget as HTMLButtonElement
  scroll = window.scrollY
  void select(id)
  mobileDetail.value = window.matchMedia('(max-width: 767px)').matches
  await nextTick()
  if (back.value?.offsetWidth) focusTop(back.value)
}
async function showGrid() {
  document.querySelector<HTMLAudioElement>('#media-detail audio')?.pause()
  mobileDetail.value = false
  await nextTick()
  trigger?.focus({ preventScroll: true })
  window.scrollTo(0, scroll)
}
function changePage(n: number) {
  load(n)
  focusTop(title.value)
}
watch(selected, id => {
  if (!id) mobileDetail.value = false
  editingName.value = false
  renameError.value = ''
})
onMounted(() => {
  large.value = document.body.classList.contains('reading-glasses-mode')
    || localStorage.getItem('gunget-glasses-mode') === 'true'
})
</script>

<template>
  <div class="mx-auto max-w-7xl px-3 sm:px-6 pt-3 pb-10 lg:px-10 space-y-6 font-sans">
    <AdminNavBar />
    <div class="library" :class="{ enlarged: large, inspecting: mobileDetail }">
      <div class="flex items-center justify-between gap-2 mb-5">
        <h1 ref="title" tabindex="-1" class="font-heading text-primary font-bold">Mediebibliotek</h1>
        <button type="button" aria-label="Läsglasögon" :aria-pressed="large" @click="large = !large">Aa</button>
      </div>
      <div class="layout">
        <section aria-label="Filer" class="catalogue">
          <div class="tools">
            <input v-model="filters.q" type="search" maxlength="100" placeholder="Sök efter en fil…" aria-label="Sök efter en fil">
            <select v-model="filters.sort" aria-label="Sortering">
              <option value="newest">Senaste först</option>
              <option value="oldest">Äldsta först</option>
              <option value="name">Namn A–Ö</option>
            </select>
          </div>
          <div class="filter-bars" aria-label="Snabbfilter">
            <div class="filter-group" role="group" aria-label="Filtyp">
              <span class="filter-label">Typ:</span>
              <button
                v-for="opt in typeOptions"
                :key="opt.value"
                type="button"
                class="filter-chip"
                :aria-pressed="filters.type === opt.value"
                @click="filters.type = opt.value"
              >
                {{ opt.label }}
              </button>
            </div>
            <div class="filter-group" role="group" aria-label="Registerstatus">
              <span class="filter-label">Register:</span>
              <button
                v-for="opt in registryOptions"
                :key="opt.value"
                type="button"
                class="filter-chip"
                :aria-pressed="registryFilter === opt.value"
                @click="registryFilter = opt.value"
              >
                <span v-if="opt.dot" class="status status-xs" :class="opt.dot" aria-hidden="true" />
                {{ opt.label }}
              </button>
            </div>
          </div>
          <div role="status" class="my-3">
            <template v-if="loading">Hämtar filer…</template>
            <template v-else-if="error">
              {{ error }} <button type="button" @click="load(page)">Försök igen</button>
            </template>
            <template v-else-if="!items.length">
              {{ hasActiveFilter ? 'Inga träffar. Prova ett annat sökord eller filter.' : 'Inga filer på den här sidan.' }}
            </template>
            <small v-else>Registerträffar är en ledtråd. Öppna filen för att se var den används.</small>
          </div>
          <div v-if="loading && !items.length" class="tiles" aria-hidden="true">
            <div v-for="n in 6" :key="n" class="tile-skeleton">
              <div class="skeleton tile-skeleton-thumb motion-reduce:animate-none" />
              <div class="tile-skeleton-body">
                <div class="skeleton tile-skeleton-line wide motion-reduce:animate-none" />
                <div class="skeleton tile-skeleton-line narrow motion-reduce:animate-none" />
              </div>
            </div>
          </div>
          <div v-else class="tiles">
            <button
              v-for="item in items" :key="item.id" type="button" class="tile"
              :aria-pressed="selected === item.id" aria-controls="media-detail"
              @click="openFile(item.id, $event)"
            >
              <AdminLibraryPreview :item="item" />
              <span class="block px-3 pt-2 pb-3">
                <strong class="block">{{ item.name }}</strong>
                <small class="status-text">
                  <span class="status status-xs shrink-0" :class="statusTone(item)" aria-hidden="true" />
                  <span>{{ summary(item) }}</span>
                </small>
              </span>
            </button>
          </div>
          <nav v-if="page > 1 || hasMore" aria-label="Filsidor" class="pagination-wrap mt-5">
            <div class="join">
              <button type="button" class="join-item" :disabled="page === 1 || loading" @click="changePage(page - 1)">← Föregående</button>
              <span class="join-item page-indicator" aria-current="page">Sida {{ page }}</span>
              <button type="button" class="join-item" :disabled="!hasMore || loading" @click="changePage(page + 1)">Nästa →</button>
            </div>
          </nav>
        </section>

        <aside id="media-detail" aria-label="Filinformation" aria-live="polite">
          <button ref="back" class="back" type="button" @click="showGrid">← Alla filer</button>
          <template v-if="!selected">Välj en fil för att se detaljer och användning.</template>
          <template v-else-if="detailError">
            {{ detailError }} <button type="button" @click="select(selected)">Försök igen</button>
          </template>
          <template v-else-if="!asset">Hämtar filinformation…</template>
          <template v-else>
            <AdminLibraryPreview :key="asset.id" :item="asset" large />
            <h2 class="font-heading text-primary font-bold">{{ asset.name }}</h2>
            <small v-if="asset.customName && asset.originalName">Originalfil: {{ asset.originalName }}</small>
            <div v-if="asset.canRename" class="rename-box">
              <button v-if="!editingName" type="button" class="rename-toggle" @click="startRename">
                Byt visningsnamn
              </button>
              <form v-else class="rename-form" @submit.prevent="saveDisplayName(draftName)">
                <label class="sr-only" for="media-display-name-input">Visningsnamn</label>
                <input
                  id="media-display-name-input"
                  ref="renameInputRef"
                  v-model="draftName"
                  type="text"
                  maxlength="120"
                  placeholder="T.ex. Bandfoto – December 2026"
                  :disabled="savingName"
                >
                <div class="rename-actions">
                  <button type="submit" class="replace" :disabled="savingName">
                    {{ savingName ? 'Sparar…' : 'Spara namn' }}
                  </button>
                  <button
                    v-if="asset.customName"
                    type="button"
                    :disabled="savingName"
                    @click="saveDisplayName(null)"
                  >
                    Återställ originalnamn
                  </button>
                  <button type="button" :disabled="savingName" @click="cancelRename">
                    Avbryt
                  </button>
                </div>
                <div v-if="renameError" role="alert" class="notice">
                  {{ renameError }}
                </div>
              </form>
            </div>
            <small>{{ metadata(asset) }}</small>
            <small class="status-text">
              <span class="status status-sm shrink-0" :class="statusTone(asset)" aria-hidden="true" />
              <span>Registrerad {{ new Date(asset.createdAt).toLocaleDateString('sv-SE') }} · {{ verification[asset.verificationStatus] }}</span>
            </small>
            <strong v-if="asset.isProtected || !asset.ownershipConfirmed" class="status-text">
              <span class="status status-sm shrink-0" :class="statusTone(asset)" aria-hidden="true" />
              <span>{{ summary(asset) }}</span>
            </strong>
            <AdminArchiveReview
              v-if="asset.archiveSource"
              :key="asset.id"
              :item="asset"
              :unused="!!usage && usage.id === asset.id && !usage.needsReview && !usage.locations.length"
              @removed="changePage(items.length === 1 && page > 1 ? page - 1 : page)"
            />
            <div v-if="usageError" role="alert">
              Användningen kunde inte kontrolleras. {{ usageError }}
              <button type="button" @click="select(selected)">Försök igen</button>
            </div>
            <template v-else-if="usage">
              <h3 class="font-heading text-primary font-bold">Användning · {{ usage.counts.verifiedFields }} fält</h3>
              <div v-if="usage.needsReview" class="notice">
                Behöver kontrolleras.
                <span v-if="usage.counts.missing">Saknade kopplingar i registret: {{ usage.counts.missing }}.</span>
                <span v-if="usage.counts.stale">Inaktuella: {{ usage.counts.stale }}.</span>
                <span v-if="usage.counts.unverified">Okända: {{ usage.counts.unverified }}.</span>
              </div>
              <span v-else-if="!usage.locations.length">Ingen användning hittad i kontrollerat innehåll.</span>
              <ul>
                <li v-for="(loc, index) in usage.locations" :key="index">
                  <strong>{{ entities[loc.entityType] }}<template v-if="loc.label"> · {{ loc.label }}</template></strong>
                  <small v-if="loc.restricted">Begränsad information · {{ publication[loc.publicationStatus] }}</small>
                  <template v-else>
                    <small>{{ fields[loc.fieldName || ''] || 'Fil' }} {{ loc.locale?.toUpperCase() }} · {{ publication[loc.publicationStatus] }}</small>
                    <span v-if="loc.presentations?.length">
                      {{ loc.presentations.length }} {{ loc.presentations.length === 1 ? 'plats' : 'platser' }} · {{ loc.presentations.map(key => places[key]).join(' · ') }}
                    </span>
                    <small v-if="loc.requiresContextualHandling">Inbäddad i innehållet</small>
                  </template>
                </li>
              </ul>
              <small v-if="usage.separateBinaryDuplicateAssetIds.length">
                Andra filer med identiskt innehåll: {{ usage.separateBinaryDuplicateAssetIds.length }}. De hanteras separat.
              </small>
              <button
                v-if="asset.previewUrl && !usage.needsReview && usage.locations.length && !usage.locations.some(loc => loc.restricted)"
                type="button" class="replace" @click="replacing = true"
              >Byt bild →</button>
            </template>
            <span v-else>Kontrollerar användning…</span>
          </template>
        </aside>
      </div>
      <AdminMediaReplacement v-if="replacing && asset" :source="asset" @close="closeReplacement" />
    </div>
  </div>
</template>

<style scoped>
.library { font-size: .92rem; line-height: 1.5; overflow-wrap: anywhere; }
.library.enlarged { font-size: 1.12rem; }
.library h1, .library h2, .library h3 { line-height: 1.2; transform: none; margin: 0; }
.library h1 { font-size: clamp(1.55rem, 5vw, 2.2rem); }
.library h2 { font-size: 1.45em; overflow-wrap: anywhere; }
.tile strong { overflow-wrap: anywhere; }
.library h3 { color: color-mix(in srgb, var(--color-primary) 65%, var(--color-base-content)); font-size: 1.25em; margin-top: .5em; }
.library small { display: block; opacity: .85; font-size: .9em; }
.library :is(h1, button) { scroll-margin-top: 5rem; }
.library :is(button, input, select) {
  min-height: 44px; min-width: 0; max-width: 100%; padding: .55em .75em;
  border: 1px solid color-mix(in srgb, var(--color-primary) 35%, transparent);
  background: var(--color-base-200); color: var(--color-base-content); border-radius: .6rem;
}
.library :is(button, select):enabled { cursor: pointer; }
.library button:disabled { opacity: .55; }
.library button.replace { background: var(--color-primary); color: var(--color-primary-content); font-weight: bold; }
.library button:enabled:hover, .library button[aria-pressed=true] {
  border-color: var(--color-primary); box-shadow: 0 0 0 1px var(--color-primary);
}
.library :focus-visible { outline: 3px solid var(--color-primary); outline-offset: 3px; }
.layout { display: grid; grid-template-columns: minmax(0,1fr) minmax(280px,32%); gap: 1.4rem; align-items: start; }
.tools, .tiles { display: grid; gap: .85rem; grid-template-columns: repeat(3,minmax(0,1fr)); }
.tools { grid-template-columns: minmax(10em,1fr) auto; gap: .5rem; }
.tools input { font-size: max(1em,16px); }
.filter-bars { display: flex; flex-direction: column; gap: .45rem; margin-top: .65rem; }
.filter-group { display: flex; flex-wrap: wrap; align-items: center; gap: .35rem; }
.filter-label { font-size: .78em; font-family: ui-monospace, monospace; text-transform: uppercase; letter-spacing: .04em; color: var(--color-secondary); font-weight: 700; margin-right: .15rem; }
.library button.filter-chip {
  min-height: 44px; padding: .35em .75em; border-radius: 999px; font-size: .84em; font-weight: 600;
  display: inline-flex; align-items: center; gap: .35rem;
}
.library button.filter-chip[aria-pressed=true] {
  background: var(--color-primary); color: var(--color-primary-content); border-color: var(--color-primary); font-weight: 700;
}
.status-text { display: inline-flex; align-items: center; gap: .4rem; }
.tile-skeleton {
  border: 1px solid color-mix(in srgb, var(--color-primary) 24%, transparent);
  background: var(--color-base-200); border-radius: .6rem; overflow: hidden;
}
.tile-skeleton-thumb { aspect-ratio: 3 / 2; width: 100%; border-radius: 0; background-color: var(--color-base-300); }
.tile-skeleton-body { padding: .65rem .75rem .75rem; display: grid; gap: .4rem; }
.tile-skeleton-line { height: .75rem; border-radius: .35rem; background-color: var(--color-base-300); }
.tile-skeleton-line.wide { width: 78%; }
.tile-skeleton-line.narrow { width: 52%; height: .6rem; }
.pagination-wrap { display: flex; justify-content: center; }
.pagination-wrap .join { flex-wrap: wrap; justify-content: center; }
.pagination-wrap .page-indicator {
  display: inline-flex; align-items: center; min-height: 44px; padding: .55em .95em;
  background: var(--color-primary); color: var(--color-primary-content); font-weight: 700;
  border: 1px solid var(--color-primary);
}
.library .join .join-item { border-radius: 0; }
.library .join .join-item:first-child { border-top-left-radius: .6rem; border-bottom-left-radius: .6rem; }
.library .join .join-item:last-child { border-top-right-radius: .6rem; border-bottom-right-radius: .6rem; }
.library button.tile { padding: 0; overflow: hidden; align-self: stretch; text-align: left; display: flex; flex-direction: column; align-items: stretch; box-shadow: 0 3px 6px #12090019; }
.library button.tile[aria-pressed=true] { box-shadow: 0 0 0 2px var(--color-primary); }
.library .tile[aria-pressed=true] small { color: color-mix(in srgb, var(--color-primary) 70%, var(--color-base-content)); font-weight: bold; opacity: 1; }
aside {
  display: grid; gap: .65rem; min-width: 0; grid-template-columns: minmax(0,1fr);
  border: 1px solid color-mix(in srgb, var(--color-primary) 32%, transparent);
  background: var(--color-base-200); border-radius: .9rem; padding: 1rem;
  position: sticky; top: 5rem; max-height: calc(100dvh - 6rem); overflow: auto;
}
li { padding: .75rem 0; border-top: 1px solid color-mix(in srgb, var(--color-primary) 30%, transparent); }
.rename-box { display: grid; gap: .45rem; }
.rename-toggle { justify-self: start; font-size: .85em; }
.rename-form { display: grid; gap: .5rem; }
.rename-form input { width: 100%; font-size: max(1em, 16px); }
.rename-actions { display: flex; flex-wrap: wrap; gap: .4rem; }
.notice { padding: .75rem; background: var(--color-base-100); border-left: 3px solid var(--color-primary); }
.back { display: none; }
@media (max-width: 1080px) {
  .tiles, .tools { grid-template-columns: repeat(2,minmax(0,1fr)); }
  .tools input { grid-column: 1 / -1; }
}
@media (max-width: 767px) {
  .layout { display: block; }
  .tiles { gap: .65rem; }
  aside { position: static; max-height: none; overflow: visible; }
  .back { display: block; justify-self: start; }
  .inspecting .catalogue, .library:not(.inspecting) aside { display: none; }
}
@media (max-width: 430px) {
  .enlarged .tools { grid-template-columns: minmax(0,1fr); }
}
@media (max-width: 374px), (min-width: 768px) and (max-width: 820px) {
  .tools { grid-template-columns: minmax(0,1fr); }
}
</style>
