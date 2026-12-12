<script setup lang="ts">
const route = useRoute()
const isAdminRoute = computed(() => route.path === '/admin' || route.path.startsWith('/admin/'))

const localeHead = useLocaleHead({
  dir: true,
  lang: true,
  seo: true,
})

useHead(() => {
  const i18nHead = localeHead.value
  const canonicalLink = !isAdminRoute.value
    ? i18nHead.link?.find((l) => l.rel === 'canonical')?.href
    : undefined

  return {
    title: 'Det 7:e Gunget | Blues och rock med glimt i ögat',
    htmlAttrs: {
      lang: i18nHead.htmlAttrs?.lang || 'sv-SE',
      dir: i18nHead.htmlAttrs?.dir || 'ltr',
    },
    meta: [
      ...(!isAdminRoute.value ? (i18nHead.meta || []) : []),
      ...(canonicalLink ? [{ key: 'og:url', property: 'og:url', content: canonicalLink }] : []),
    ],
    link: [
      { rel: 'icon', type: 'image/x-icon', href: '/favicon.ico' },
      { rel: 'icon', type: 'image/png', sizes: '32x32', href: '/favicon.png' },
      { rel: 'icon', type: 'image/webp', href: '/media/brand/favicon.webp' },
      { rel: 'shortcut icon', href: '/favicon.ico' },
      {
        key: 'apple-touch-icon',
        rel: 'apple-touch-icon',
        sizes: '180x180',
        href: isAdminRoute.value ? '/media/admin-pwa/apple-touch-icon.png' : '/apple-touch-icon.png',
      },
      ...(isAdminRoute.value ? [{ key: 'admin-manifest', rel: 'manifest' as const, href: '/admin.webmanifest' }] : []),
      ...(!isAdminRoute.value ? (i18nHead.link || []) : []),
    ],
  }
})
</script>

<template>
  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>
</template>
