<script setup lang="ts">
import type { GalleryItem } from '~/types'

const { t, locale } = useI18n()
const localePath = useLocalePath()

const { data: galleryItems } = await useFetch<GalleryItem[]>('/api/gallery', {
  default: () => [],
})

const visibleGalleryItems = computed(() =>
  (galleryItems.value || []).filter((item) => item.category !== 'fan_central').slice(0, 6),
)

const selectedImage = ref<GalleryItem | null>(null)
</script>

<template>
  <section id="gallery" class="mx-auto max-w-7xl px-6 lg:px-10 scroll-mt-24">
    <SectionHeader
      :tag="t('gallery.section_tag')"
      :title="t('gallery.title')"
      :description="t('gallery.desc')"
      :cta-label="t('gallery.all_gallery')"
      :cta-to="localePath('/gallery')"
    />

    <!-- Tactile Gallery Grid with Warm Champagne Hover 3D -->
    <div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-8">
      <Hover3DCard
        v-for="item in visibleGalleryItems"
        :key="item.id"
        as="button"
        :material="item.frameStyle === 'pinned' ? 'pinned' : 'glossy'"
        :light-surface="item.frameStyle === 'polaroid'"
        :aria-label="locale === 'en' ? (item.captionEn || item.altTextEn || item.altTextSv) : (item.captionSv || item.altTextSv)"
        class="cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-2xl"
        inner-class="p-2"
        @click="selectedImage = item"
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

    <PhotoLightboxModal v-model="selectedImage" :photos="visibleGalleryItems" />
  </section>
</template>
