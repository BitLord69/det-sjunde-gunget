<script setup lang="ts">
import {
  buildSouvenirFilename,
  getSouvenirDisclaimer,
  renderSouvenirTicketToCanvas,
  type SouvenirTicketGig,
  type SouvenirTicketTheme,
} from '~/utils/souvenir-ticket-canvas'

const props = defineProps<{
  modelValue: boolean
  gig: SouvenirTicketGig | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
}>()

const { t, locale } = useI18n()
const localePath = useLocalePath()
const { trackPublicEvent } = usePublicAnalytics()
const { playSwitchTick } = useMechanicalSwitchSfx()

const dialogRef = ref<HTMLElement | null>(null)
const closeBtnRef = ref<HTMLButtonElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)

const selectedTheme = ref<SouvenirTicketTheme>('cream')
const includePoster = ref(true)
const isRendering = ref(false)
const renderError = ref<string | null>(null)
const shareFeedback = ref<string | null>(null)
const imageCache = new Map<string, HTMLImageElement>()

const isOpen = computed(() => props.modelValue && Boolean(props.gig))
const disclaimerText = computed(() => getSouvenirDisclaimer(locale.value))

const gigDeepLinkUrl = computed(() => {
  if (!props.gig) return 'https://www.sjundegunget.se/gigs'
  const path = localePath({ path: '/gigs', query: { gig: props.gig.id } })
  if (import.meta.client && window.location.origin) {
    return new URL(path, window.location.origin).toString()
  }
  return `https://www.sjundegunget.se${path}`
})

const canWebShareFiles = computed(() => {
  if (!import.meta.client) return false
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function'
})

const close = () => {
  emit('update:modelValue', false)
}

useModalFocusTrap(isOpen, dialogRef, {
  onClose: close,
  initialFocusRef: closeBtnRef,
})

let renderSeq = 0
const redraw = async () => {
  if (!import.meta.client || !isOpen.value || !props.gig || !canvasRef.value) return
  const seq = ++renderSeq
  isRendering.value = true
  renderError.value = null
  try {
    await renderSouvenirTicketToCanvas(canvasRef.value, {
      gig: props.gig,
      theme: selectedTheme.value,
      locale: locale.value,
      deepLinkUrl: gigDeepLinkUrl.value,
      includePoster: includePoster.value && Boolean(props.gig.posterUrl),
      imageCache,
    })
  } catch (err) {
    if (seq !== renderSeq) return
    console.warn('[SouvenirTicket] Render failed:', err)
    renderError.value = t('gigs.souvenir_render_error')
  } finally {
    if (seq === renderSeq) {
      isRendering.value = false
    }
  }
}

watch(
  [isOpen, () => props.gig?.id, selectedTheme, includePoster, locale],
  async ([open]) => {
    if (!open) return
    shareFeedback.value = null
    await nextTick()
    await redraw()
  },
  { immediate: true },
)

const selectTheme = (theme: SouvenirTicketTheme) => {
  if (selectedTheme.value === theme) return
  selectedTheme.value = theme
  playSwitchTick()
}

const exportPngBlob = async (): Promise<Blob | null> => {
  if (!canvasRef.value) return null
  return await new Promise((resolve) => {
    canvasRef.value?.toBlob((blob) => resolve(blob), 'image/png', 1.0)
  })
}

const downloadSouvenirPng = async () => {
  if (!props.gig || !canvasRef.value) return
  const blob = await exportPngBlob()
  if (!blob) return

  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = buildSouvenirFilename(props.gig, locale.value)
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => URL.revokeObjectURL(url), 1000)

  trackPublicEvent('gig_poster_view', {
    targetId: props.gig.id,
    targetLabel: `Souvenir: ${props.gig.venue}, ${props.gig.city}`,
  })
  shareFeedback.value = t('gigs.souvenir_downloaded')
}

