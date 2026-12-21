<script setup lang="ts">
import type { GalleryItem } from '~/types'

const { t, locale } = useI18n()
const localePath = useLocalePath()

useSeoMeta({
  title: computed(() => `${t('gallery.title')} | Det 7:e Gunget`),
  description: computed(() => t('gallery.desc')),
})

const { data: galleryItems, pending: isLoadingGallery } = await useFetch<GalleryItem[]>('/api/gallery')

const selectedImage = ref<GalleryItem | null>(null)
const selectedYear = ref<string>('all')

const allPhotos = computed(() => galleryItems.value?.filter((i) => i.category !== 'fan_central') || [])

const photoYears = computed(() => {
  const years = new Set<number>()
  for (const item of allPhotos.value) {
    const y = getCalendarYear(item.takenAt)
    if (y !== null) years.add(y)
  }
  return Array.from(years).sort((a, b) => b - a)
})

const photos = computed(() => {
  if (selectedYear.value === 'all') return allPhotos.value
  return allPhotos.value.filter((item) => {
    const y = getCalendarYear(item.takenAt)
    return y !== null && String(y) === selectedYear.value
  })
})

watch(photoYears, (years) => {
  if (selectedYear.value !== 'all' && !years.includes(Number(selectedYear.value))) {
    selectedYear.value = 'all'
  }
})
</script>

<template>
  <div class="mx-auto max-w-7xl px-6 pt-4 sm:pt-6 pb-12 lg:px-10 space-y-8 sm:space-y-10">
    <!-- Header -->
    <PageHeader :title="t('gallery.title')" :description="t('gallery.desc')" />

    <!-- Year Filter (only shown when >1 distinct year exists in takenAt metadata) -->
    <div
      v-if="photoYears.length > 1"
      class="flex flex-wrap items-center justify-center gap-1.5"
      role="group"
      :aria-label="locale === 'en' ? 'Filter photos by year' : 'Filtrera foton efter år'"
    >
      <button
        type="button"
        class="btn btn-xs rounded-full font-mono cursor-pointer"
        :class="selectedYear === 'all' ? 'btn-primary font-bold' : 'btn-outline border-primary/30'"
        :aria-pressed="selectedYear === 'all'"
        @click="selectedYear = 'all'"
      >
        {{ locale === 'en' ? 'All years' : 'Alla år' }}
      </button>
      <button
        v-for="yr in photoYears"
        :key="yr"
        type="button"
        class="btn btn-xs rounded-full font-mono cursor-pointer"
        :class="selectedYear === String(yr) ? 'btn-primary font-bold' : 'btn-outline border-primary/30'"
        :aria-pressed="selectedYear === String(yr)"
        @click="selectedYear = String(yr)"
      >
        {{ yr }}
      </button>
    </div>

    <!-- Loading Skeleton Grid (prevents layout shifts) -->
    <div v-if="isLoadingGallery && photos.length === 0" class="grid sm:grid-cols-2 lg:grid-cols-3 gap-8" aria-busy="true">
      <div v-for="n in 6" :key="n" class="p-3 rounded-2xl bg-base-200/50 border border-primary/15 space-y-3">
        <div class="skeleton gunget-skeleton aspect-4/3 w-full rounded-lg" />
        <div class="skeleton gunget-skeleton h-3.5 w-2/3 mx-auto rounded" />
      </div>
    </div>

    <!-- Gallery Grid -->
    <div v-else class="grid sm:grid-cols-2 lg:grid-cols-3 gap-8">
      <Hover3DCard
        v-for="item in photos"
        :key="item.id"
        as="button"
        :material="item.frameStyle === 'pinned' ? 'pinned' : 'glossy'"
        :light-surface="item.frameStyle === 'polaroid'"
        :aria-label="locale === 'en' ? (item.captionEn || item.altTextEn || item.altTextSv) : (item.captionSv || item.altTextSv)"
        class="cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-2xl"
        inner-class="p-3"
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
