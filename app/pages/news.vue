<script setup lang="ts">
import type { NewsPost } from '~/types'

const { t, locale } = useI18n()
const localePath = useLocalePath()

useSeoMeta({
  title: () => `${t('news.page_title')} | Det 7:e Gunget`,
  description: () => t('news.desc'),
})

const { data: newsData, error: newsError } = await useFetch<NewsPost[]>('/api/news', {
  default: () => [],
})

const posts = computed(() => newsData.value || [])
</script>

<template>
  <div class="mx-auto max-w-7xl px-6 lg:px-10 py-10 sm:py-14 space-y-10">
    <!-- Header -->
    <div class="flex flex-col md:flex-row md:items-end justify-between pb-5 border-b border-primary/20 gap-4">
      <div>
        <span class="text-xs font-bold uppercase tracking-[0.25em] text-secondary">{{ t('news.section_tag') }}</span>
        <h1 class="text-4xl sm:text-6xl font-heading text-primary mt-1 text-gritty pb-2">
          {{ t('news.page_title') }}
        </h1>
        <p class="text-sm sm:text-base text-base-content/75 max-w-2xl mt-2">
          {{ t('news.desc') }}
        </p>
      </div>
      <NuxtLink :to="localePath('/')" class="btn btn-outline btn-sm rounded-full font-bold self-start md:self-auto">
        ← {{ t('news.back_home') }}
      </NuxtLink>
    </div>

    <!-- Error State -->
    <div v-if="newsError" class="stage-card p-8 rounded-3xl text-center max-w-xl mx-auto border border-error/30 text-sm text-error">
      {{ t('news.load_error') }}
    </div>

    <!-- Empty State -->
    <div v-else-if="posts.length === 0" class="stage-card p-12 rounded-3xl text-center max-w-xl mx-auto space-y-3 border border-primary/20">
      <span class="text-5xl block">📰</span>
      <h2 class="text-2xl font-heading text-primary">{{ t('news.empty_title') }}</h2>
      <p class="text-sm text-base-content/70">{{ t('news.empty_desc') }}</p>
    </div>

    <!-- News Articles List -->
    <div v-else class="space-y-8">
      <!-- Featured Latest Article -->
      <article
        v-if="posts[0]"
        :id="`post-${posts[0].id}`"
        class="stage-card rounded-3xl border border-primary/35 shadow-2xl overflow-hidden grid lg:grid-cols-[1.05fr_1fr]"
      >
        <div class="relative bg-base-300/70 aspect-[16/10] lg:aspect-auto lg:min-h-[340px] flex items-center justify-center border-b lg:border-b-0 lg:border-r border-primary/20">
          <NuxtImg
            v-if="posts[0].coverImageUrl"
            :src="posts[0].coverImageUrl"
            :alt="getNewsTitle(posts[0], locale)"
            sizes="xs:100vw sm:640px lg:660px"
            class="w-full h-full max-h-[420px] lg:max-h-none object-cover"
          />
          <div v-else class="flex flex-col items-center justify-center p-10 text-center">
            <span class="text-6xl mb-3">📰</span>
            <span class="text-xs font-mono uppercase tracking-[0.25em] text-primary/70 font-bold">Det 7:e Gunget</span>
          </div>
        </div>
        <div class="p-6 sm:p-10 space-y-4 flex flex-col justify-center">
          <div class="flex flex-wrap items-center gap-2 text-xs font-mono">
            <span class="badge badge-primary badge-sm font-bold uppercase">{{ t('news.latest_badge') }}</span>
            <span v-if="posts[0].publishedAt" class="text-base-content/65">📅 {{ formatNewsDate(posts[0].publishedAt, locale, 'long') }}</span>
          </div>
          <h2 class="text-2xl sm:text-4xl font-heading font-bold text-primary leading-tight">
            {{ getNewsTitle(posts[0], locale) }}
          </h2>
          <div class="text-sm sm:text-base text-base-content/85 leading-relaxed whitespace-pre-line">
            {{ getNewsBody(posts[0], locale) }}
          </div>
        </div>
      </article>

      <!-- Older Posts Grid -->
      <div v-if="posts.length > 1" class="grid md:grid-cols-2 gap-6">
        <article
          v-for="post in posts.slice(1)"
          :id="`post-${post.id}`"
          :key="post.id"
          class="stage-card rounded-2xl border border-primary/20 shadow-lg overflow-hidden flex flex-col"
        >
          <div v-if="post.coverImageUrl" class="aspect-[16/9] bg-base-300/60 overflow-hidden border-b border-primary/15">
            <NuxtImg
              :src="post.coverImageUrl"
              :alt="getNewsTitle(post, locale)"
              sizes="xs:100vw sm:640px lg:600px"
              loading="lazy"
              class="w-full h-full object-cover"
            />
          </div>
          <div class="p-6 space-y-3 flex-1 flex flex-col">
            <div v-if="post.publishedAt" class="text-xs font-mono text-base-content/60">
              📅 {{ formatNewsDate(post.publishedAt, locale, 'long') }}
            </div>
            <h2 class="text-xl sm:text-2xl font-heading font-bold text-primary leading-snug">
              {{ getNewsTitle(post, locale) }}
            </h2>
            <p class="text-sm text-base-content/80 leading-relaxed whitespace-pre-line flex-1">
              {{ getNewsBody(post, locale) }}
            </p>
          </div>
        </article>
      </div>
    </div>
  </div>
</template>
