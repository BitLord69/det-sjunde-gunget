<script setup lang="ts">
import type { previewReplacement } from '../../../server/utils/media/replacement'
import type { LibraryItem } from '~/composables/useMediaLibrary'

type Plan = Awaited<ReturnType<typeof previewReplacement>>
type Scope = 'here' | 'selected' | 'everywhere'
const props = defineProps<{ source: LibraryItem }>()
const emit = defineEmits<{ close: [refresh: boolean] }>()
const dialog = ref<HTMLDialogElement>()
const heading = ref<HTMLElement>()
const step = ref<'choose' | 'scope' | 'preview' | 'conflict' | 'uncertain' | 'done'>('choose')
const busy = ref(false)
const warning = ref('')
const plan = shallowRef<Plan>()
const mode = ref<Scope>('here')
const keys = ref<string[]>([])
const view = ref(0)
const compareMode = ref<'side-by-side' | 'diff'>('side-by-side')
const loaded = ref(0)
const broken = ref(false)
const stepIndex = computed(() => {
  if (step.value === 'choose') return 0
  if (step.value === 'scope') return 1
  if (step.value === 'preview') return 2
  return 3
})
const items = shallowRef<LibraryItem[]>([])
const page = ref(1)
const more = ref(false)
const search = ref('')
const scopes = [
  { id: 'here', label: 'Byt endast här' },
  { id: 'selected', label: 'Byt på valda platser' },
  { id: 'everywhere', label: 'Byt överallt' },
] as const
const names: Record<string, string> = {
  gallery: 'Galleri', band: 'Om bandet', epk: 'Presskit', media_url: 'Galleri',
  cover_image: 'Låtomslag', photo_url: 'Bandmedlem', poster_url: 'Gigaffisch',
  thumbnail_url: 'Videobild', cover_image_url: 'Nyhetsbild', body_sv: 'Nyhet · SV',
  body_en: 'Nyhet · EN', notes_sv: 'Giganteckningar · SV', notes_en: 'Giganteckningar · EN',
}
const states: Record<string, string> = { published: 'Publicerad', draft: 'Utkast', scheduled: 'Schemalagd', inactive: 'Inaktiv' }
const selected = computed(() => plan.value?.choices.filter(c => keys.value.includes(c.key)) || [])
const views = computed(() => selected.value.flatMap(choice => choice.views.map(place => ({ choice, place }))))
const active = computed(() => views.value[view.value])
const titles = {
  choose: 'Välj ersättningsbild', scope: 'Var ska bilden bytas?', preview: 'Före och efter',
  conflict: 'Underlaget har ändrats', uncertain: 'Kontrollera resultatet', done: 'Bildbytet är klart',
}

function close() {
  if (busy.value) return
  dialog.value?.close()
  emit('close', ['conflict', 'uncertain', 'done'].includes(step.value))
}
function move(next: typeof step.value) {
  step.value = next
  warning.value = ''
  nextTick(() => {
    heading.value?.focus({ preventScroll: true })
    dialog.value?.scrollTo(0, 0)
  })
}
function scope(next: Scope) {
  mode.value = next
  const all = plan.value?.choices.map(c => c.key) || []
  keys.value = next === 'everywhere' ? all : next === 'here' ? all.slice(0, 1) : []
}
function selectKey(key: string) {
  if (mode.value === 'here') keys.value = [key]
  else if (mode.value === 'selected') {
    keys.value = keys.value.includes(key) ? keys.value.filter(k => k !== key) : [...keys.value, key]
  }
}

async function list(n = 1) {
  if (busy.value) return
  busy.value = true
  warning.value = ''
  items.value = []
  more.value = false
  page.value = n
  try {
    const data = await $fetch<{ items: LibraryItem[]; hasMore: boolean }>('/api/admin/media/assets', {
      query: { q: search.value.trim(), type: 'image', status: 'selectable', page: n, limit: 12 },
      retry: 0, timeout: 20000,
    })
    items.value = data.items.filter(item => item.id !== props.source.id && item.previewUrl)
    more.value = data.hasMore
    dialog.value?.scrollTo(0, 0)
  } catch {
    warning.value = 'Kunde inte hämta bilder. Försök söka igen.'
  } finally { busy.value = false }
}

