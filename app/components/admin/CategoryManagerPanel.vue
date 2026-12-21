<script setup lang="ts">
export interface AdminCategoryItem {
  id: string
  slug: string
  nameSv: string
  nameEn: string
  sortOrder: number
  itemCount?: number
  updatedAt: string | Date
}

export interface SuggestedCategoryPreset {
  slug: string
  nameSv: string
  nameEn: string
}

const props = defineProps<{
  title: string
  description: string
  apiBase: string
  itemNounPlural: string
  categories: AdminCategoryItem[]
  suggestedPresets: readonly SuggestedCategoryPreset[]
}>()

const emit = defineEmits<{
  (e: 'changed'): void
}>()

const { showToast } = useAdminToast()
const { translateField, isFieldTranslating } = useTranslation()

const isOpen = ref(false)
const isBusy = ref(false)

const newNameSv = ref('')
const newNameEn = ref('')

const editingId = ref<string | null>(null)
const editingExpectedUpdatedAt = ref<string | null>(null)
const editNameSv = ref('')
const editNameEn = ref('')

const missingPresets = computed(() => {
  const existingSlugs = new Set(props.categories.map((c) => c.slug.toLowerCase()))
  const existingSv = new Set(props.categories.map((c) => c.nameSv.trim().toLowerCase()))
  return props.suggestedPresets.filter(
    (p) => !existingSlugs.has(p.slug.toLowerCase()) && !existingSv.has(p.nameSv.toLowerCase()),
  )
})

const createCategory = async () => {
  if (isBusy.value) return
  const nameSv = newNameSv.value.trim()
  const nameEn = newNameEn.value.trim()
  if (!nameSv || !nameEn) {
    showToast('⚠️ Fyll i både svenskt och engelskt kategorinamn.')
    return
  }

  isBusy.value = true
  try {
    await $fetch(props.apiBase, {
      method: 'POST',
      body: { nameSv, nameEn },
    })
    newNameSv.value = ''
    newNameEn.value = ''
    emit('changed')
    showToast(`✓ Kategorin "${nameSv}" skapades!`)
  } catch (err: unknown) {
    showToast(`⚠️ ${getErrorMessage(err, 'Kunde inte skapa kategorin.')}`)
  } finally {
    isBusy.value = false
  }
}

const seedSuggestedPresets = async () => {
  if (isBusy.value || missingPresets.value.length === 0) return
  isBusy.value = true
  let createdCount = 0
  try {
    for (const preset of missingPresets.value) {
      await $fetch(props.apiBase, {
        method: 'POST',
        body: {
          slug: preset.slug,
          nameSv: preset.nameSv,
          nameEn: preset.nameEn,
        },
      })
      createdCount += 1
    }
    emit('changed')
    showToast(`✓ Lade till ${createdCount} förslagskategorier!`)
  } catch (err: unknown) {
    emit('changed')
    showToast(`⚠️ ${getErrorMessage(err, 'Kunde inte lägga till alla förslagskategorier.')}`)
  } finally {
    isBusy.value = false
  }
}

const startEdit = (cat: AdminCategoryItem) => {
  editingId.value = cat.id
  editingExpectedUpdatedAt.value = cat.updatedAt ? new Date(cat.updatedAt).toISOString() : null
  editNameSv.value = cat.nameSv
  editNameEn.value = cat.nameEn
}

const cancelEdit = () => {
  editingId.value = null
  editingExpectedUpdatedAt.value = null
  editNameSv.value = ''
  editNameEn.value = ''
}

const saveEdit = async (cat: AdminCategoryItem) => {
  if (isBusy.value) return
  const nameSv = editNameSv.value.trim()
  const nameEn = editNameEn.value.trim()
  if (!nameSv || !nameEn) {
    showToast('⚠️ Både svenskt och engelskt namn krävs.')
    return
  }

  isBusy.value = true
  try {
    await $fetch(props.apiBase, {
      method: 'POST',
      body: {
        id: cat.id,
        nameSv,
        nameEn,
        expectedUpdatedAt: editingExpectedUpdatedAt.value,
      },
    })
    cancelEdit()
    emit('changed')
    showToast(`✓ Kategorin uppdaterades till "${nameSv}".`)
  } catch (err: unknown) {
    if ((err as { statusCode?: number })?.statusCode === 409) {
      cancelEdit()
      emit('changed')
    }
    showToast(`⚠️ ${getErrorMessage(err, 'Kunde inte uppdatera kategorin.')}`)
  } finally {
    isBusy.value = false
  }
}

