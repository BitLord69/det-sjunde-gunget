<script setup lang="ts">
const { t } = useI18n()
const localePath = useLocalePath()

const { data: galleryItems } = await useFetch<any[]>('/api/gallery', {
  default: () => [],
})

const visibleGalleryItems = computed(() =>
  (galleryItems.value || []).filter((item: any) => item.category !== 'fan_central').slice(0, 6),
)

const selectedImage = ref<any | null>(null)
</script>

<template>
  <section id="gallery" class="mx-auto max-w-7xl px-6 lg:px-10 scroll-mt-24">
    <!-- Header -->
    <div class="flex flex-col md:flex-row md:items-end justify-between mb-6 pb-3 border-b border-primary/20 gap-4">
      <div>
        <span class="text-xs font-bold uppercase tracking-[0.25em] text-secondary">{{ t('gallery.section_tag') }}</span>
        <h2 class="text-3xl sm:text-5xl font-heading text-primary mt-1 text-gritty pb-2">
          {{ t('gallery.title') }}
        </h2>
      </div>
      <div class="flex flex-col sm:flex-row sm:items-center gap-4">
        <p class="text-sm text-base-content/70 max-w-md">
          {{ t('gallery.desc') }}
        </p>
        <NuxtLink :to="localePath('/gallery')" class="group btn btn-outline btn-primary btn-sm rounded-full font-bold px-4 inline-flex items-center gap-1.5 flex-shrink-0">
          <span>{{ t('gallery.all_gallery') }}</span>
          <SectionArrow />
        </NuxtLink>
      </div>
    </div>

    <!-- Tactile Gallery Grid -->
    <div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-8">
      <FramedPhoto
        v-for="item in visibleGalleryItems"
        :key="item.id"
        :media-url="item.mediaUrl"
        :alt-text-sv="item.altTextSv"
        :alt-text-en="item.altTextEn"
        :caption-sv="item.captionSv"
        :caption-en="item.captionEn"
        :frame-style="item.frameStyle"
        :rotation="item.rotation"
        :pin-color="'random'"
        :clickable="true"
        @click="selectedImage = item"
      />
    </div>

    <PhotoLightboxModal v-model="selectedImage" :photos="visibleGalleryItems" />
  </section>
</template>
