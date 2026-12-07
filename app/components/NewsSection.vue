<script setup lang="ts">
import type { NewsPost } from '~/types'

const { t, locale } = useI18n()
const localePath = useLocalePath()

const { data: newsData, error: newsError } = await useFetch<NewsPost[]>('/api/news?limit=5', {
  default: () => [],
})

const posts = computed(() => (newsData.value || []).slice(0, 5))
const {
  activeIndex,
  currentItem: currentPost,
  prev: prevSlide,
  next: nextSlide,
  onTouchStart,
  onTouchEnd,
  onPointerDown,
  onPointerUp,
} = useCarousel(posts)
</script>

<template>
  <section id="news" class="mx-auto max-w-7xl px-6 lg:px-10 scroll-mt-24">
    <!-- Section Header -->
    <div class="flex flex-col md:flex-row md:items-end justify-between mb-6 pb-3 border-b border-primary/20 gap-3">
      <div>
        <span class="text-xs font-bold uppercase tracking-[0.25em] text-secondary">{{ t('news.section_tag') }}</span>
        <h2 class="text-3xl sm:text-4xl font-heading text-primary mt-1 text-gritty pb-1">
          {{ t('news.subtitle') }}
        </h2>
      </div>
      <div class="flex flex-col sm:flex-row sm:items-center gap-4">
        <p class="text-sm text-base-content/70 max-w-md">
          {{ t('news.desc') }}
        </p>
        <NuxtLink :to="localePath('/news')" class="group btn btn-outline btn-primary btn-sm rounded-full font-bold px-4 inline-flex items-center gap-1.5 flex-shrink-0">
          <span>{{ t('news.all_news') }}</span>
          <SectionArrow />
        </NuxtLink>
      </div>
    </div>

    <!-- Fetch Error State -->
    <div v-if="newsError" class="stage-card p-6 rounded-2xl text-center max-w-xl mx-auto border border-error/30 text-sm text-error">
      {{ t('news.load_error') }}
    </div>

    <!-- Hero Carousel Card (Last 5 Posts, Swipeable) -->
    <div
      v-else-if="currentPost"
      class="relative stage-card rounded-3xl border border-primary/30 shadow-2xl overflow-hidden select-none touch-pan-y focus:outline-none"
      tabindex="0"
      :aria-label="t('news.carousel_label')"
      @touchstart.passive="onTouchStart"
      @touchend.passive="onTouchEnd"
      @pointerdown="onPointerDown"
      @pointerup="onPointerUp"
      @keydown.left.prevent="prevSlide"
      @keydown.right.prevent="nextSlide"
    >
      <div class="grid lg:grid-cols-[1.05fr_1fr] items-stretch min-h-[300px] sm:min-h-[340px]">
        <!-- Image Side (when coverImageUrl exists) or Vintage Emblem Placeholder -->
        <div class="relative bg-base-300/70 aspect-[16/10] lg:aspect-auto lg:min-h-full overflow-hidden flex items-center justify-center border-b lg:border-b-0 lg:border-r border-primary/20">
          <NuxtImg
            v-if="currentPost.coverImageUrl"
            :src="currentPost.coverImageUrl"
            :alt="getNewsTitle(currentPost, locale)"
            sizes="xs:100vw sm:640px lg:660px"
            class="w-full h-full max-h-[380px] lg:max-h-none object-cover pointer-events-none"
          />
          <div
            v-else
            class="w-full h-full flex flex-col items-center justify-center p-8 text-center bg-gradient-to-br from-base-200 via-base-300/80 to-primary/10"
          >
            <span class="text-5xl mb-3 drop-shadow">📰</span>
            <span class="text-xs font-mono uppercase tracking-[0.25em] text-primary/80 font-bold">
              Det 7:e Gunget
            </span>
          </div>

          <!-- Top-left Counter Badge -->
          <div
            v-if="posts.length > 1"
            class="absolute top-3 left-3 px-2.5 py-1 rounded-full bg-neutral/85 text-neutral-content text-[11px] font-mono font-bold border border-primary/30 backdrop-blur-xs"
          >
            {{ activeIndex + 1 }} / {{ posts.length }}
          </div>
        </div>

        <!-- Text Content Side -->
        <div class="p-6 sm:p-8 lg:p-10 flex flex-col justify-between gap-6">
          <div class="space-y-3">
            <div class="flex flex-wrap items-center gap-2 text-xs font-mono">
              <span class="badge badge-primary badge-sm font-bold uppercase tracking-wider">
                {{ t('news.latest_badge') }}
              </span>
              <span v-if="currentPost.publishedAt" class="text-base-content/65">
                📅 {{ formatNewsDate(currentPost.publishedAt, locale, 'short') }}
              </span>
            </div>

            <h3 class="text-2xl sm:text-3xl font-heading font-bold text-primary leading-tight">
              {{ getNewsTitle(currentPost, locale) }}
            </h3>

            <p class="text-sm sm:text-base text-base-content/80 leading-relaxed whitespace-pre-line line-clamp-5">
              {{ getNewsBody(currentPost, locale) }}
            </p>
          </div>

          <!-- Footer Controls: CTA + Swipe Prev/Next + Dots -->
          <div class="flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-primary/15">
            <NuxtLink
              :to="localePath(`/news#post-${currentPost.id}`)"
              class="group btn btn-primary btn-sm rounded-full font-bold px-4 inline-flex items-center gap-1.5 shadow-md shadow-primary/20"
            >
              <span>{{ t('news.read_more') }}</span>
              <SectionArrow />
            </NuxtLink>

            <div v-if="posts.length > 1" class="flex items-center gap-2.5">
              <button
                type="button"
                class="btn btn-circle btn-xs sm:btn-sm no-animation btn-outline border-primary/40 hover:btn-primary cursor-pointer"
                :aria-label="t('news.prev')"
                @click.stop="prevSlide"
              >
                ←
              </button>

              <div class="flex items-center gap-1.5" role="tablist" :aria-label="t('news.carousel_label')">
                <button
                  v-for="(post, idx) in posts"
                  :key="post.id"
                  type="button"
                  role="tab"
                  :aria-selected="idx === activeIndex"
                  :aria-label="`${idx + 1}: ${getNewsTitle(post, locale)}`"
                  class="h-2.5 rounded-full transition-all cursor-pointer"
                  :class="idx === activeIndex ? 'w-7 bg-primary' : 'w-2.5 bg-base-content/25 hover:bg-primary/60'"
                  @click.stop="activeIndex = idx"
                />
              </div>

              <button
                type="button"
                class="btn btn-circle btn-xs sm:btn-sm no-animation btn-outline border-primary/40 hover:btn-primary cursor-pointer"
                :aria-label="t('news.next')"
                @click.stop="nextSlide"
              >
                →
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Empty State -->
    <div v-else class="stage-card p-8 rounded-2xl text-center max-w-xl mx-auto space-y-3 border border-primary/20">
      <span class="text-4xl">📰</span>
      <h3 class="text-xl font-heading text-primary">{{ t('news.empty_title') }}</h3>
      <p class="text-sm text-base-content/70">
        {{ t('news.empty_desc') }}
      </p>
    </div>
  </section>
</template>
