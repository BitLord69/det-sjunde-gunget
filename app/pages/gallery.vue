<script setup lang="ts">
import type { GalleryCategory, GalleryItem } from '~/types'

const { t, locale } = useI18n()
const localePath = useLocalePath()

useSeoMeta({
  title: computed(() => `${t('gallery.title')} | Det 7:e Gunget`),
  description: computed(() => t('gallery.desc')),
})

const [{ data: galleryItems, pending: isLoadingGallery }, { data: galleryCategories }] = await Promise.all([
  useFetch<GalleryItem[]>('/api/gallery', { default: () => [] }),
  useFetch<GalleryCategory[]>('/api/gallery/categories', { default: () => [] }),
])

const selectedImage = ref<GalleryItem | null>(null)
const selectedCategory = ref<string>('all')

const allPhotos = computed(() => (galleryItems.value || []).filter((i) => i.category !== 'fan_central'))

const visibleCategories = computed(() => {
  const usedIds = new Set<string>()
  for (const item of allPhotos.value) {
    if (item.subcategoryId) usedIds.add(item.subcategoryId)
  }
  return (galleryCategories.value || []).filter((cat) => usedIds.has(cat.id))
})

watch(visibleCategories, (cats) => {
  if (selectedCategory.value !== 'all' && !cats.some((c) => c.id === selectedCategory.value)) {
    selectedCategory.value = 'all'
  }
})

const filteredPhotos = computed(() => {
  if (selectedCategory.value === 'all') return allPhotos.value
  return allPhotos.value.filter((item) => item.subcategoryId === selectedCategory.value)
})

const galleryTimelineGroups = computed(() =>
  groupItemsByMonth(filteredPhotos.value, (item) => item.takenAt, locale.value),
)

// Show chronological month sections + side TimelineNavigator whenever at least one photo has a date
const hasDatedPhotos = computed(() => galleryTimelineGroups.value.some((g) => g.year > 0))
const showTimelineNavigator = computed(() => hasDatedPhotos.value && galleryTimelineGroups.value.length > 1)

// Lightbox follows the exact visible chronological order of the filtered collection
const lightboxPhotos = computed(() => {
  if (!hasDatedPhotos.value) return filteredPhotos.value
  return galleryTimelineGroups.value.flatMap((g) => g.items)
})

watch(lightboxPhotos, (list) => {
  if (selectedImage.value && !list.some((item) => item.id === selectedImage.value?.id)) {
    selectedImage.value = null
  }
})

const activeGalleryMonthKey = ref('')
const { scrollToElement, cancel: cancelSmoothScroll, isScrolling } = useSmoothScroll()
let programmaticTargetKey: string | null = null
let scrollSpyRaf = 0

watch(
  galleryTimelineGroups,
  (groups) => {
    cancelSmoothScroll()
    programmaticTargetKey = null
    if (groups.length === 0) {
      activeGalleryMonthKey.value = ''
      return
    }
    if (!groups.some((g) => g.key === activeGalleryMonthKey.value)) {
      activeGalleryMonthKey.value = groups[0]!.key
    }
  },
  { immediate: true },
)

const updateActiveGalleryMonthNow = () => {
  if (!showTimelineNavigator.value || isScrolling.value || programmaticTargetKey !== null) return
  const sections = galleryTimelineGroups.value
    .map((group) => {
      const el = document.getElementById(`gallery-month-${group.key}`)
      if (!el) return null
      const rect = el.getBoundingClientRect()
      return { key: group.key, top: rect.top, bottom: rect.bottom }
    })
    .filter((s): s is { key: string; top: number; bottom: number } => s !== null)

  const atBottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4
  const resolved = resolveActiveTimelineGroupKey(sections, {
    anchorY: 200,
    atBottom,
    viewportHeight: window.innerHeight,
  })
  if (resolved) {
    activeGalleryMonthKey.value = resolved
  }
}

const scheduleActiveGalleryMonthUpdate = () => {
  if (scrollSpyRaf) return
  scrollSpyRaf = window.requestAnimationFrame(() => {
    scrollSpyRaf = 0
    updateActiveGalleryMonthNow()
  })
}

const scrollToGalleryMonth = async (groupKey: string) => {
  activeGalleryMonthKey.value = groupKey
  programmaticTargetKey = groupKey
  await nextTick()
  if (programmaticTargetKey !== groupKey) return
  scrollToElement(
    `gallery-month-${groupKey}`,
    96,
    () => {
      programmaticTargetKey = null
    },
    () => {
      programmaticTargetKey = null
      scheduleActiveGalleryMonthUpdate()
    },
  )
}