const base = '/api/admin/media/replacement/'
function selection() {
  return { sourceId: props.source.id, targetId: plan.value!.target.id, revision: plan.value!.revision,
    scope: mode.value, keys: [...keys.value] }
}
async function preview(targetId?: string) {
  if (busy.value) return
  busy.value = true
  warning.value = ''
  try {
    const result = await $fetch<Plan>(base + 'preview', {
      method: 'POST', retry: 0, timeout: 30000,
      body: targetId ? { sourceId: props.source.id, targetId } : selection(),
    })
    plan.value = result
    if (targetId) {
      scope('here')
      move('scope')
    } else {
      view.value = 0
      compareMode.value = 'side-by-side'
      loaded.value = 0
      broken.value = false
      move('preview')
    }
  } catch (err) {
    const status = (err as { statusCode?: number }).statusCode
    if (status === 409 || status === 404 || (!targetId && status === 422)) move('conflict')
    else warning.value = status === 422
      ? 'Bilden eller dess användning kan inte verifieras för byte. Välj en annan bild eller kontrollera registret.'
      : 'Kunde inte förhandsgranska. Kontrollera din inloggning och försök igen.'
  } finally { busy.value = false }
}
async function confirmChange() {
  if (busy.value || !plan.value?.token || broken.value || loaded.value < 2) return
  busy.value = true
  try {
    await $fetch(base + 'apply', {
      method: 'POST', body: { ...selection(), token: plan.value.token }, retry: 0, timeout: 45000,
    })
    move('done')
  } catch (err) {
    const status = (err as { statusCode?: number }).statusCode
    if (status === 409) move('conflict')
    else if ([400, 401, 403, 422].includes(status || 0)) warning.value = 'Bildbytet nekades. Stäng och kontrollera inloggningen och filerna.'
    else move('uncertain')
  } finally { busy.value = false }
}
onMounted(() => {
  dialog.value?.showModal()
  void list()
})
onBeforeRouteLeave(() => !busy.value)
</script>

