<script setup lang="ts">
import type { GalleryItem } from '~/types'

const { t, locale } = useI18n()

useSeoMeta({
  title: computed(() => `${t('band.title')} | Det 7:e Gunget`),
  description: computed(() => t('band.desc')),
})

const { data: bandMembers } = await useFetch('/api/band')

// Hämta/återanvänd bildpoolen från den globala storen
const { bandPhotos, fetchBandPhotos } = useBandPhotos()
await fetchBandPhotos()

const photos = computed<GalleryItem[]>(() => bandPhotos.value || [])
const selectedLightbox = ref<GalleryItem | null>(null)
const {
  activeIndex,
  currentItem: currentPhoto,
  prev: prevPhoto,
  next: nextPhoto,
  onTouchStart,
  onTouchEnd,
} = useCarousel(photos)

onMounted(() => {
  if (photos.value.length > 1) {
    activeIndex.value = Math.floor(Math.random() * photos.value.length)
  }
})
</script>

<template>
  <div class="mx-auto max-w-7xl px-6 pt-4 sm:pt-6 pb-12 lg:px-10 space-y-14">
    <!-- Header -->
    <PageHeader :title="t('band.title')" :description="t('band.desc')" />

    <!-- Band Origin Story -->
    <div class="grid lg:grid-cols-2 gap-12 items-center">
      <div class="space-y-4 text-base text-base-content/85 leading-relaxed">
        <h2 class="font-heading text-2xl sm:text-3xl text-primary font-bold">
          {{ t('about.story_title') }}
        </h2>
        <p>
          {{ t('about.story_p1') }}
        </p>
        <p>
          {{ t('about.story_p2') }}
        </p>
        <div class="pt-2 flex items-center gap-4 text-xs font-mono text-secondary font-bold flex-wrap">
          <span>✦ {{ t('about.bullet_instruments') }}</span>
          <span>✦ {{ t('about.bullet_no_tracks') }}</span>
          <span>✦ {{ t('about.bullet_tubes') }}</span>
        </div>
      </div>

      <!-- Scrollbart / svepbart bandgalleri i klassisk träram -->
      <div class="space-y-3">
        <div
          class="frame-wood rounded-2xl overflow-hidden shadow-2xl relative group select-none"
          tabindex="0"
          @touchstart.passive="onTouchStart"
          @touchend.passive="onTouchEnd"
          @keydown.left.prevent="prevPhoto"
          @keydown.right.prevent="nextPhoto"
        >
          <NuxtImg
            :src="currentPhoto?.mediaUrl || '/media/band/1..7de Gunget photoshoot1 21-6 26-21.jpg'"
            :provider="resolveNuxtImgProvider(currentPhoto?.mediaUrl)"
            :alt="locale === 'en' && currentPhoto?.altTextEn ? currentPhoto.altTextEn : (currentPhoto?.altTextSv || t('common.band_photo_alt'))"
            sizes="xs:100vw sm:640px lg:600px"
            class="w-full aspect-[4/3] object-cover filter contrast-105 cursor-pointer transition-transform duration-300 group-hover:scale-[1.01]"
            @click="currentPhoto && (selectedLightbox = currentPhoto)"
          />

          <!-- Counter badge -->
          <div
            v-if="photos.length > 1"
            class="absolute top-3 left-3 px-2.5 py-1 rounded-full bg-neutral/85 text-neutral-content text-[11px] font-mono font-bold border border-primary/30 backdrop-blur-xs pointer-events-none"
          >
            {{ activeIndex + 1 }} / {{ photos.length }}
          </div>

          <!-- Prev / Next overlay arrows (flex-centered so DaisyUI .btn transform never bounces) -->
          <template v-if="photos.length > 1">
            <div class="absolute inset-y-0 left-3 flex items-center pointer-events-none">
              <button
                type="button"
                class="btn btn-circle btn-sm no-animation bg-neutral/80 hover:bg-primary hover:text-neutral border border-primary/40 text-primary shadow-lg cursor-pointer pointer-events-auto"
                :aria-label="t('news.prev_photo')"
                @click.stop="prevPhoto"
              >
                ‹
              </button>
            </div>
            <div class="absolute inset-y-0 right-3 flex items-center pointer-events-none">
              <button
                type="button"
                class="btn btn-circle btn-sm no-animation bg-neutral/80 hover:bg-primary hover:text-neutral border border-primary/40 text-primary shadow-lg cursor-pointer pointer-events-auto"
                :aria-label="t('news.next_photo')"
                @click.stop="nextPhoto"
              >
                ›
              </button>
            </div>
          </template>

          <div class="p-3 text-center text-xs font-heading font-bold text-primary bg-neutral">
            {{ (locale === 'en' && currentPhoto?.captionEn ? currentPhoto.captionEn : currentPhoto?.captionSv) || t('about.photo_caption') }}
          </div>
        </div>

        <!-- DaisyUI Carousel-remsa med scroll-snap för miniatyrer -->
        <div
          v-if="photos.length > 1"
          class="carousel carousel-center w-full gap-2 rounded-xl bg-base-200/40 p-1.5 border border-primary/15"
        >
          <button
            v-for="(photo, idx) in photos"
            :key="photo.id"
            type="button"
            class="carousel-item relative w-16 h-12 rounded-lg overflow-hidden border-2 transition-all cursor-pointer"
            :class="idx === activeIndex ? 'border-primary ring-2 ring-primary/40 scale-105' : 'border-primary/20 opacity-65 hover:opacity-100'"
            :title="locale === 'en' && photo.captionEn ? photo.captionEn : (photo.captionSv || '')"
            @click="activeIndex = idx"
          >
            <NuxtImg
              :src="photo.mediaUrl"
              :provider="resolveNuxtImgProvider(photo.mediaUrl)"
              :alt="locale === 'en' && photo.altTextEn ? photo.altTextEn : (photo.altTextSv || '')"
              width="128"
              height="96"
              loading="lazy"
              class="w-full h-full object-cover"
            />
          </button>
        </div>
      </div>

      <PhotoLightboxModal v-model="selectedLightbox" :photos="photos" />
    </div>

    <!-- Member Profiles Grid -->
    <div class="space-y-10">
      <div class="border-b border-primary/20 pb-4">
        <span class="text-xs font-bold uppercase tracking-widest text-secondary">{{ t('about.members_tag') }}</span>
        <h2 class="font-heading text-3xl sm:text-4xl text-primary font-bold mt-1">
          {{ t('about.members_title') }}
        </h2>
      </div>

      <div class="grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
        <BandMemberCard
          v-for="member in bandMembers"
          :key="member.id"
          :member="member"
        />
      </div>
    </div>
  </div>
</template>
