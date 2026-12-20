<script setup lang="ts">
import type { BandMember } from '~/types'

definePageMeta({
  layout: 'admin',
  middleware: 'admin-auth',
})

useSeoMeta({
  title: 'Bandet & Medlemmar | Det 7:e Gunget Admin',
})

const { showToast } = useAdminToast()

const { data: bandMembers, refresh: refreshBand } = await useFetch<BandMember[]>('/api/band', {
  default: () => [],
  headers: { 'Cache-Control': 'no-cache' },
})

const { isUploading, uploadAdminFile } = useAdminUpload()
const showLibraryPicker = ref(false)

const onLibraryPhotoSelected = (image: { url: string; name: string }) => {
  memberForm.photoUrl = image.url
  showToast(`✓ Profilfoto valt från mediebiblioteket (${image.name}). Spara för att verkställa.`)
}
const { translateField, isFieldTranslating } = useTranslation()
const uploadFile = async (event: Event, targetCallback: (url: string) => void) => {
  const input = event.target as HTMLInputElement
  if (!input.files || input.files.length === 0) return
  const file = input.files[0]
  if (!file) return

  try {
    showToast(`⏳ Laddar upp ${file.name}...`)
    const url = await uploadAdminFile(file)
    targetCallback(url)
    showToast('✓ Bilden har laddats upp!')
  } catch (err: unknown) {
    if (isUploadCancelledError(err)) {
      showToast('Uppladdningen avbröts.')
    } else {
      showToast(`⚠️ Uppladdning misslyckades: ${getErrorMessage(err, 'Fel vid uppladdning')}`)
    }
  } finally {
    input.value = ''
  }
}

// ---------------- BAND MEMBER LORE ----------------
const editingMember = ref<string | null>(null)
const memberForm = reactive({
  id: '',
  name: '',
  role: '',
  roleEn: '',
  bioSv: '',
  bioEn: '',
  photoUrl: '',
  gearSv: '',
  gearEn: '',
  favoriteChord: '',
  favoriteChordEn: '',
  weaknessSv: '',
  weaknessEn: '',
  coffeeConsumption: '',
  coffeeConsumptionEn: '',
})

const { isDirty: isMemberDirty, markClean: markMemberClean } = useFormDirty(
  () => memberForm,
  computed(() => editingMember.value !== null),
)

const { version, conflict, pending, latest, handleConflict, capture, review, refreshConflict } = useMediaEditVersion<BandMember>(
  memberForm, '/api/band', 'photoUrl', item => openEditMember(item),
)

