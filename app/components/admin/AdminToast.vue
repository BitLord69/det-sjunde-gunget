<script setup lang="ts">
const { toastMessage, clearToast } = useAdminToast()
</script>

<template>
  <Transition
    enter-active-class="transition duration-200 ease-out"
    enter-from-class="translate-y-2 opacity-0"
    enter-to-class="translate-y-0 opacity-100"
    leave-active-class="transition duration-150 ease-in"
    leave-from-class="translate-y-0 opacity-100"
    leave-to-class="translate-y-2 opacity-0"
  >
    <div v-if="toastMessage" class="toast toast-bottom toast-end z-50 p-3 sm:p-4 max-w-full" role="status" aria-live="polite">
      <div
        class="alert bg-neutral border border-primary/40 text-primary font-bold shadow-2xl rounded-xl text-xs sm:text-sm flex items-center gap-3 cursor-pointer max-w-[calc(100vw-1.5rem)] sm:max-w-md whitespace-normal break-words"
        @click="clearToast"
      >
        <span>{{ toastMessage }}</span>
      </div>
    </div>
  </Transition>
</template>
