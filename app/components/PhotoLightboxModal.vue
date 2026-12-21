<script setup lang="ts">
import type { LinkedGigSummary } from '~/types'

export interface LightboxPhoto {
  id?: string
  mediaUrl: string
  altTextSv?: string | null
  altTextEn?: string | null
  captionSv?: string | null
  captionEn?: string | null
  linkedGigs?: LinkedGigSummary[]
}

const props = defineProps<{
  modelValue: LightboxPhoto | null
  photos?: LightboxPhoto[]
  hideGigLinks?: boolean
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: LightboxPhoto | null): void
}>()

const { t, locale } = useI18n()
const localePath = useLocalePath()

const photoList = computed(() => props.photos || [])
const currentIndex = computed(() => {
  if (!props.modelValue || photoList.value.length === 0) return -1
  if (props.modelValue.id) {
    const byId = photoList.value.findIndex((p) => p.id === props.modelValue?.id)
    if (byId >= 0) return byId
  }
  return photoList.value.findIndex((p) => p.mediaUrl === props.modelValue?.mediaUrl)
})
const canNavigate = computed(() => photoList.value.length > 1 && currentIndex.value >= 0)

const close = () => {
  emit('update:modelValue', null)
}

const prev = () => {
  if (!canNavigate.value) return
  const nextIdx = (currentIndex.value - 1 + photoList.value.length) % photoList.value.length
  emit('update:modelValue', photoList.value[nextIdx] || null)
}

const next = () => {
  if (!canNavigate.value) return
  const nextIdx = (currentIndex.value + 1) % photoList.value.length
  emit('update:modelValue', photoList.value[nextIdx] || null)
}

const dialogRef = ref<HTMLElement | null>(null)
const closeButtonRef = ref<HTMLButtonElement | null>(null)
const isModalOpen = computed(() => Boolean(props.modelValue))

useModalFocusTrap(isModalOpen, dialogRef, {
  onClose: close,
  initialFocusRef: closeButtonRef,
  onKeydown: (e) => {
    if (e.key === 'ArrowLeft') prev()
    else if (e.key === 'ArrowRight') next()
  },
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="modelValue"
      ref="dialogRef"
      role="dialog"
      aria-modal="true"
      :aria-label="(locale === 'en' && modelValue.captionEn ? modelValue.captionEn : modelValue.captionSv) || (locale === 'en' && modelValue.altTextEn ? modelValue.altTextEn : modelValue.altTextSv) || t('news.close')"
      tabindex="-1"
      class="fixed inset-0 z-50 bg-neutral/90 backdrop-blur-md flex items-center justify-center p-4"
      @click="close"
    >
      <div class="relative max-w-4xl w-full max-h-[90vh] flex flex-col items-center space-y-3" @click.stop>
        <div class="relative flex items-center justify-center w-full">
          <div v-if="canNavigate" class="absolute inset-y-0 left-1 sm:left-2 flex items-center pointer-events-none z-10">
            <button
              type="button"
              class="btn btn-circle btn-sm sm:btn-md no-animation bg-neutral/85 hover:bg-primary hover:text-neutral border border-primary/40 text-primary shadow-xl cursor-pointer pointer-events-auto"
              :aria-label="t('news.prev_photo')"
              @click.stop="prev"
            >
              ‹
            </button>
          </div>

          <NuxtImg
            :src="modelValue.mediaUrl"
            :provider="resolveNuxtImgProvider(modelValue.mediaUrl)"
            :alt="(locale === 'en' && modelValue.altTextEn ? modelValue.altTextEn : modelValue.altTextSv) || ''"
            class="max-h-[75vh] max-w-full w-auto object-contain rounded-xl shadow-2xl border border-primary/30"
          />

          <div v-if="canNavigate" class="absolute inset-y-0 right-1 sm:right-2 flex items-center pointer-events-none z-10">
            <button
              type="button"
              class="btn btn-circle btn-sm sm:btn-md no-animation bg-neutral/85 hover:bg-primary hover:text-neutral border border-primary/40 text-primary shadow-xl cursor-pointer pointer-events-auto"
              :aria-label="t('news.next_photo')"
              @click.stop="next"
            >
              ›
            </button>
          </div>
        </div>

        <div class="flex flex-col items-center gap-2">
          <p
            v-if="modelValue.captionSv || modelValue.captionEn"
            class="text-sm font-bold text-primary text-center"
          >
            {{ locale === 'en' && modelValue.captionEn ? modelValue.captionEn : modelValue.captionSv }}
          </p>
          <div
            v-if="!hideGigLinks && modelValue.linkedGigs && modelValue.linkedGigs.length > 0"
            class="flex flex-wrap items-center justify-center gap-1.5"
            data-testid="lightbox-linked-gigs"
          >
            <NuxtLink
              v-for="gig in modelValue.linkedGigs"
              :key="gig.id"
              :to="localePath({ path: '/gigs', query: { gig: gig.id } })"
              class="badge badge-outline badge-primary gap-1.5 py-2.5 px-3 text-xs font-mono hover:bg-primary hover:text-primary-content transition-colors"
              @click="close"
            >
              <span>🎸</span>
              <span>{{ gig.venue }} ({{ formatCalendarIsoDate(gig.date) }})</span>
              <span aria-hidden="true">→</span>
            </NuxtLink>
          </div>
          <div class="flex items-center gap-3">
            <span v-if="canNavigate" class="text-xs font-mono text-neutral-content/75">
              {{ currentIndex + 1 }} / {{ photoList.length }}
            </span>
            <button
              ref="closeButtonRef"
              type="button"
              class="btn btn-sm btn-circle btn-primary no-animation font-bold text-xs cursor-pointer"
              :aria-label="t('news.close')"
              @click="close"
            >
              ✕
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>
