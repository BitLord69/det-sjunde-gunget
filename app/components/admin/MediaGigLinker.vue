<script setup lang="ts">
import type { Gig, LinkedGigSummary } from '~/types'

const props = defineProps<{
  entityType: 'gallery' | 'video'
  entityId: string
  entityUpdatedAt?: string | number | Date | null
  initialLinkedGigs?: LinkedGigSummary[]
  allGigs: Gig[]
}>()

const emit = defineEmits<{
  updated: [payload: {
    entityId: string
    gigIds: string[]
    previousUpdatedAt: string | null
    updatedAt: string
  }]
}>()

const { showToast } = useAdminToast()

const selectedGigIds = ref<string[]>([])
const searchQuery = ref('')
const isSaving = ref(false)
const conflictMessage = ref<string | null>(null)
const localUpdatedAt = ref<string | null>(null)

const syncFromProps = () => {
  selectedGigIds.value = (props.initialLinkedGigs || []).map((g) => g.id)
  localUpdatedAt.value = props.entityUpdatedAt ? new Date(props.entityUpdatedAt).toISOString() : null
  conflictMessage.value = null
}

watch(
  () => [props.entityId, props.initialLinkedGigs, props.entityUpdatedAt],
  syncFromProps,
  { immediate: true },
)

const initialSet = computed(() => new Set((props.initialLinkedGigs || []).map((g) => g.id)))
const isDirty = computed(() => {
  if (selectedGigIds.value.length !== initialSet.value.size) return true
  return selectedGigIds.value.some((id) => !initialSet.value.has(id))
})

const sortedGigs = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  return [...props.allGigs]
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
    .filter((g) => {
      if (!q) return true
      const dateStr = formatCalendarIsoDate(g.date)
      return `${g.venue} ${g.city} ${dateStr}`.toLowerCase().includes(q)
    })
})

const toggleGig = (gigId: string) => {
  if (isSaving.value) return
  if (selectedGigIds.value.includes(gigId)) {
    selectedGigIds.value = selectedGigIds.value.filter((id) => id !== gigId)
  } else {
    selectedGigIds.value = [...selectedGigIds.value, gigId]
  }
}

const saveLinks = async () => {
  if (isSaving.value) return
  const targetEntityId = props.entityId
  const submittedUpdatedAt = localUpdatedAt.value
  isSaving.value = true
  conflictMessage.value = null
  const endpoint = props.entityType === 'gallery'
    ? `/api/admin/gallery/${encodeURIComponent(targetEntityId)}/gigs`
    : `/api/admin/videos/${encodeURIComponent(targetEntityId)}/gigs`
  try {
    const res = await $fetch<{ success: boolean; gigIds: string[]; updatedAt: string }>(endpoint, {
      method: 'PUT',
      body: {
        gigIds: selectedGigIds.value,
        expectedUpdatedAt: submittedUpdatedAt,
      },
    })
    if (props.entityId === targetEntityId) {
      localUpdatedAt.value = res.updatedAt
    }
    emit('updated', {
      entityId: targetEntityId,
      gigIds: res.gigIds,
      previousUpdatedAt: submittedUpdatedAt,
      updatedAt: res.updatedAt,
    })
    showToast(`✓ Kopplingar sparade (${res.gigIds.length} spelningar).`)
  } catch (err: unknown) {
    if (props.entityId !== targetEntityId) return
    const status = (err as { statusCode?: number; status?: number })?.statusCode ?? (err as { status?: number })?.status
    if (status === 409) {
      conflictMessage.value = 'Posten har ändrats av en annan administratör. Stäng och öppna igen för att ladda om.'
      return
    }
    showToast(`⚠️ Kunde inte spara spelningskopplingar: ${getErrorMessage(err, 'Fel')}`)
  } finally {
    isSaving.value = false
  }
}
</script>

<template>
  <div class="p-3.5 rounded-xl bg-base-200/80 border border-primary/25 space-y-2.5" data-testid="admin-media-gig-linker">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <div class="text-xs font-bold text-primary flex items-center gap-1.5">
          <span>🎸</span>
          <span>Kopplade spelningar</span>
          <span class="badge badge-xs badge-primary font-mono">{{ selectedGigIds.length }}</span>
        </div>
        <p class="text-[11px] text-base-content/65">
          Att lägga till eller ta bort spelningskopplingar påverkar aldrig originalfilen.
        </p>
      </div>
      <button
        type="button"
        class="btn btn-xs btn-primary rounded-full font-bold cursor-pointer"
        :disabled="isSaving || !isDirty"
        @click="saveLinks"
      >
        <span v-if="isSaving" class="loading loading-spinner loading-xs" />
        <span>{{ isSaving ? 'Sparar...' : 'Spara kopplingar' }}</span>
      </button>
    </div>

    <div v-if="conflictMessage" class="alert alert-warning text-xs py-2">
      <span>⚠️ {{ conflictMessage }}</span>
    </div>

    <input
      v-model="searchQuery"
      type="search"
      placeholder="Filtrera spelning (ställe, stad, datum)..."
      class="input input-bordered input-xs w-full bg-base-100"
    >

    <div v-if="sortedGigs.length === 0" class="text-xs text-base-content/55 italic">
      Inga spelningar matchar sökningen.
    </div>
    <div v-else class="max-h-40 overflow-y-auto space-y-1 pr-1">
      <label
        v-for="gig in sortedGigs"
        :key="gig.id"
        class="flex items-center gap-2 p-1.5 rounded-lg border cursor-pointer text-xs transition-colors"
        :class="selectedGigIds.includes(gig.id) ? 'border-primary bg-primary/10' : 'border-base-300 bg-base-100/70 hover:border-primary/40'"
      >
        <input
          type="checkbox"
          class="checkbox checkbox-xs checkbox-primary"
          :disabled="isSaving"
          :checked="selectedGigIds.includes(gig.id)"
          @change="toggleGig(gig.id)"
        >
        <span class="font-mono text-[11px] text-secondary shrink-0">{{ formatCalendarIsoDate(gig.date) }}</span>
        <span class="font-semibold truncate">{{ gig.venue }}</span>
        <span class="text-base-content/60 truncate">({{ gig.city }})</span>
      </label>
    </div>
  </div>
</template>