<template>
  <dialog ref="dialog" aria-labelledby="replacement-title" @cancel.prevent="close">
    <div class="flex justify-between items-center gap-2">
      <h2 id="replacement-title" ref="heading" tabindex="-1" class="font-heading font-bold text-primary">{{ titles[step] }}</h2>
      <button v-if="!['done','uncertain','conflict'].includes(step)" type="button" :disabled="busy" @click="close">Avbryt</button>
    </div>
    <ul class="steps w-full my-3 text-xs" aria-label="Steg i bildbytet">
      <li class="step" :class="{ 'step-primary': stepIndex >= 0 }">Välj bild</li>
      <li class="step" :class="{ 'step-primary': stepIndex >= 1 }">Välj platser</li>
      <li class="step" :class="{ 'step-primary': stepIndex >= 2 }">Granska</li>
      <li
        class="step"
        :class="{
          'step-primary': step === 'done',
          'step-warning': step === 'uncertain',
          'step-error': step === 'conflict',
        }"
      >
        {{ step === 'conflict' ? 'Konflikt' : step === 'uncertain' ? 'Kontrollera' : 'Klart' }}
      </li>
    </ul>
    <div v-if="warning" role="alert" class="notice">{{ warning }}</div>
    <div v-if="busy" role="status">{{ step === 'preview' ? 'Sparar bildbytet…' : 'Hämtar uppgifter…' }}</div>
    <fieldset :disabled="busy" class="min-w-0">
      <template v-if="step === 'choose'">
        <p>Byter ut ”{{ source.name }}”. Välj en verifierad bild ur biblioteket.</p>
        <form class="join w-full my-3" @submit.prevent="list()">
          <input v-model="search" type="search" class="join-item grow" aria-label="Sök ersättningsbild" placeholder="Sök efter en bild…" maxlength="100">
          <button type="submit" class="join-item">Sök</button>
        </form>
        <div v-if="busy && !items.length" class="candidates" aria-hidden="true">
          <div v-for="n in 6" :key="n" class="candidate-skeleton">
            <div class="skeleton candidate-skeleton-thumb motion-reduce:animate-none" />
            <div class="p-2.5">
              <div class="skeleton h-3 w-3/4 bg-base-300 motion-reduce:animate-none" />
            </div>
          </div>
        </div>
        <div v-else class="candidates">
          <button v-for="item in items" :key="item.id" type="button" @click="preview(item.id)">
            <AdminLibraryPreview :item="item" />
            <strong>{{ item.name }}</strong>
          </button>
        </div>
        <p v-if="!busy && !items.length && !warning">Inga valbara bilder på den här sidan.</p>
        <div v-if="more || page > 1" class="flex justify-center my-4">
          <div class="join">
            <button type="button" class="join-item" :disabled="page === 1" @click="list(page - 1)">← Föregående</button>
            <span class="join-item page-pill" aria-current="page">Sida {{ page }}</span>
            <button type="button" class="join-item" :disabled="!more" @click="list(page + 1)">Nästa →</button>
          </div>
        </div>
      </template>
      <template v-else-if="step === 'scope' && plan">
        <p>{{ plan.source.name }} → {{ plan.target.name }}</p>
        <div class="row">
          <button
            v-for="s in scopes" :key="s.id" type="button" :aria-pressed="mode === s.id"
            :disabled="s.id === 'everywhere' && !!plan.blocked" @click="scope(s.id)"
          >{{ s.label }}</button>
        </div>
        <p v-if="plan.blocked" class="notice">{{ plan.blocked }} fält kan inte ändras säkert. Därför är ”Byt överallt” spärrat.</p>
        <label v-for="c in plan.choices" :key="c.key">
          <input
            :type="mode === 'here' ? 'radio' : 'checkbox'" name="replacement" :checked="keys.includes(c.key)"
            :disabled="mode === 'everywhere'" @change="selectKey(c.key)"
          >
          <span>
            <strong>{{ names[c.field] }} · {{ c.label }}</strong>
            <span v-if="c.total > 1"> · Förekomst {{ c.occurrence }} av {{ c.total }}</span>
            <small>{{ states[c.publication] }} · {{ c.views.map(v => names[v]).join(' · ') }}</small>
          </span>
        </label>
        <p v-if="selected.some(c => c.views.length > 1)" class="notice">
          Flera platser delar samma bildfält. De ändras tillsammans.
        </p>
        <div class="row">
          <button type="button" @click="move('choose')">← Tillbaka</button>
          <button type="button" class="primary" :disabled="!keys.length" @click="preview()">Förhandsgranska · {{ views.length }}</button>
        </div>
      </template>
      <template v-else-if="step === 'preview' && plan && active">
        <p>{{ keys.length }} val · {{ views.length }} {{ views.length === 1 ? 'visning' : 'visningar' }}</p>
        <div class="preview-toolbar">
          <div class="join flex-wrap" role="group" aria-label="Välj förhandsvisningsplats">
            <button v-for="(v, i) in views" :key="i" type="button" class="join-item" :aria-pressed="i === view" @click="view = i">
              {{ names[v.place] }} · {{ i + 1 }}
            </button>
          </div>
          <div class="join" role="group" aria-label="Jämförelseläge">
            <button type="button" class="join-item" :aria-pressed="compareMode === 'side-by-side'" @click="compareMode = 'side-by-side'">
              Sida vid sida
            </button>
            <button type="button" class="join-item" :aria-pressed="compareMode === 'diff'" @click="compareMode = 'diff'">
              Jämför med reglage
            </button>
          </div>
        </div>
        <p><strong>{{ active.choice.label }}</strong> · {{ states[active.choice.publication] }}
          <span v-if="active.choice.total > 1"> · Förekomst {{ active.choice.occurrence }} av {{ active.choice.total }}</span>
        </p>
        <div v-show="compareMode === 'side-by-side'" class="compare">
          <figure v-for="(image, i) in [plan.source, plan.target]" :key="image.id">
            <figcaption>{{ i ? 'Efter' : 'Före' }}</figcaption>
            <div class="scene" :class="active.place">
              <strong>{{ names[active.place] }}</strong>
              <img :src="image.previewUrl || undefined" :alt="image.name" referrerpolicy="no-referrer" @load="loaded++" @error="broken = true">
            </div>
            <small>{{ image.name }} <span v-if="image.width && image.height">· {{ image.width }} × {{ image.height }} px</span></small>
          </figure>
        </div>
        <div v-if="compareMode === 'diff'" class="diff-wrap">
          <span class="diff-label diff-label-left" aria-hidden="true">Före · {{ plan.source.name }}</span>
          <span class="diff-label diff-label-right" aria-hidden="true">Efter · {{ plan.target.name }}</span>
          <figure class="diff replacement-diff" tabindex="0" aria-label="Före och efter jämförelse med reglage">
            <div class="diff-item-1" role="img" :aria-label="'Före: ' + plan.source.name">
              <img :src="plan.source.previewUrl || undefined" :alt="plan.source.name" referrerpolicy="no-referrer" @error="broken = true">
            </div>
            <div class="diff-item-2" role="img" :aria-label="'Efter: ' + plan.target.name">
              <img :src="plan.target.previewUrl || undefined" :alt="plan.target.name" referrerpolicy="no-referrer" @error="broken = true">
            </div>
            <div class="diff-resizer" />
          </figure>
          <small class="mt-2">Dra reglaget i mitten för att jämföra. Byt till ”Sida vid sida” för att se beskärning i sidans ram.</small>
        </div>
        <p v-if="broken" role="alert">Bilden kan inte visas. Välj en annan bild.</p>
        <p v-if="selected.some(c => c.views.includes('epk'))" class="notice">
          Kontrollera pressbildens upplösning. Nuvarande märkning behålls.
          {{ selected.map(c => c.resolution).filter(Boolean).join(' · ') }}
        </p>
        <p>Förhandsvisningen är ungefärlig. Kontrollera beskärningen. Bildtexter och originalfiler behålls.</p>
        <div class="row">
          <button type="button" @click="move('scope')">← Tillbaka</button>
          <button type="button" class="primary" :disabled="broken || loaded < 2" @click="confirmChange">Bekräfta byte · {{ views.length }}</button>
        </div>
      </template>
      <template v-else>
        <p v-if="step === 'conflict'" role="alert">Inga ändringar sparades. Läs in aktuella uppgifter och granska platserna på nytt.</p>
        <p v-else-if="step === 'uncertain'" role="alert">Vi fick inget säkert svar. Bytet kan ha sparats. Läs in filerna och kontrollera användningen innan du försöker igen.</p>
        <p v-else role="status">{{ plan?.target.name }} är nu vald på angivna platser. Originalfilen finns kvar.</p>
        <button type="button" class="primary" @click="close">{{ step === 'done' ? 'Till biblioteket' : 'Hämta aktuella uppgifter' }}</button>
      </template>
    </fieldset>
  </dialog>
