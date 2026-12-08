<script setup lang="ts">
import type { BandMember } from '~/types'

const { t } = useI18n()
const localePath = useLocalePath()

const { data: bandMembers } = await useFetch<BandMember[]>('/api/band', {
  default: () => [],
})
</script>

<template>
  <section id="band" class="mx-auto max-w-7xl px-6 lg:px-10 scroll-mt-24">
    <SectionHeader
      :tag="t('band.section_tag')"
      :title="t('band.title')"
      :description="t('band.desc')"
      :cta-label="t('band.all_band')"
      :cta-to="localePath('/about')"
    />

    <!-- Band Member Cards Grid -->
    <div class="grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
      <BandMemberCard
        v-for="member in bandMembers"
        :key="member.id"
        :member="member"
      />
    </div>
  </section>
</template>
