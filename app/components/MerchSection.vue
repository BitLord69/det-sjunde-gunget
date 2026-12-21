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

    <!-- Dynamic Single-Row Grid of Products (Always exactly 1 row on desktop/tablet) -->
    <div class="grid grid-cols-2 sm:grid-flow-col sm:auto-cols-fr gap-3.5 lg:gap-4 w-full overflow-hidden">
      <div
        v-for="item in displayedProducts"
        :key="item.id"
        class="stage-card rounded-xl border border-primary/20 flex flex-col justify-between group transition-all duration-300 hover:-translate-y-1 hover:border-primary/50 shadow-lg"
      >
        <!-- Product Photo from Spreadshop CDN with Direct Deep Link (anchor is the .hover-3d root so all 9 zones are clickable) -->
        <Hover3DCard
          :href="item.url"
          target="_blank"
          rel="noopener noreferrer"
          :aria-label="locale === 'en' ? `${item.typeEn} — ${item.price} (Spreadshop)` : `${item.typeSv} — ${item.price} (Spreadshop)`"
          class="cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
          inner-class="relative overflow-hidden rounded-t-xl aspect-square bg-[#1a1614] flex items-center justify-center p-2"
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
          <div class="absolute bottom-2 right-2 bg-black/85 backdrop-blur-sm text-primary font-mono font-bold text-[11px] px-2 py-0.5 rounded border border-primary/30 shadow">
            {{ item.price }}
          </div>
        </Hover3DCard>

        <!-- Product Info & Direct Shop Button -->
        <div class="p-2.5 sm:p-3 rounded-b-xl flex items-center justify-between gap-1.5 border-t border-primary/10 bg-base-200/40">
          <div class="truncate pr-0.5 min-w-0">
            <span
              v-if="item.categorySv"
              class="block text-[8px] sm:text-[9px] font-mono font-bold uppercase tracking-wider text-secondary/90 mb-0.5 truncate"
            >
              {{ locale === 'en' ? item.categoryEn : item.categorySv }}
            </span>
            <h3 class="font-heading text-xs sm:text-sm text-primary font-bold truncate" :title="locale === 'en' ? item.typeEn : item.typeSv">
              {{ locale === 'en' ? item.typeEn : item.typeSv }}
            </h3>
            <span class="text-[9px] text-base-content/60 block font-mono truncate">Spreadshop</span>
          </div>

          <a
            :href="item.url"
            target="_blank"
            rel="noopener noreferrer"
            class="tooltip tooltip-left group btn btn-xs btn-primary font-bold rounded-full px-3 shrink-0 text-[11px] inline-flex items-center gap-1"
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
