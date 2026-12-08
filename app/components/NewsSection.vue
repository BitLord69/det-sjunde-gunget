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
const firstLinePreview = computed(() => {
  if (!currentPost.value) return ''
  const lines = getNewsBody(currentPost.value, locale.value)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length === 0) return ''
  return lines.length > 1 ? `${lines[0]}...` : lines[0]!
})
</script>

<template>
  <section id="news" class="mx-auto max-w-7xl px-6 lg:px-10 scroll-mt-24">
    <SectionHeader
      :tag="t('news.section_tag')"
      :title="t('news.subtitle')"
      :description="t('news.desc')"
      :cta-label="t('news.all_news')"
      :cta-to="localePath('/news')"
    />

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
      <div
        class="grid items-stretch lg:h-[220px]"
        :class="currentPost.coverImageUrl ? 'lg:grid-cols-[320px_1fr] xl:grid-cols-[360px_1fr]' : ''"
      >
        <!-- Compact Image Side (only rendered when coverImageUrl exists) -->
        <div
          v-if="currentPost.coverImageUrl"
          class="relative bg-base-300/70 h-[180px] sm:h-[200px] lg:h-full overflow-hidden flex items-center justify-center border-b lg:border-b-0 lg:border-r border-primary/20"
        >
          <NuxtImg
            :src="currentPost.coverImageUrl"
            :alt="getNewsTitle(currentPost, locale)"
            sizes="xs:100vw sm:480px lg:360px"
            class="w-full h-full object-cover pointer-events-none"
          />

          <!-- Top-left Counter Badge -->
          <div
            v-if="posts.length > 1"
            class="absolute top-3 left-3 px-2.5 py-1 rounded-full bg-neutral/85 text-neutral-content text-[11px] font-mono font-bold border border-primary/30 backdrop-blur-xs"
          >
            {{ activeIndex + 1 }} / {{ posts.length }}
          </div>
        </div>

        <!-- Text Content Side -->
        <div class="p-5 sm:p-6 flex flex-col justify-between gap-3 h-full">
          <div class="space-y-2 min-w-0">
            <div class="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
              <div class="flex flex-wrap items-center gap-2">
                <span class="badge badge-primary badge-sm font-bold uppercase tracking-wider">
                  {{ t('news.latest_badge') }}
                </span>
                <span v-if="currentPost.publishedAt" class="text-base-content/65">
                  📅 {{ formatNewsDate(currentPost.publishedAt, locale, 'short') }}
                </span>
              </div>
              <span
                v-if="!currentPost.coverImageUrl && posts.length > 1"
                class="text-[11px] font-mono text-base-content/60"
              >
                {{ activeIndex + 1 }} / {{ posts.length }}
              </span>
            </div>

            <NuxtLink :to="localePath(`/news#post-${currentPost.id}`)" class="block group/title">
              <h3 class="text-xl sm:text-2xl lg:text-3xl font-heading font-bold text-primary leading-tight truncate group-hover/title:underline">
                {{ getNewsTitle(currentPost, locale) }}
              </h3>
            </NuxtLink>

            <p class="text-sm sm:text-base text-base-content/80 leading-relaxed line-clamp-1">
              {{ firstLinePreview }}
            </p>
          </div>

          <!-- Footer Controls: CTA + Swipe Prev/Next + Dots -->
          <div class="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-primary/15">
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
