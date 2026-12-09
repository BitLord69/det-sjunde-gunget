<script setup lang="ts">
const { t } = useI18n()

interface Props {
  title: string
  description?: string
  eyebrow?: string
}

const props = defineProps<Props>()
const resolvedEyebrow = computed(() => {
  if (props.eyebrow !== undefined) return props.eyebrow
  return t('common.presents')
})
const eyebrowText = computed(() => resolvedEyebrow.value.replace(/^★\s*|\s*★$/g, '').trim())
</script>

<template>
  <div class="text-center space-y-1.5 max-w-4xl mx-auto mb-6 sm:mb-8">
    <div v-if="eyebrowText" class="flex items-center justify-center gap-2.5 sm:gap-4 mb-1">
      <span class="h-px w-6 sm:w-14 bg-gradient-to-r from-transparent via-primary/40 to-primary/70" aria-hidden="true" />
      <div class="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-base-200/80 border border-primary/30 shadow-[0_0_16px_-4px_rgba(235,210,156,0.3)] text-[10px] sm:text-xs font-mono tracking-[0.22em] text-secondary font-bold">
        <span class="text-primary animate-pulse drop-shadow-[0_0_6px_rgba(235,210,156,0.8)]" aria-hidden="true">★</span>
        <span>
          <template v-for="(chunk, idx) in eyebrowText.split(/(7:[eE])/g)" :key="idx">
            <span v-if="chunk.toLowerCase() === '7:e'" class="normal-case">7:e</span>
            <span v-else class="uppercase">{{ chunk }}</span>
          </template>
        </span>
        <span class="text-primary animate-pulse [animation-delay:0.6s] drop-shadow-[0_0_6px_rgba(235,210,156,0.8)]" aria-hidden="true">★</span>
      </div>
      <span class="h-px w-6 sm:w-14 bg-gradient-to-l from-transparent via-primary/40 to-primary/70" aria-hidden="true" />
    </div>

    <h1 class="font-heading text-4xl sm:text-6xl lg:text-7xl text-primary text-gritty leading-none my-1">
      {{ title }}
    </h1>

    <p v-if="description" class="text-xs sm:text-sm text-base-content/80 leading-relaxed max-w-3xl mx-auto pt-0.5">
      {{ description }}
    </p>

    <slot />
  </div>
</template>
