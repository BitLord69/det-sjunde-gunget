<script setup lang="ts">
interface Props {
  class?: string
}
defineProps<Props>()
</script>

<template>
  <Icon
    name="tabler:map-pin"
    aria-hidden="true"
    :class="$props.class || 'w-4 h-4 inline-block shrink-0'"
  />
</template>
