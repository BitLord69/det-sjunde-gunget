<script setup lang="ts">
import type { LibraryItem } from '~/composables/useMediaLibrary'

const props = defineProps<{ item: LibraryItem; unused: boolean }>()
const emit = defineEmits<{ removed: [] }>()
const endpoint = '/api/admin/media/archive'
const dialog = ref<HTMLDialogElement>()
const uploadedAt = ref('')
const error = ref('')
const busy = ref(false)
const confirmation = ref('')
const challenge = ref<{ token: string; expires: number }>()
let disposed = false
let detailsController: AbortController | undefined
onBeforeUnmount(() => {
  disposed = true
  detailsController?.abort()
})
onMounted(async () => {
  detailsController = new AbortController()
  try {
    const data = await $fetch<{ uploadedAt: string }>(endpoint, {
      method: 'POST', body: { action: 'details', id: props.item.id }, retry: 0, signal: detailsController.signal,
    })
    if (disposed) return
    uploadedAt.value = new Date(data.uploadedAt).toLocaleString('sv-SE')
  } catch {
    if (!disposed) error.value = 'Uppladdningsdatumet kunde inte hämtas. Öppna filen igen.'
  }
})

async function check() {
  if (!props.unused || busy.value) return
  busy.value = true
  error.value = ''
  confirmation.value = ''
  try {
    const data = await $fetch<{ token: string; expires: number }>(endpoint, {
      method: 'POST', body: { action: 'check', id: props.item.id }, retry: 0,
    })
    if (disposed || !props.unused) return
    challenge.value = { token: data.token, expires: data.expires }
    dialog.value?.showModal()
  } catch {
    error.value = 'Radering spärrad. Filen används, har ändrats eller kunde inte kontrolleras.'
  } finally { busy.value = false }
}

async function remove() {
  if (!props.unused || busy.value || !challenge.value || confirmation.value !== 'RADERA') return
  busy.value = true
  try {
    const result = await $fetch<{ removed: boolean }>(endpoint, {
      method: 'POST', retry: 0,
      body: { action: 'remove', id: props.item.id, confirmation: confirmation.value, ...challenge.value },
    })
    if (!result.removed) throw new Error()
    dialog.value?.close()
    emit('removed')
  } catch {
    dialog.value?.close()
    error.value = 'Raderingen kunde inte bekräftas. Läs in biblioteket och kontrollera filen innan du försöker igen.'
    uploadedAt.value = ''
  } finally {
    busy.value = false
    challenge.value = undefined
  }
}
</script>

<template>
  <div class="space-y-2">
    <small v-if="uploadedAt">Uppladdad {{ uploadedAt }}</small>
    <p v-if="error" role="alert">{{ error }}</p>
    <button
      v-if="uploadedAt && unused"
      type="button"
      class="btn btn-outline btn-error w-full"
      :disabled="busy"
      @click="check"
    >
      {{ busy ? 'Kontrollerar…' : 'Kontrollera inför radering' }}
    </button>
    <dialog
      ref="dialog"
      class="confirm bg-base-200 text-base-content"
      aria-labelledby="archive-title"
      @cancel="busy && $event.preventDefault()"
      @close="challenge = undefined"
    >
      <h3 id="archive-title" class="font-heading text-2xl">Radera permanent?</h3>
      <strong class="break-all">{{ item.name }}</strong>
      <p>Ingen användning hittades på webbplatsen. Externa länkar kan ändå sluta fungera.
        Filen tas bort från lagringen och mediebiblioteket. Det går inte att ångra.</p>
      <label class="block">Skriv RADERA för att bekräfta inom två minuter.
        <input v-model="confirmation" class="input w-full mt-2" autocomplete="off" :disabled="busy">
      </label>
      <div class="flex flex-wrap gap-2 justify-end">
        <button type="button" class="btn" autofocus :disabled="busy" @click="dialog?.close()">Avbryt</button>
        <button type="button" class="btn btn-error" :disabled="busy || confirmation !== 'RADERA'" @click="remove">
          {{ busy ? 'Kontrollerar och raderar…' : 'Radera permanent' }}
        </button>
      </div>
    </dialog>
  </div>
</template>

<style scoped>
.confirm { margin: auto; width: min(28rem, 94vw); max-height: 90dvh; padding: 1.4rem; border: 1px solid var(--color-primary); border-radius: .9rem; }
.confirm > * + * { margin-top: 1rem; }
.confirm::backdrop { background: #100a05cc; }
</style>
