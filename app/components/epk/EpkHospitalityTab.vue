<script setup lang="ts">
const { t } = useI18n()
</script>

<template>
  <div class="space-y-10 print:hidden">
    <div class="bg-base-100/50 p-6 sm:p-7 rounded-2xl border border-primary/20 space-y-6">
      <div class="border-b border-primary/20 pb-4">
        <span class="text-xs uppercase font-bold text-secondary tracking-widest block font-mono">HOSPITALITY & LOGE</span>
        <h2 class="font-heading text-2xl sm:text-3xl text-primary font-bold">{{ t('epk.hospitality_title') }}</h2>
        <p class="text-sm text-base-content/80 mt-2 max-w-2xl leading-relaxed">
          {{ t('epk.hospitality_intro') }}
        </p>
      </div>

      <div class="grid sm:grid-cols-2 gap-6">
        <!-- Food & Coffee -->
        <div class="p-5 rounded-xl bg-base-100/70 border border-primary/15 space-y-2">
          <div class="flex items-center gap-2 text-primary font-heading font-bold text-lg">
            <span>☕</span>
            <h4>{{ t('epk.hosp_food_title') }}</h4>
          </div>
          <p class="text-xs sm:text-sm text-base-content/85 leading-relaxed">
            {{ t('epk.hosp_food_desc') }}
          </p>
        </div>

        <!-- Drinks in Green Room -->
        <div class="p-5 rounded-xl bg-base-100/70 border border-primary/15 space-y-2">
          <div class="flex items-center gap-2 text-primary font-heading font-bold text-lg">
            <span>🍺</span>
            <h4>{{ t('epk.hosp_drinks_title') }}</h4>
          </div>
          <p class="text-xs sm:text-sm text-base-content/85 leading-relaxed">
            {{ t('epk.hosp_drinks_desc') }}
          </p>
        </div>

        <!-- Dressing Room -->
        <div class="p-5 rounded-xl bg-base-100/70 border border-primary/15 space-y-2">
          <div class="flex items-center gap-2 text-primary font-heading font-bold text-lg">
            <span>🛋️</span>
            <h4>{{ t('epk.hosp_room_title') }}</h4>
          </div>
          <p class="text-xs sm:text-sm text-base-content/85 leading-relaxed">
            {{ t('epk.hosp_room_desc') }}
          </p>
        </div>

        <!-- Schedule & Soundcheck -->
        <div class="p-5 rounded-xl bg-base-100/70 border border-primary/15 space-y-2">
          <div class="flex items-center gap-2 text-primary font-heading font-bold text-lg">
            <span>⏱️</span>
            <h4>{{ t('epk.hosp_arrival_title') }}</h4>
          </div>
          <p class="text-xs sm:text-sm text-base-content/85 leading-relaxed">
            {{ t('epk.hosp_arrival_desc') }}
          </p>
        </div>
      </div>
    </div>
  </div>
</template>
