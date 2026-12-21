<script setup lang="ts">
import {
  formatYouTubeCount,
  formatYouTubeMetricLabel,
  hasAnyYouTubeStats,
  isValidStatNumber,
} from '~/utils/youtubeStats'

const props = withDefaults(
  defineProps<{
    viewCount?: number | null
    likeCount?: number | null
    commentCount?: number | null
    showAttribution?: boolean
    size?: 'sm' | 'md'
  }>(),
  {
    viewCount: null,
    likeCount: null,
    commentCount: null,
    showAttribution: false,
    size: 'sm',
  },
)

const { t, locale } = useI18n()

const hasStats = computed(() =>
  hasAnyYouTubeStats({
    youtubeViewCount: props.viewCount,
    youtubeLikeCount: props.likeCount,
    youtubeCommentCount: props.commentCount,
  }),
)

const formattedViews = computed(() => formatYouTubeCount(props.viewCount, locale.value))
const formattedLikes = computed(() => formatYouTubeCount(props.likeCount, locale.value))
const formattedComments = computed(() => formatYouTubeCount(props.commentCount, locale.value))

const viewsAriaLabel = computed(() =>
  isValidStatNumber(props.viewCount)
    ? `${formatYouTubeMetricLabel('views', props.viewCount, locale.value)} (${t('videos.stats_source')})`
    : undefined,
)
const likesAriaLabel = computed(() =>
  isValidStatNumber(props.likeCount)
    ? `${formatYouTubeMetricLabel('likes', props.likeCount, locale.value)} (${t('videos.stats_source')})`
    : undefined,
)
const commentsAriaLabel = computed(() =>
  isValidStatNumber(props.commentCount)
    ? `${formatYouTubeMetricLabel('comments', props.commentCount, locale.value)} (${t('videos.stats_source')})`
    : undefined,
)

const textSizeClass = computed(() => (props.size === 'md' ? 'text-xs' : 'text-[11px]'))
const iconSizeClass = computed(() => (props.size === 'md' ? 'w-4 h-4' : 'w-3.5 h-3.5'))
</script>

<template>
  <div
    v-if="hasStats"
    class="flex flex-wrap items-center gap-x-3.5 gap-y-1 font-mono tabular-nums text-base-content/75 select-none"
    :class="textSizeClass"
    data-testid="video-stats-row"
  >
    <!-- Views -->
    <span
      v-if="formattedViews !== null"
      class="tooltip tooltip-top inline-flex items-center gap-1 cursor-default"
      :data-tip="`${t('videos.stats_views')} · ${t('videos.stats_source')}`"
      :aria-label="viewsAriaLabel"
      data-testid="video-stat-views"
    >
      <svg
        :class="iconSizeClass"
        class="text-primary/80 shrink-0"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
        <circle cx="12" cy="12" r="3" />
      </svg>
      <span>{{ formattedViews }}</span>
    </span>

    <!-- Likes -->
    <span
      v-if="formattedLikes !== null"
      class="tooltip tooltip-top inline-flex items-center gap-1 cursor-default"
      :data-tip="`${t('videos.stats_likes')} · ${t('videos.stats_source')}`"
      :aria-label="likesAriaLabel"
      data-testid="video-stat-likes"
    >
      <svg
        :class="iconSizeClass"
        class="text-primary/80 shrink-0"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M7 10v12" />
        <path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
      </svg>
      <span>{{ formattedLikes }}</span>
    </span>

    <!-- Comments -->
    <span
      v-if="formattedComments !== null"
      class="tooltip tooltip-top inline-flex items-center gap-1 cursor-default"
      :data-tip="`${t('videos.stats_comments')} · ${t('videos.stats_source')}`"
      :aria-label="commentsAriaLabel"
      data-testid="video-stat-comments"
    >
      <svg
        :class="iconSizeClass"
        class="text-primary/80 shrink-0"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
      <span>{{ formattedComments }}</span>
    </span>

    <!-- Attribution note (explicitly shown in modal / expanded metadata) -->
    <span
      v-if="showAttribution"
      class="text-[10px] text-base-content/55 font-sans italic"
      data-testid="video-stats-attribution"
    >
      · {{ t('videos.stats_source') }}
    </span>
  </div>
</template>