</template>

<style scoped>
dialog { margin: auto; padding: clamp(.85rem,3vw,1.6rem); background: var(--color-base-100); color: var(--color-base-content); width: min(94vw,850px); max-height: 90dvh; border: 1px solid var(--color-primary); border-radius: 1rem; overflow: auto; overflow-wrap: anywhere; }
dialog::backdrop { background: #100b08bb; }
h2 { font-size: 1.55em; }
p, .row, .notice { margin-block: .9rem; }
.row, label { display: flex; align-items: center; gap: .6rem; }
.row { flex-wrap: wrap; }
label { min-height: 48px; border-bottom: 1px solid color-mix(in srgb,var(--color-primary) 30%,transparent); padding-block: .65rem; }
button, input[type=search] { min-width: 0; min-height: 44px; max-width: 100%; padding: .6em .8em; background: var(--color-base-200); border: 1px solid color-mix(in srgb,var(--color-primary) 40%,transparent); border-radius: .6rem; }
button:enabled, label { cursor: pointer; }
button:disabled { opacity: .55; }
button[aria-pressed=true], button:enabled:hover { box-shadow: 0 0 0 2px var(--color-primary); }
dialog button.primary { background: var(--color-primary); color: var(--color-primary-content); font-weight: bold; }
input:not([type=search]) { flex: none; width: 20px; height: 20px; accent-color: var(--color-primary); }
.candidates, .compare { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: .8rem; }
.candidates button { overflow: hidden; text-align: left; padding: 0; }
.candidates strong { display: block; padding: .6rem; }
.candidate-skeleton { border: 1px solid color-mix(in srgb,var(--color-primary) 24%,transparent); background: var(--color-base-200); border-radius: .6rem; overflow: hidden; }
.candidate-skeleton-thumb { aspect-ratio: 3 / 2; width: 100%; border-radius: 0; background-color: var(--color-base-300); }
.page-pill { display: inline-flex; align-items: center; min-height: 44px; padding: .5em .85em; background: var(--color-primary); color: var(--color-primary-content); border: 1px solid var(--color-primary); font-weight: 700; }
.preview-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .6rem; margin-block: .9rem; }
dialog .join .join-item { border-radius: 0; }
dialog .join .join-item:first-child { border-top-left-radius: .6rem; border-bottom-left-radius: .6rem; }
dialog .join .join-item:last-child { border-top-right-radius: .6rem; border-bottom-right-radius: .6rem; }
dialog .join button[aria-pressed=true] { background: var(--color-primary); color: var(--color-primary-content); border-color: var(--color-primary); font-weight: 700; box-shadow: none; }
.diff-wrap { position: relative; margin-block: .5rem; }
.replacement-diff { aspect-ratio: 16 / 10; border-radius: .75rem; border: 2px solid color-mix(in srgb, var(--color-primary) 45%, transparent); background: var(--color-base-200); }
.diff-label { position: absolute; top: .55rem; z-index: 5; max-width: 44%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: .2rem .6rem; border-radius: 999px; font-size: .74rem; font-weight: 700; pointer-events: none; }
.diff-label-left { left: .55rem; background: #161311dd; color: #ebd29c; border: 1px solid color-mix(in srgb, var(--color-primary) 50%, transparent); }
.diff-label-right { right: .55rem; background: #15241bdd; color: #4ade80; border: 1px solid #4ade80; }
.compare { grid-template-columns: repeat(2,minmax(0,1fr)); }
.notice { padding: .75rem; background: var(--color-base-200); border-left: 3px solid var(--color-primary); }
small { display: block; font-size: .88em; }
.scene { padding: 5%; border-radius: .5rem; background: #231b15; color: #ebd29c; text-align: center; font-family: Georgia,serif; }
.scene img { width: 100%; aspect-ratio: 1.6; margin: .6rem auto; object-fit: cover; }
.gallery { background: #986639 url('/media/textures/cork-board.jpg'); color: #1e140d; }
.gallery img { width: 85%; border: .4rem solid #fff9eb; border-bottom-width: 1.25rem; transform: rotate(-2deg); }
.band img { aspect-ratio: 2.5; }
.epk { background: #f5ebd6; color: #332419; }
.epk img, .poster_url img { object-fit: contain; }
.poster_url img { aspect-ratio: .75; }
.cover_image img { aspect-ratio: 1; width: 65%; box-shadow: 1.3em 0 #090807; }
.photo_url img { aspect-ratio: 1; width: 70%; border-radius: 50%; }
.cover_image_url img { aspect-ratio: 2; }
@media (max-width: 640px) {
  .candidates { grid-template-columns: repeat(2,minmax(0,1fr)); }
  .compare { gap: .4rem; }
}
</style>
