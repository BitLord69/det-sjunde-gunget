<script setup lang="ts">
import type { GalleryItem } from '~/types'

const { t } = useI18n()
const localePath = useLocalePath()

useSeoMeta({
  title: computed(() => `${t('gallery.title')} | Det 7:e Gunget`),
  description: computed(() => t('gallery.desc')),
})

const { data: galleryItems } = await useFetch<GalleryItem[]>('/api/gallery')

const selectedImage = ref<GalleryItem | null>(null)

const photos = computed(() => galleryItems.value?.filter((i) => i.category !== 'fan_central') || [])
</script>

<template>
  <div class="mx-auto max-w-7xl px-6 pt-4 sm:pt-6 pb-12 lg:px-10 space-y-8 sm:space-y-10">
    <!-- Header -->
    <PageHeader :title="t('gallery.title')" :description="t('gallery.desc')" />

    <!-- Gallery Grid -->
    <div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-8">
      <Hover3DCard
        v-for="item in photos"
        :key="item.id"
        role="button"
        tabindex="0"
        class="cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-2xl"
        inner-class="p-3"
        @click="selectedImage = item"
        @keydown.enter.prevent="selectedImage = item"
        @keydown.space.prevent="selectedImage = item"
      >
        <FramedPhoto
          :media-url="item.mediaUrl"
          :alt-text-sv="item.altTextSv"
          :alt-text-en="item.altTextEn"
          :caption-sv="item.captionSv"
          :caption-en="item.captionEn"
          :frame-style="item.frameStyle || undefined"
          :rotation="item.rotation ?? undefined"
          :pin-color="'random'"
          :clickable="true"
        />
      </Hover3DCard>
    </div>

    <!-- Fan Central Callout -->
    <div class="stage-card p-8 rounded-2xl border border-secondary/30 flex flex-col sm:flex-row items-center justify-between gap-4">
      <div class="flex items-center gap-3">
        <span class="text-3xl">💨</span>
        <div>
          <h2 class="font-heading text-xl text-primary font-bold">{{ t('fan_central.title') }}</h2>
          <p class="text-xs text-base-content/70">{{ t('fan_central.desc') }}</p>
        </div>
      </div>
      <NuxtLink :to="localePath('/fancentral')" class="group btn btn-secondary btn-sm rounded-full font-bold px-4 inline-flex items-center gap-1.5">
        <span>{{ t('fan_central.open_fan_central') }}</span>
        <SectionArrow />
      </NuxtLink>
    </div>

    <PhotoLightboxModal v-model="selectedImage" :photos="photos" />
  </div>
</template>
