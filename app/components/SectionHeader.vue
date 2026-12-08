<script setup lang="ts">
withDefaults(
  defineProps<{
    tag: string
    title: string
    description?: string
    ctaLabel?: string
    ctaTo?: string
    ctaHref?: string
    external?: boolean
  }>(),
  {
    description: undefined,
    ctaLabel: undefined,
    ctaTo: undefined,
    ctaHref: undefined,
    external: false,
  },
)
</script>

<template>
  <div class="flex flex-col md:flex-row md:items-end justify-between mb-6 pb-3 border-b border-primary/20 gap-4">
    <div>
      <span class="text-xs font-bold uppercase tracking-[0.25em] text-secondary">{{ tag }}</span>
      <h2 class="text-3xl sm:text-5xl font-heading text-primary mt-1 text-gritty pb-1">
        {{ title }}
      </h2>
    </div>

    <div class="flex flex-col sm:flex-row sm:items-center gap-4">
      <slot name="actions" />
      <p v-if="description" class="text-sm text-base-content/70 max-w-md">
        {{ description }}
      </p>
      <a
        v-if="ctaHref && ctaLabel"
        :href="ctaHref"
        target="_blank"
        rel="noopener noreferrer"
        class="group btn btn-outline btn-primary btn-sm rounded-full font-bold px-4 inline-flex items-center gap-1.5 flex-shrink-0"
      >
        <span>{{ ctaLabel }}</span>
        <SectionArrow :external="external" />
      </a>
      <NuxtLink
        v-else-if="ctaTo && ctaLabel"
        :to="ctaTo"
        class="group btn btn-outline btn-primary btn-sm rounded-full font-bold px-4 inline-flex items-center gap-1.5 flex-shrink-0"
      >
        <span>{{ ctaLabel }}</span>
        <SectionArrow :external="external" />
      </NuxtLink>
    </div>
  </div>
</template>