const openEditMember = (m: BandMember) => {
  if (isMemberDirty.value && editingMember.value !== m.id) {
    const ok = confirm('⚠️ Du har osparade ändringar i medlemsprofilen.\n\nVill du avbryta och redigera denna medlem istället?')
    if (!ok) return
  }
  memberForm.id = m.id
  memberForm.name = m.name
  memberForm.role = m.role
  memberForm.roleEn = m.roleEn || ''
  memberForm.bioSv = m.bioSv || ''
  memberForm.bioEn = m.bioEn || ''
  memberForm.photoUrl = m.photoUrl || ''
  memberForm.gearSv = m.gearSv || ''
  memberForm.gearEn = m.gearEn || ''
  memberForm.favoriteChord = m.favoriteChord || ''
  memberForm.favoriteChordEn = m.favoriteChordEn || ''
  memberForm.weaknessSv = m.weaknessSv || ''
  memberForm.weaknessEn = m.weaknessEn || ''
  memberForm.coffeeConsumption = m.coffeeConsumption || ''
  memberForm.coffeeConsumptionEn = m.coffeeConsumptionEn || ''
  markMemberClean()
  editingMember.value = m.id
  nextTick(() => {
    if (import.meta.client) {
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  })
  capture(m)
}

const translateAllMissing = async () => {
  const pairs: Array<{ source: string; target: () => string; set: (v: string) => void; key: string }> = [
    { source: memberForm.role, target: () => memberForm.roleEn, set: v => { memberForm.roleEn = v }, key: 'roleEn' },
    { source: memberForm.bioSv, target: () => memberForm.bioEn, set: v => { memberForm.bioEn = v }, key: 'bioEn' },
    { source: memberForm.gearSv, target: () => memberForm.gearEn, set: v => { memberForm.gearEn = v }, key: 'gearEn' },
    { source: memberForm.favoriteChord, target: () => memberForm.favoriteChordEn, set: v => { memberForm.favoriteChordEn = v }, key: 'favoriteChordEn' },
    { source: memberForm.weaknessSv, target: () => memberForm.weaknessEn, set: v => { memberForm.weaknessEn = v }, key: 'weaknessEn' },
    { source: memberForm.coffeeConsumption, target: () => memberForm.coffeeConsumptionEn, set: v => { memberForm.coffeeConsumptionEn = v }, key: 'coffeeConsumptionEn' },
  ]
  const missing = pairs.filter(p => p.source.trim() && !p.target().trim())
  if (!missing.length) {
    showToast('✓ Alla engelska fält är redan ifyllda!')
    return
  }
  for (const item of missing) {
    await translateField(item.source, item.set, item.key)
  }
}

const saveMember = async () => {
  if (conflict.value) return
  const expectedUpdatedAt = version.value
  try {
    await $fetch('/api/admin/band', {
      method: 'POST',
      body: { ...memberForm, expectedUpdatedAt },
    })
    if (bandMembers.value) {
      const idx = bandMembers.value.findIndex((m) => m.id === memberForm.id)
      if (idx !== -1 && bandMembers.value[idx]) {
        bandMembers.value[idx] = { ...bandMembers.value[idx], ...memberForm }
      }
    }
    editingMember.value = null
    await refreshBand()
    showToast('✓ Medlemsprofilen har uppdaterats!')
  } catch (err: unknown) {
    if (await handleConflict(err, expectedUpdatedAt)) return
    showToast(`⚠️ Kunde inte spara: ${getErrorMessage(err, 'Ett fel uppstod')}`)
  }
}
</script>

<template>
  <div class="mx-auto max-w-7xl px-3 sm:px-6 pt-3 pb-10 lg:px-10 space-y-6 font-sans">

    <!-- CMS Tab Navigation -->
    <AdminNavBar :dirty="isMemberDirty" @discard="editingMember = null" />

    <!-- BAND MEMBERS & BIOS -->
    <div class="space-y-6">
      <div>
        <h2 class="font-heading text-2xl text-primary font-bold">Bandmedlemmar & profiler</h2>
        <p class="text-xs text-base-content/70">Uppdatera presentationstext, musikinstrument, favoritackord och kaffestats.</p>
      </div>

      <!-- Edit Member Modal -->
      <div v-if="editingMember" class="stage-card p-4 sm:p-8 rounded-2xl border border-primary/40 space-y-5 shadow-2xl">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border-b border-primary/20 pb-3">
          <div class="flex flex-wrap items-center gap-2">
            <h3 class="font-heading text-lg sm:text-xl text-primary font-bold">
              Redigera profil för {{ memberForm.name }}
            </h3>
            <span v-if="isMemberDirty" class="badge badge-warning badge-xs sm:badge-sm font-bold animate-pulse whitespace-nowrap">
              ⚠️ Osparade ändringar
            </span>
          </div>
          <span v-if="memberForm.role" class="badge badge-primary font-mono text-[11px] sm:text-xs font-bold self-start sm:self-auto whitespace-nowrap">
            {{ memberForm.role }}
          </span>
        </div>

        <div class="grid sm:grid-cols-2 gap-4 text-sm">
          <!-- Profile Photo with Direct Uploader -->
          <div class="sm:col-span-2 flex flex-col sm:flex-row items-center gap-4 p-4 bg-base-200/60 rounded-xl border border-primary/20">
            <img
              :src="memberForm.photoUrl || '/media/brand/Logotyp_mini.webp'"
              :alt="memberForm.name"
              class="w-20 h-24 object-cover rounded-lg border border-primary/40 shadow-md shrink-0 bg-base-300"
              @error="(e: any) => (e.target.src = '/media/brand/Logotyp_mini.webp')"
            >
            <div class="grow space-y-2 w-full">
              <label class="block text-xs font-bold text-secondary">Profilfoto</label>
              <div class="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2">
                <input v-model="memberForm.photoUrl" type="text" placeholder="/media/band/namn.jpg" class="input input-bordered w-full grow bg-base-200 input-sm font-mono text-xs min-w-0" >
                <button
                  type="button"
                  class="btn btn-outline btn-primary btn-sm rounded-lg cursor-pointer whitespace-nowrap justify-center w-full sm:w-auto"
                  :disabled="isUploading"
                  @click="showLibraryPicker = true"
                >
                  🗂️ Välj från mediebiblioteket
                </button>
                <label class="btn btn-outline btn-primary btn-sm rounded-lg cursor-pointer whitespace-nowrap justify-center w-full sm:w-auto" :class="isUploading ? 'loading' : ''">
                  <span>📁 Ladda upp</span>
                  <input type="file" accept="image/*" class="hidden" @change="uploadFile($event, url => memberForm.photoUrl = url)" >
                </label>
              </div>
              <p class="text-[10px] text-base-content/60">Ladda upp från datorn eller ange sökväg.</p>
            </div>
          </div>

          <div class="sm:col-span-2 max-w-md">
            <label class="block text-xs font-bold text-secondary mb-1">Namn *</label>
            <input v-model="memberForm.name" type="text" class="input input-bordered w-full bg-base-200 input-sm" >
          </div>

          <!-- Column Headers: Svenska | English -->
          <div class="hidden sm:flex items-center justify-between pt-2 border-t border-primary/15">
            <span class="text-xs font-mono font-bold uppercase tracking-wider text-primary">🇸🇪 Svenska</span>
          </div>
          <div class="flex items-center justify-between pt-2 border-t border-primary/15">
            <span class="text-xs font-mono font-bold uppercase tracking-wider text-primary">🇬🇧 English</span>
            <button
              type="button"
              class="btn btn-outline btn-primary btn-xs rounded-full font-bold gap-1 cursor-pointer"
              @click="translateAllMissing"
            >
              <span>✨</span>
              <span>Översätt alla tomma</span>
            </button>
          </div>

          <div>
            <div class="h-7 flex items-center mb-1">
              <label class="block text-xs font-bold text-secondary">Roll / instrument *</label>
            </div>
            <input v-model="memberForm.role" type="text" class="input input-bordered w-full bg-base-200 input-sm" >
          </div>
          <div>
            <div class="h-7 flex items-center justify-between gap-2 mb-1">
              <label class="block text-xs font-bold text-secondary">Role / instrument</label>
              <button
                type="button"
                class="btn btn-ghost btn-xs text-primary hover:bg-primary/20 px-2 h-6 min-h-0 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                :disabled="isFieldTranslating('roleEn') || !memberForm.role"
                @click="translateField(memberForm.role, (res) => memberForm.roleEn = res, 'roleEn')"
              >
                <span v-if="isFieldTranslating('roleEn')" class="loading loading-spinner loading-xs" />
                <span v-else>✨</span>
                <span>Översätt</span>
              </button>
            </div>
            <input v-model="memberForm.roleEn" type="text" placeholder="E.g. Vocals & harmonica" class="input input-bordered w-full bg-base-200 input-sm" >
          </div>

          <!-- Bilingual Bios -->
          <div>
            <div class="h-7 flex items-center mb-1">
              <label class="block text-xs font-bold text-secondary">Biografi</label>
            </div>
            <textarea v-model="memberForm.bioSv" rows="3" class="textarea textarea-bordered w-full bg-base-200 text-sm" />
          </div>
          <div>
            <div class="h-7 flex items-center justify-between gap-2 mb-1">
              <label class="block text-xs font-bold text-secondary">Biography</label>
              <button
                type="button"
                class="btn btn-ghost btn-xs text-primary hover:bg-primary/20 px-2 h-6 min-h-0 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                :disabled="isFieldTranslating('bioEn') || !memberForm.bioSv"
                @click="translateField(memberForm.bioSv, (res) => memberForm.bioEn = res, 'bioEn')"
              >
                <span v-if="isFieldTranslating('bioEn')" class="loading loading-spinner loading-xs" />
                <span v-else>✨</span>
                <span>Översätt</span>
              </button>
            </div>
            <textarea v-model="memberForm.bioEn" rows="3" placeholder="English presentation..." class="textarea textarea-bordered w-full bg-base-200 text-sm" />
          </div>

          <!-- Bilingual Gear -->
          <div>
            <div class="h-7 flex items-center mb-1">
              <label class="block text-xs font-bold text-secondary">Vapen / utrustning</label>
            </div>
            <input v-model="memberForm.gearSv" type="text" placeholder="T.ex. Hohner Marine Band..." class="input input-bordered w-full bg-base-200 input-sm" >
          </div>
          <div>
            <div class="h-7 flex items-center justify-between gap-2 mb-1">
              <label class="block text-xs font-bold text-secondary">Gear / instruments</label>
              <button
                type="button"
                class="btn btn-ghost btn-xs text-primary hover:bg-primary/20 px-2 h-6 min-h-0 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                :disabled="isFieldTranslating('gearEn') || !memberForm.gearSv"
                @click="translateField(memberForm.gearSv, (res) => memberForm.gearEn = res, 'gearEn')"
              >
                <span v-if="isFieldTranslating('gearEn')" class="loading loading-spinner loading-xs" />
                <span v-else>✨</span>
                <span>Översätt</span>
              </button>
            </div>
            <input v-model="memberForm.gearEn" type="text" placeholder="E.g. Fender Stratocaster 1968..." class="input input-bordered w-full bg-base-200 input-sm" >
          </div>

          <!-- Fun Band Lore -->
          <div>
            <div class="h-7 flex items-center mb-1">
              <label class="block text-xs font-bold text-secondary">Favoritackord</label>
            </div>
            <input v-model="memberForm.favoriteChord" type="text" placeholder="T.ex. E7#9 (Hendrix-ackordet)" class="input input-bordered w-full bg-base-200 input-sm font-mono text-xs" >
          </div>
          <div>
            <div class="h-7 flex items-center justify-between gap-2 mb-1">
              <label class="block text-xs font-bold text-secondary">Favorite chord</label>
              <button
                type="button"
                class="btn btn-ghost btn-xs text-primary hover:bg-primary/20 px-2 h-6 min-h-0 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                :disabled="isFieldTranslating('favoriteChordEn') || !memberForm.favoriteChord"
                @click="translateField(memberForm.favoriteChord, (res) => memberForm.favoriteChordEn = res, 'favoriteChordEn')"
              >
                <span v-if="isFieldTranslating('favoriteChordEn')" class="loading loading-spinner loading-xs" />
                <span v-else>✨</span>
                <span>Översätt</span>
              </button>
            </div>
            <input v-model="memberForm.favoriteChordEn" type="text" placeholder="E.g. Not fussy, as long as it sounds good :)" class="input input-bordered w-full bg-base-200 input-sm font-mono text-xs" >
          </div>
          <div>
            <div class="h-7 flex items-center mb-1">
              <label class="block text-xs font-bold text-secondary">Svaghet</label>
            </div>
            <input v-model="memberForm.weaknessSv" type="text" placeholder="T.ex. Skånska kanelbullar..." class="input input-bordered w-full bg-base-200 input-sm" >
          </div>
          <div>
            <div class="h-7 flex items-center justify-between gap-2 mb-1">
              <label class="block text-xs font-bold text-secondary">Weakness</label>
              <button
                type="button"
                class="btn btn-ghost btn-xs text-primary hover:bg-primary/20 px-2 h-6 min-h-0 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                :disabled="isFieldTranslating('weaknessEn') || !memberForm.weaknessSv"
                @click="translateField(memberForm.weaknessSv, (res) => memberForm.weaknessEn = res, 'weaknessEn')"
              >
                <span v-if="isFieldTranslating('weaknessEn')" class="loading loading-spinner loading-xs" />
                <span v-else>✨</span>
                <span>Översätt</span>
              </button>
            </div>
            <input v-model="memberForm.weaknessEn" type="text" placeholder="E.g. Always drops a stick during fast shuffles..." class="input input-bordered w-full bg-base-200 input-sm" >
          </div>
          <div>
            <div class="h-7 flex items-center mb-1">
              <label class="block text-xs font-bold text-secondary">Kaffekonsumtion per rep</label>
            </div>
            <input v-model="memberForm.coffeeConsumption" type="text" placeholder="T.ex. 6 koppar bryggkaffe" class="input input-bordered w-full bg-base-200 input-sm" >
          </div>
          <div>
            <div class="h-7 flex items-center justify-between gap-2 mb-1">
              <label class="block text-xs font-bold text-secondary">Coffee consumption</label>
              <button
                type="button"
                class="btn btn-ghost btn-xs text-primary hover:bg-primary/20 px-2 h-6 min-h-0 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                :disabled="isFieldTranslating('coffeeConsumptionEn') || !memberForm.coffeeConsumption"
                @click="translateField(memberForm.coffeeConsumption, (res) => memberForm.coffeeConsumptionEn = res, 'coffeeConsumptionEn')"
              >
                <span v-if="isFieldTranslating('coffeeConsumptionEn')" class="loading loading-spinner loading-xs" />
                <span v-else>✨</span>
                <span>Översätt</span>
              </button>
            </div>
            <input v-model="memberForm.coffeeConsumptionEn" type="text" placeholder="E.g. A whole pot during soundcheck" class="input input-bordered w-full bg-base-200 input-sm" >
          </div>
        </div>

        <AdminMediaEditConflict
          v-if="conflict" :image="latest?.photoUrl" :ready="!!latest" :pending="pending"
          @refresh="refreshConflict" @review="review"
        />
        <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 sm:gap-3 pt-3">
          <button type="button" class="btn btn-primary btn-sm rounded-full font-bold px-6 cursor-pointer w-full sm:w-auto" :disabled="conflict" @click="saveMember">
            Spara ändringar
          </button>
          <button type="button" class="btn btn-ghost btn-sm rounded-full cursor-pointer w-full sm:w-auto" @click="editingMember = null">
            Avbryt
          </button>
        </div>
      </div>

      <!-- Members Grid Display -->
      <div class="grid sm:grid-cols-2 lg:grid-cols-4 gap-6">
        <div
          v-for="m in bandMembers || []"
          :key="m.id"
          class="stage-card p-6 rounded-2xl border border-primary/20 space-y-4 flex flex-col justify-between"
        >
          <div class="space-y-3">
            <div class="aspect-square bg-base-300 rounded-xl overflow-hidden border border-primary/30 shadow-inner">
              <NuxtImg
                :src="m.photoUrl || '/media/brand/Logotyp_mini.webp'"
                :provider="resolveNuxtImgProvider(m.photoUrl)"
                :alt="m.name"
                class="w-full h-full object-cover"
              />
            </div>
            <div>
              <h3 class="font-heading text-lg text-primary font-bold">{{ m.name }}</h3>
              <p class="text-xs text-secondary font-mono">{{ m.role }}</p>
            </div>
            <p class="text-xs text-base-content/80 line-clamp-3 leading-relaxed">
              {{ m.bioSv }}
            </p>
          </div>

          <div class="pt-2 border-t border-primary/10">
            <button
              type="button"
              class="btn btn-sm btn-outline btn-primary w-full rounded-xl font-bold cursor-pointer"
              @click="openEditMember(m)"
            >
              Redigera profil
            </button>
          </div>
        </div>
      </div>
    </div>

    <AdminMediaLibraryPickerModal
      v-model="showLibraryPicker"
      :current-url="memberForm.photoUrl"
      @select="onLibraryPhotoSelected"
    />
  </div>
</template>
