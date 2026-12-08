<script setup lang="ts">
withDefaults(
  defineProps<{
    external?: boolean
  }>(),
  {
    external: false,
  },
)
</script>

<template>
  <Icon
    :name="external ? 'tabler:arrow-up-right' : 'tabler:arrow-right'"
    class="w-3.5 h-3.5 shrink-0 transition-transform duration-200"
    :class="external ? 'group-hover:translate-x-0.5 group-hover:-translate-y-0.5' : 'group-hover:translate-x-0.5'"
    aria-hidden="true"
  />
</template>
