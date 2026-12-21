<script setup lang="ts">
const props = withDefaults(defineProps<{
  as?: 'div' | 'a' | 'button'
  href?: string
  to?: string
  target?: string
  rel?: string
  innerClass?: string
  ariaLabel?: string
  material?: 'glossy' | 'vinyl' | 'ticket' | 'pinned'
  lightSurface?: boolean
}>(), {
  as: undefined,
  href: undefined,
  to: undefined,
  target: undefined,
  rel: undefined,
  innerClass: '',
  ariaLabel: undefined,
  material: 'glossy',
  lightSurface: false,
})

const NuxtLinkComponent = resolveComponent('NuxtLink')

const resolvedTag = computed(() => {
  if (props.to) return NuxtLinkComponent
  if (props.href || props.as === 'a') return 'a'
  if (props.as === 'button') return 'button'
  return 'div'
})

const materialClass = computed(() => {
  const classes = [`hover-3d-${props.material}`]
  if (props.lightSurface) classes.push('hover-3d-light')
  return classes
})

const tagAttrs = computed(() => {
  if (props.to) {
    return {
      to: props.to,
      'aria-label': props.ariaLabel,
    }
  }
  if (props.href || props.as === 'a') {
    return {
      href: props.href,
      target: props.target,
      rel: props.rel,
      'aria-label': props.ariaLabel,
    }
  }
  if (props.as === 'button') {
    return {
      type: 'button' as const,
      'aria-label': props.ariaLabel,
    }
  }
  return {
    'aria-label': props.ariaLabel,
  }
})
</script>

<template>
  <component
    :is="resolvedTag"
    v-bind="tagAttrs"
    class="hover-3d grid! w-full"
    :class="materialClass"
  >
    <div :class="innerClass">
      <slot />
    </div>
    <span aria-hidden="true" />
    <span aria-hidden="true" />
    <span aria-hidden="true" />
    <span aria-hidden="true" />
    <span aria-hidden="true" />
    <span aria-hidden="true" />
    <span aria-hidden="true" />
    <span aria-hidden="true" />
  </component>
</template>
