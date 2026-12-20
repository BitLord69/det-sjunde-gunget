<script setup lang="ts">
const { t } = useI18n()
const localePath = useLocalePath()
const route = useRoute()

// Lyrics and Jukebox provide their own contextual bottom DaisyUI dock (including a Menu button)
const hasContextualDock = computed(() => /(?:^|\/)(?:lyrics|music)\/?$/.test(route.path))
</script>

<template>
  <nav
    v-if="!hasContextualDock"
    aria-label="Mobilnavigering"
    class="dock dock-sm fixed inset-x-0 bottom-0 z-50 border-t border-primary/25 bg-base-100/95 backdrop-blur-md text-base-content/75 lg:hidden shadow-2xl"
  >
    <NuxtLink class="hover:text-primary" active-class="dock-active text-primary!" :to="localePath('/')">
      <span class="text-base leading-none" aria-hidden="true">🏠</span>
      <span class="dock-label font-bold">{{ t('nav.home') }}</span>
    </NuxtLink>
    <NuxtLink class="hover:text-primary" active-class="dock-active text-primary!" :to="localePath('/gigs')">
      <span class="text-base leading-none" aria-hidden="true">📅</span>
      <span class="dock-label font-bold">{{ t('nav.gigs') }}</span>
    </NuxtLink>
    <NuxtLink class="hover:text-primary" active-class="dock-active text-primary!" :to="localePath('/music')">
      <span class="text-base leading-none" aria-hidden="true">🎵</span>
      <span class="dock-label font-bold">{{ t('nav.music') }}</span>
    </NuxtLink>
    <NuxtLink class="hover:text-primary" active-class="dock-active text-primary!" :to="localePath('/about')">
      <span class="text-base leading-none" aria-hidden="true">🎸</span>
      <span class="dock-label font-bold">{{ t('nav.band') }}</span>
    </NuxtLink>
    <NuxtLink class="hover:text-primary" active-class="dock-active text-primary!" :to="localePath('/contact')">
      <span class="text-base leading-none" aria-hidden="true">✉️</span>
      <span class="dock-label font-bold">{{ t('nav.book') }}</span>
    </NuxtLink>
  </nav>
</template>
