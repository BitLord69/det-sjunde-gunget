<script setup lang="ts">
withDefaults(defineProps<{
  innerClass?: string
}>(), {
  innerClass: '',
})
</script>

<template>
  <div class="hover-3d">
    <div :class="innerClass">
      <slot />
    </div>
    <div />
    <div />
    <div />
    <div />
    <div />
    <div />
    <div />
    <div />
  </div>
</template>