const moveCategory = async (index: number, delta: -1 | 1) => {
  if (isBusy.value) return
  const targetIndex = index + delta
  if (targetIndex < 0 || targetIndex >= props.categories.length) return

  const expectedVersions: Record<string, string> = {}
  for (const c of props.categories) {
    if (c.updatedAt) {
      expectedVersions[c.id] = new Date(c.updatedAt).toISOString()
    }
  }

  const reordered = [...props.categories]
  const [moved] = reordered.splice(index, 1)
  if (!moved) return
  reordered.splice(targetIndex, 0, moved)

  isBusy.value = true
  try {
    await $fetch(`${props.apiBase}/reorder`, {
      method: 'POST',
      body: {
        orderedIds: reordered.map((c) => c.id),
        expectedVersions: Object.keys(expectedVersions).length === props.categories.length ? expectedVersions : undefined,
      },
    })
    emit('changed')
    showToast('✓ Kategoriordningen uppdaterades.')
  } catch (err: unknown) {
    emit('changed')
    showToast(`⚠️ ${getErrorMessage(err, 'Kunde inte ändra ordning.')}`)
  } finally {
    isBusy.value = false
  }
}

const deleteCategory = async (cat: AdminCategoryItem) => {
  if (isBusy.value) return
  const expectedUpdatedAt = cat.updatedAt ? new Date(cat.updatedAt).toISOString() : undefined
  const count = cat.itemCount ?? 0
  const message =
    count > 0
      ? `Vill du ta bort kategorin "${cat.nameSv}"?\n\n${count} ${props.itemNounPlural} använder denna kategori. Inga ${props.itemNounPlural} raderas — de blir bara okategoriserade.`
      : `Vill du ta bort kategorin "${cat.nameSv}"?`

  if (!confirm(message)) return

  isBusy.value = true
  try {
    await $fetch(props.apiBase, {
      method: 'DELETE',
      body: { id: cat.id, expectedUpdatedAt },
    })
    if (editingId.value === cat.id) cancelEdit()
    emit('changed')
    showToast(`✓ Kategorin "${cat.nameSv}" togs bort. Inga ${props.itemNounPlural} raderades.`)
  } catch (err: unknown) {
    if ((err as { statusCode?: number })?.statusCode === 409) {
      emit('changed')
    }
    showToast(`⚠️ ${getErrorMessage(err, 'Kunde inte ta bort kategorin.')}`)
  } finally {
    isBusy.value = false
  }
}
</script>

