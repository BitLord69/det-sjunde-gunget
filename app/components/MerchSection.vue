<script setup lang="ts">
import type { MerchProduct } from '~/types'
const { locale } = useI18n()
const { trackPublicEvent } = usePublicAnalytics()

const { data: settingsData } = await useFetch<{ newsletterEnabled: boolean; landingSongCount: number; landingMerchCount: number }>('/api/settings', {
  key: 'public-site-settings',
  default: () => ({ newsletterEnabled: false, landingSongCount: 4, landingMerchCount: 4 }),
})

const { data: products } = await useFetch<MerchProduct[]>('/api/merch', {
  default: () => [],
})

const landingMerchCount = computed(() => {
  return Number(settingsData.value?.landingMerchCount) || 4
})

const selectedCategory = ref<string>('all')

const merchCategories = computed(() => {
  const seen = new Map<string, { sv: string; en: string }>()
  for (const p of products.value || []) {
    const sv = (p.categorySv || '').trim()
    if (sv && !seen.has(sv)) {
      seen.set(sv, { sv, en: (p.categoryEn || sv).trim() })
    }
  }
  return Array.from(seen.values())
})

const showCategoryFilter = computed(() =>
  (products.value?.length || 0) > landingMerchCount.value && merchCategories.value.length > 1,
)

const displayedProducts = computed(() => {
  const list = products.value || []
  const filtered = selectedCategory.value === 'all'
    ? list
    : list.filter((p) => (p.categorySv || '').trim() === selectedCategory.value)
  return filtered.slice(0, landingMerchCount.value)
})
</script>

<template>
  <section id="merch" class="mx-auto max-w-7xl px-6 lg:px-10 scroll-mt-24">
    <SectionHeader
      :tag="locale === 'en' ? '👕 Official Merch' : '👕 Officiell Band-Merch'"
      :title="locale === 'en' ? 'Geared for the Blues' : 'Kittad för bluesen'"
      :cta-label="locale === 'en' ? 'Visit shop' : 'Besök butiken'"
      cta-href="https://det-7e-gunget.myspreadshop.se"
      external
    >
      <template v-if="showCategoryFilter" #actions>
        <div class="flex flex-wrap items-center gap-1.5" role="group" :aria-label="locale === 'en' ? 'Product categories' : 'Produktkategorier'">
          <button
            type="button"
            class="btn btn-xs rounded-full font-bold cursor-pointer"
            :class="selectedCategory === 'all' ? 'btn-primary' : 'btn-outline border-primary/30 text-base-content/75'"
            :aria-pressed="selectedCategory === 'all'"
            @click="selectedCategory = 'all'"
          >
            {{ locale === 'en' ? 'All' : 'Alla' }}
          </button>
          <button
            v-for="cat in merchCategories"
            :key="cat.sv"
            type="button"
            class="btn btn-xs rounded-full font-bold cursor-pointer"
            :class="selectedCategory === cat.sv ? 'btn-primary' : 'btn-outline border-primary/30 text-base-content/75'"
            :aria-pressed="selectedCategory === cat.sv"
            @click="selectedCategory = cat.sv"
          >
            {{ locale === 'en' ? cat.en : cat.sv }}
          </button>
        </div>
      </template>
    </SectionHeader>

    <!-- Responsive Merch Grid: 1 horizontal card/row on phones, 2 cols on tablet, 1 compact row on desktop -->
    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-flow-col lg:auto-cols-fr gap-3.5 lg:gap-4 w-full">
      <div
        v-for="item in displayedProducts"
        :key="item.id"
        class="stage-card rounded-xl border border-primary/20 flex flex-row sm:flex-col justify-between group transition-all duration-300 hover:-translate-y-1 hover:border-primary/50 shadow-lg min-w-0"
      >
        <!-- Product Photo from Spreadshop CDN with Direct Deep Link (anchor is the .hover-3d root so all 9 zones are clickable) -->
        <div class="w-28 sm:w-full shrink-0">
          <Hover3DCard
            :href="item.url"
            target="_blank"
            rel="noopener noreferrer"
            :aria-label="locale === 'en' ? `${item.typeEn} — ${item.price} (Spreadshop)` : `${item.typeSv} — ${item.price} (Spreadshop)`"
            class="h-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
            inner-class="relative overflow-hidden rounded-l-xl sm:rounded-l-none sm:rounded-t-xl aspect-square h-full sm:h-auto bg-[#1a1614] flex items-center justify-center p-2"
            @click="trackPublicEvent('merch_click', { targetId: item.id, targetLabel: item.typeSv || item.name })"
          >
            <NuxtImg
              :src="item.image"
              :provider="resolveNuxtImgProvider(item.image)"
              :alt="locale === 'en' ? item.typeEn : item.typeSv"
              class="w-full h-full object-contain transition-transform duration-300 group-hover:scale-105"
              loading="lazy"
            />
            <!-- Price pill -->
            <div class="absolute bottom-1.5 right-1.5 sm:bottom-2 sm:right-2 bg-black/85 backdrop-blur-sm text-primary font-mono font-bold text-[11px] px-2 py-0.5 rounded border border-primary/30 shadow">
              {{ item.price }}
            </div>
          </Hover3DCard>
        </div>

        <!-- Product Info & Direct Shop Button -->
        <div class="flex-1 min-w-0 p-3 rounded-r-xl sm:rounded-r-none sm:rounded-b-xl grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-2.5 sm:gap-y-1 content-between sm:items-center border-l sm:border-l-0 sm:border-t border-primary/10 bg-base-200/40">
          <div class="col-span-2 sm:col-span-1 sm:col-start-1 sm:row-start-1 min-w-0">
            <span
              v-if="item.categorySv"
              class="block text-[10px] sm:text-[9px] font-mono font-bold uppercase tracking-wider text-secondary/90 mb-0.5 wrap-break-word"
            >
              {{ locale === 'en' ? item.categoryEn : item.categorySv }}
            </span>
            <h3 class="font-heading text-sm text-primary font-bold leading-snug wrap-break-word">
              {{ locale === 'en' ? item.typeEn : item.typeSv }}
            </h3>
          </div>

          <span class="col-start-1 row-start-2 self-center text-[11px] sm:text-[9px] text-base-content/65 block font-mono truncate">
            Spreadshop
          </span>

          <a
            :href="item.url"
            target="_blank"
            rel="noopener noreferrer"
            class="col-start-2 row-start-2 sm:row-start-1 sm:row-span-2 self-end sm:self-center justify-self-end tooltip tooltip-left group btn btn-sm sm:btn-xs btn-primary font-bold rounded-full px-3.5 sm:px-3 shrink-0 text-xs sm:text-[11px] inline-flex items-center gap-1"
            :data-tip="locale === 'en' ? 'Buy on Spreadshop' : 'Köp på Spreadshop'"
            @click="trackPublicEvent('merch_click', { targetId: item.id, targetLabel: item.typeSv || item.name })"
          >
            <span>{{ locale === 'en' ? 'Buy' : 'Köp' }}</span>
            <SectionArrow external />
          </a>
        </div>
      </div>
    </div>
  </section>
</template>