const resetFilters = () => {
  selectedCategory.value = 'all'
}

onMounted(() => {
  window.addEventListener('scroll', scheduleActiveGalleryMonthUpdate, { passive: true })
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', scheduleActiveGalleryMonthUpdate)
  cancelSmoothScroll()
  if (scrollSpyRaf) {
    window.cancelAnimationFrame(scrollSpyRaf)
    scrollSpyRaf = 0
  }
})
</script>

<template>
  <div class="mx-auto max-w-7xl px-6 pt-4 sm:pt-6 pb-12 lg:px-10 space-y-8 sm:space-y-10">
    <!-- Header -->
    <PageHeader :title="t('gallery.title')" :description="t('gallery.desc')" />

    <!-- Subcategory Filter Bar (only non-empty categories shown; defaults to All) -->
    <CategoryFilterBar
      v-if="visibleCategories.length > 0"
      v-model="selectedCategory"
      :categories="visibleCategories"
      :show-reset="selectedCategory !== 'all'"
      :group-label="locale === 'en' ? 'Filter photos by category' : 'Filtrera foton efter kategori'"
      @reset="resetFilters"
    />

    <!-- Loading Skeleton Grid (prevents layout shifts) -->
    <div v-if="isLoadingGallery && filteredPhotos.length === 0" class="grid sm:grid-cols-2 lg:grid-cols-3 gap-8" aria-busy="true">
      <div v-for="n in 6" :key="n" class="p-3 rounded-2xl bg-base-200/50 border border-primary/15 space-y-3">
        <div class="skeleton gunget-skeleton aspect-4/3 w-full rounded-lg" />
        <div class="skeleton gunget-skeleton h-3.5 w-2/3 mx-auto rounded" />
      </div>
    </div>

    <!-- Empty Filtered Result -->
    <div
      v-else-if="filteredPhotos.length === 0 && !isLoadingGallery"
      class="p-10 sm:p-14 text-center rounded-3xl bg-base-200/50 border border-dashed border-primary/30 space-y-4 max-w-xl mx-auto"
    >
      <span class="text-4xl block">📷</span>
      <h2 class="font-heading text-xl font-bold text-primary">
        {{ locale === 'en' ? 'No photos match this filter' : 'Inga foton matchar filtret' }}
      </h2>
      <p class="text-xs sm:text-sm text-base-content/70">
        {{ locale === 'en' ? 'Try selecting another category or view all photos.' : 'Prova att välja en annan kategori eller visa alla foton.' }}
      </p>
      <button
        v-if="selectedCategory !== 'all'"
        type="button"
        class="btn btn-primary btn-sm rounded-full font-bold px-5 cursor-pointer"
        @click="resetFilters"
      >
        {{ locale === 'en' ? 'Show all photos' : 'Visa alla foton' }}
      </button>
    </div>

    <!-- Chronological 3-Column Gallery Timeline with Side Navigator -->
    <div
      v-else-if="hasDatedPhotos"
      class="space-y-10"
      :class="showTimelineNavigator ? 'lg:pr-14' : ''"
    >
      <TimelineNavigator
        v-if="showTimelineNavigator"
        :groups="galleryTimelineGroups"
        :active-key="activeGalleryMonthKey"
        :aria-label="locale === 'en' ? 'Gallery timeline navigation' : 'Tidslinjenavigering för galleriet'"
        @jump="scrollToGalleryMonth"
      />

      <section
        v-for="group in galleryTimelineGroups"
        :id="`gallery-month-${group.key}`"
        :key="group.key"
        class="scroll-mt-24 space-y-5"
      >
        <div class="flex items-center gap-3">
          <h2 class="font-heading text-xl sm:text-2xl font-bold text-primary whitespace-nowrap">
            {{ group.monthLabel }}
          </h2>
          <div class="h-px flex-1 bg-primary/20" />
          <span class="text-xs font-mono text-base-content/55">
            {{ group.items.length }}
          </span>
        </div>

        <!-- 3-column grid: leaves natural empty space on rows with 1 or 2 photos -->
        <div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-8">
          <Hover3DCard
            v-for="item in group.items"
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
      </section>
    </div>

    <!-- Flat 3-Column Gallery Grid (when no photos have takenAt dates yet) -->
    <div v-else class="grid sm:grid-cols-2 lg:grid-cols-3 gap-8">
      <Hover3DCard
        v-for="item in filteredPhotos"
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

    <PhotoLightboxModal v-model="selectedImage" :photos="lightboxPhotos" />
  </div>
</template>
