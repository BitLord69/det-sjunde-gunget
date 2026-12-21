<script setup lang="ts">
defineProps<{
  variant: 'polaroid' | 'film-reel' | 'amp' | 'record-sleeve'
  title: string
  description?: string
  actionLabel?: string
}>()

defineEmits<{
  action: []
}>()
</script>

<template>
  <div
    class="rounded-2xl border border-dashed border-primary/30 bg-base-200/60 p-6 sm:p-8 text-center flex flex-col items-center justify-center gap-2.5"
    data-testid="vintage-empty-state"
  >
    <!-- Original lightweight inline vintage SVGs (zero network requests) -->
    <svg
      v-if="variant === 'polaroid'"
      viewBox="0 0 80 80"
      class="w-14 h-14 text-primary"
      aria-hidden="true"
    >
      <rect x="14" y="10" width="52" height="60" rx="4" fill="#f3e6cc" stroke="#b5833e" stroke-width="2.5" />
      <rect x="20" y="16" width="40" height="36" fill="#2b211a" stroke="#b5833e" stroke-width="1.5" />
      <text x="40" y="39" text-anchor="middle" fill="#ebd29c" font-size="16" font-family="monospace" font-weight="700">?</text>
    </svg>

    <svg
      v-else-if="variant === 'film-reel'"
      viewBox="0 0 80 80"
      class="w-14 h-14 text-primary"
      aria-hidden="true"
    >
      <circle cx="40" cy="40" r="28" fill="#211c18" stroke="#ebd29c" stroke-width="2.5" />
      <circle cx="40" cy="40" r="8" fill="#c8793f" />
      <circle cx="40" cy="21" r="5" fill="#161311" stroke="#ebd29c" stroke-width="1.5" />
      <circle cx="57" cy="49" r="5" fill="#161311" stroke="#ebd29c" stroke-width="1.5" />
      <circle cx="23" cy="49" r="5" fill="#161311" stroke="#ebd29c" stroke-width="1.5" />
    </svg>

    <svg
      v-else-if="variant === 'amp'"
      viewBox="0 0 80 80"
      class="w-14 h-14 text-primary"
      aria-hidden="true"
    >
      <rect x="12" y="22" width="56" height="42" rx="6" fill="#2a1f18" stroke="#ebd29c" stroke-width="2.5" />
      <rect x="18" y="34" width="44" height="24" rx="3" fill="#16110d" stroke="#8a6434" stroke-width="1.5" />
      <circle cx="26" cy="28" r="2.5" fill="#c8793f" />
      <circle cx="36" cy="28" r="2.5" fill="#c8793f" />
      <circle cx="54" cy="28" r="3" fill="#52463d" />
    </svg>

    <svg
      v-else
      viewBox="0 0 80 80"
      class="w-14 h-14 text-primary"
      aria-hidden="true"
    >
      <rect x="14" y="14" width="46" height="46" rx="4" fill="#2a1f18" stroke="#ebd29c" stroke-width="2.5" />
      <circle cx="54" cy="37" r="18" fill="#11100f" stroke="#8a6434" stroke-width="2" />
      <circle cx="54" cy="37" r="6" fill="#c8793f" />
    </svg>

    <h3 class="font-heading text-base sm:text-lg font-bold text-primary">
      {{ title }}
    </h3>
    <p v-if="description" class="text-xs sm:text-sm text-base-content/70 max-w-md">
      {{ description }}
    </p>
    <button
      v-if="actionLabel"
      type="button"
      class="btn btn-xs sm:btn-sm btn-outline btn-primary rounded-full font-bold mt-1 cursor-pointer"
      @click="$emit('action')"
    >
      {{ actionLabel }}
    </button>
  </div>
</template>