<template>
  <div class="rounded-2xl bg-base-200/70 border border-primary/20 overflow-hidden">
    <button
      type="button"
      class="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-base-200/90 transition-colors cursor-pointer"
      :aria-expanded="isOpen"
      @click="isOpen = !isOpen"
    >
      <div class="min-w-0">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="font-heading text-sm sm:text-base font-bold text-primary">🏷️ {{ title }}</span>
          <span class="badge badge-primary badge-xs font-mono font-bold">{{ categories.length }} st</span>
        </div>
        <p class="text-[11px] text-base-content/65 mt-0.5">{{ description }}</p>
      </div>
      <span class="text-xs font-mono text-primary shrink-0">
        {{ isOpen ? '▲ Dölj' : '▼ Hantera' }}
      </span>
    </button>

    <div v-if="isOpen" class="px-4 pb-4 pt-2 border-t border-primary/15 space-y-4">
      <!-- Create new category form -->
      <div class="grid sm:grid-cols-[1fr_1fr_auto] gap-2.5 items-end">
        <div>
          <label class="block text-[11px] font-bold text-secondary mb-1">Svenskt namn *</label>
          <input
            v-model="newNameSv"
            type="text"
            maxlength="60"
            placeholder="T.ex. Live"
            class="input input-bordered input-sm w-full bg-base-100 text-xs"
            @keydown.enter.prevent="createCategory"
          >
        </div>
        <div>
          <div class="flex items-center justify-between mb-1">
            <label class="block text-[11px] font-bold text-secondary">Engelskt namn *</label>
            <button
              type="button"
              class="btn btn-ghost btn-xs p-0.5 h-auto text-[10px] text-primary font-bold cursor-pointer"
              :disabled="isFieldTranslating('newCatEn') || !newNameSv.trim()"
              @click="translateField(newNameSv, (res) => (newNameEn = res), 'newCatEn')"
            >
              <span v-if="isFieldTranslating('newCatEn')" class="loading loading-spinner loading-xs" />
              <span v-else>✨ Översätt</span>
            </button>
          </div>
          <input
            v-model="newNameEn"
            type="text"
            maxlength="60"
            placeholder="E.g. Live"
            class="input input-bordered input-sm w-full bg-base-100 text-xs"
            @keydown.enter.prevent="createCategory"
          >
        </div>
        <button
          type="button"
          class="btn btn-primary btn-sm rounded-lg font-bold cursor-pointer"
          :disabled="isBusy || !newNameSv.trim() || !newNameEn.trim()"
          @click="createCategory"
        >
          + Lägg till
        </button>
      </div>

      <!-- Optional one-click starter presets -->
      <div v-if="missingPresets.length > 0" class="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-base-100/70 border border-primary/15 text-xs">
        <span class="text-base-content/75">
          Förslag: {{ missingPresets.map((p) => p.nameSv).join(', ') }}
        </span>
        <button
          type="button"
          class="btn btn-outline btn-secondary btn-xs rounded-full font-bold cursor-pointer"
          :disabled="isBusy"
          @click="seedSuggestedPresets"
        >
          ✨ Lägg till förslagskategorier ({{ missingPresets.length }})
        </button>
      </div>

      <!-- Existing categories list -->
      <div v-if="categories.length > 0" class="space-y-2">
        <div
          v-for="(cat, idx) in categories"
          :key="cat.id"
          class="p-2.5 rounded-xl bg-base-100/90 border border-primary/15 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
        >
          <template v-if="editingId === cat.id">
            <div class="grid sm:grid-cols-2 gap-2 grow">
              <input
                v-model="editNameSv"
                type="text"
                maxlength="60"
                aria-label="Svenskt kategorinamn"
                class="input input-bordered input-xs bg-base-200"
                @keydown.enter.prevent="saveEdit(cat)"
              >
              <input
                v-model="editNameEn"
                type="text"
                maxlength="60"
                aria-label="Engelskt kategorinamn"
                class="input input-bordered input-xs bg-base-200"
                @keydown.enter.prevent="saveEdit(cat)"
              >
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                class="btn btn-primary btn-xs rounded-lg font-bold cursor-pointer"
                :disabled="isBusy"
                @click="saveEdit(cat)"
              >
                ✓ Spara
              </button>
              <button
                type="button"
                class="btn btn-ghost btn-xs rounded-lg cursor-pointer"
                :disabled="isBusy"
                @click="cancelEdit"
              >
                Avbryt
              </button>
            </div>
          </template>

          <template v-else>
            <div class="flex items-center gap-2.5 min-w-0 flex-wrap">
              <span class="font-bold text-xs text-primary">{{ cat.nameSv }}</span>
              <span class="text-[11px] text-base-content/60 font-mono">/ {{ cat.nameEn }}</span>
              <span class="badge badge-ghost badge-xs font-mono">
                {{ cat.itemCount ?? 0 }} {{ itemNounPlural }}
              </span>
            </div>

            <div class="flex items-center gap-1 shrink-0">
              <button
                type="button"
                class="btn btn-ghost btn-xs font-mono cursor-pointer"
                :disabled="isBusy || idx === 0"
                title="Flytta upp"
                aria-label="Flytta upp kategori"
                @click="moveCategory(idx, -1)"
              >
                ↑
              </button>
              <button
                type="button"
                class="btn btn-ghost btn-xs font-mono cursor-pointer"
                :disabled="isBusy || idx === categories.length - 1"
                title="Flytta ner"
                aria-label="Flytta ner kategori"
                @click="moveCategory(idx, 1)"
              >
                ↓
              </button>
              <button
                type="button"
                class="btn btn-ghost btn-xs text-primary cursor-pointer"
                :disabled="isBusy"
                @click="startEdit(cat)"
              >
                ✏️ Ändra
              </button>
              <button
                type="button"
                class="btn btn-ghost btn-xs text-error hover:bg-error/10 cursor-pointer"
                :disabled="isBusy"
                title="Ta bort kategori (raderar inga filer)"
                @click="deleteCategory(cat)"
              >
                🗑️
              </button>
            </div>
          </template>
        </div>
      </div>

      <p v-else class="text-xs text-base-content/60 italic">
        Inga kategorier skapade ännu. Lägg till egna ovan eller använd förslagskategorierna.
      </p>
    </div>
  </div>
</template>
