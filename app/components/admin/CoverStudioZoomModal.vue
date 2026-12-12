<script setup lang="ts">
const props = defineProps<{
  open: boolean
  songTitle?: string | null
  coverUrl?: string | null
  styleName?: string | null
  layoutName?: string | null
  catalogNumber?: string | null
}>()

const emit = defineEmits<{
  close: []
  apply: []
}>()

const dialogRef = ref<HTMLElement | null>(null)
const closeButtonRef = ref<HTMLButtonElement | null>(null)
const isZoomOpen = computed(() => Boolean(props.open && props.coverUrl))

useModalFocusTrap(isZoomOpen, dialogRef, {
  onClose: () => emit('close'),
  initialFocusRef: closeButtonRef,
})
</script>

<template>
  <div
    v-if="open && coverUrl"
    ref="dialogRef"
    role="dialog"
    aria-modal="true"
    :aria-label="`Högupplöst granskning: ${songTitle || 'Skivomslag'}`"
    tabindex="-1"
    class="fixed inset-0 z-[70] bg-black/90 backdrop-blur-md flex items-center justify-center p-3 sm:p-5"
    @click="emit('close')"
  >
    <div
      class="stage-card max-w-2xl w-full p-4 sm:p-6 rounded-3xl border-2 border-primary/50 shadow-2xl space-y-3.5 bg-base-100 flex flex-col items-center max-h-[96vh] overflow-y-auto"
      @click.stop
    >
      <div class="flex items-center justify-between w-full border-b border-primary/20 pb-2.5">
        <div class="truncate mr-2">
          <span class="text-[10px] uppercase font-bold text-secondary font-mono block">Högupplöst Granskning</span>
          <h3 class="font-heading text-base sm:text-lg text-primary font-black truncate">
            {{ songTitle || 'Det 7:e Gunget' }} • 7"-singelomslag
          </h3>
        </div>
        <button
          ref="closeButtonRef"
          type="button"
          class="btn btn-sm btn-circle btn-ghost text-lg cursor-pointer"
          title="Stäng förstoringsvy"
          aria-label="Stäng förstoringsvy"
          @click="emit('close')"
        >
          ✕
        </button>
      </div>

      <div class="relative w-full max-w-[500px] aspect-square rounded-2xl overflow-hidden shadow-2xl border-2 border-amber-900/70 bg-[#140e0a]">
        <img
          :src="coverUrl"
          alt="Skivomslag i full storlek"
          class="w-full h-full object-cover"
        >
      </div>

      <div class="flex items-center justify-between w-full text-xs font-mono text-base-content/70 px-1 pt-1">
        <div>
          <span class="text-primary font-bold">{{ styleName }}</span>
          <span class="mx-1">•</span>
          <span>{{ layoutName }}</span>
          <span v-if="catalogNumber" class="mx-1">•</span>
          <span v-if="catalogNumber" class="text-secondary font-bold">{{ catalogNumber }}</span>
        </div>
        <span class="badge badge-sm badge-outline border-secondary text-secondary font-mono">
          45 R.P.M.
        </span>
      </div>

      <div class="flex items-center justify-end gap-2 w-full pt-2 border-t border-primary/10">
        <button
          type="button"
          class="btn btn-ghost btn-sm rounded-full text-xs cursor-pointer"
          @click="emit('close')"
        >
          Stäng
        </button>
        <button
          type="button"
          class="btn btn-primary btn-sm rounded-full font-bold px-5 shadow-lg shadow-primary/30 text-xs sm:text-sm cursor-pointer flex items-center gap-1.5"
          @click="emit('apply')"
        >
          <span>✓</span>
          <span>Använd detta omslag</span>
        </button>
      </div>
    </div>
  </div>
</template>