const shareSouvenir = async () => {
  if (!props.gig || !canvasRef.value) return
  const blob = await exportPngBlob()
  if (!blob) return

  const filename = buildSouvenirFilename(props.gig, locale.value)
  const file = new File([blob], filename, { type: 'image/png' })
  const title = `Det 7:e Gunget @ ${props.gig.venue}`
  const text = `${title} — ${disclaimerText.value}`

  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title, text, url: gigDeepLinkUrl.value })
      shareFeedback.value = t('gigs.souvenir_shared')
      return
    }
    if (typeof navigator.share === 'function') {
      await navigator.share({ title, text, url: gigDeepLinkUrl.value })
      shareFeedback.value = t('gigs.souvenir_shared')
      return
    }
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') return
  }

  // Fallback to PNG download if native share unavailable or unsupported
  await downloadSouvenirPng()
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="isOpen && gig"
      ref="dialogRef"
      role="dialog"
      aria-modal="true"
      :aria-label="`${t('gigs.souvenir_modal_title')} — ${gig.venue}`"
      tabindex="-1"
      class="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex items-center justify-center p-3 sm:p-6"
      data-testid="gig-souvenir-modal"
      @click.self="close"
    >
      <div class="stage-card rounded-3xl border-2 border-primary/45 shadow-2xl max-w-4xl w-full bg-base-100 p-4 sm:p-6 space-y-4 max-h-[92vh] overflow-y-auto motion-safe:animate-[fadeIn_0.22s_ease-out]">
        <!-- Header -->
        <div class="flex items-start justify-between gap-3 border-b border-primary/20 pb-3">
          <div class="min-w-0">
            <h2 class="font-heading text-lg sm:text-xl font-bold text-primary flex items-center gap-2">
              <span aria-hidden="true">🎟️</span>
              <span class="truncate">{{ t('gigs.souvenir_modal_title') }} — {{ gig.venue }}</span>
            </h2>
            <p class="text-xs font-mono font-bold text-secondary mt-0.5" data-testid="souvenir-disclaimer-text">
              {{ disclaimerText }}
            </p>
          </div>
          <button
            ref="closeBtnRef"
            type="button"
            class="btn btn-ghost btn-sm btn-circle text-lg hover:bg-primary/20 shrink-0 cursor-pointer"
            :aria-label="t('news.close')"
            @click="close"
          >
            ✕
          </button>
        </div>

        <!-- Theme Switcher (Approved Style A + Style B) & Optional Poster Toggle -->
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="join gunget-join" role="group" :aria-label="t('gigs.souvenir_theme_label')">
            <button
              type="button"
              class="join-item gunget-join-btn px-3.5 py-1.5 text-xs"
              :class="selectedTheme === 'cream' ? 'gunget-join-active' : ''"
              :aria-pressed="selectedTheme === 'cream'"
              data-testid="souvenir-theme-cream"
              @click="selectTheme('cream')"
            >
              📜 {{ t('gigs.souvenir_theme_cream') }}
            </button>
            <button
              type="button"
              class="join-item gunget-join-btn px-3.5 py-1.5 text-xs"
              :class="selectedTheme === 'midnight' ? 'gunget-join-active' : ''"
              :aria-pressed="selectedTheme === 'midnight'"
              data-testid="souvenir-theme-midnight"
              @click="selectTheme('midnight')"
            >
              🌙 {{ t('gigs.souvenir_theme_midnight') }}
            </button>
          </div>

          <label
            v-if="gig.posterUrl"
            class="inline-flex items-center gap-2 text-xs font-medium cursor-pointer"
          >
            <input v-model="includePoster" type="checkbox" class="checkbox checkbox-xs checkbox-primary">
            <span>{{ t('gigs.souvenir_include_poster') }}</span>
          </label>
        </div>

        <!-- High-Resolution Live Canvas Preview -->
        <div class="relative rounded-2xl bg-base-300/60 border border-primary/20 p-2 sm:p-3 flex items-center justify-center">
          <canvas
            ref="canvasRef"
            class="w-full h-auto rounded-xl shadow-xl block"
            :aria-label="`${t('gigs.souvenir_modal_title')}: ${gig.venue}, ${gig.city} — ${disclaimerText}`"
            data-testid="souvenir-ticket-canvas"
          />
          <div
            v-if="isRendering"
            class="absolute inset-0 bg-base-100/50 rounded-2xl flex items-center justify-center"
          >
            <span class="loading loading-spinner loading-md text-primary" />
          </div>
        </div>

        <div v-if="renderError" class="alert alert-warning text-xs py-2">
          <span>⚠️ {{ renderError }}</span>
        </div>

        <!-- Actions: Download PNG + Native Web Share -->
        <div class="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-1">
          <p class="text-[11px] font-mono text-base-content/65">
            {{ t('gigs.souvenir_resolution_hint') }}
          </p>
          <div class="flex flex-wrap items-center gap-2">
            <button
              type="button"
              class="btn btn-primary btn-sm rounded-full font-bold px-5 cursor-pointer flex-1 sm:flex-initial"
              :disabled="isRendering"
              data-testid="souvenir-download-btn"
              @click="downloadSouvenirPng"
            >
              ⬇ {{ t('gigs.souvenir_download_png') }}
            </button>
            <button
              v-if="canWebShareFiles"
              type="button"
              class="btn btn-outline btn-secondary btn-sm rounded-full font-bold px-4 cursor-pointer flex-1 sm:flex-initial"
              :disabled="isRendering"
              data-testid="souvenir-share-btn"
              @click="shareSouvenir"
            >
              📤 {{ t('gigs.souvenir_share') }}
            </button>
          </div>
        </div>

        <p v-if="shareFeedback" role="status" class="text-xs font-mono text-accent text-right">
          ✓ {{ shareFeedback }}
        </p>
      </div>
    </div>
  </Teleport>
</template>
