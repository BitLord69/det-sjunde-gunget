<script setup lang="ts">
export interface PublicCategoryOption {
  id: string
  slug: string
  nameSv: string
  nameEn: string
}

const props = withDefaults(
  defineProps<{
    categories: PublicCategoryOption[]
    modelValue: string
    groupLabel: string
    showReset?: boolean
    allLabel?: string
    resetLabel?: string
    align?: 'center' | 'start'
  }>(),
  {
    showReset: false,
    allLabel: undefined,
    resetLabel: undefined,
    align: 'center',
  },
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'reset'): void
}>()

const { locale } = useI18n()

const resolvedAllLabel = computed(() => props.allLabel ?? (locale.value === 'en' ? 'All' : 'Alla'))
const resolvedResetLabel = computed(() => props.resetLabel ?? (locale.value === 'en' ? 'Clear filters' : 'Rensa filter'))
const getCategoryLabel = (cat: PublicCategoryOption) => (locale.value === 'en' ? cat.nameEn : cat.nameSv)
</script>

<template>
  <div
    v-if="categories.length > 0 || showReset"
    class="flex flex-wrap items-center gap-2.5 max-w-full"
    :class="align === 'center' ? 'justify-center' : 'justify-start'"
  >
    <div
      v-if="categories.length > 0"
      class="join gunget-join flex-wrap max-w-full text-xs font-bold gap-0.5"
      role="group"
      :aria-label="groupLabel"
    >
      <button
        type="button"
        class="join-item gunget-join-btn rounded-lg! px-3 py-1.5"
        :class="modelValue === 'all' ? 'gunget-join-active' : ''"
        :aria-pressed="modelValue === 'all'"
        @click="emit('update:modelValue', 'all')"
      >
        {{ resolvedAllLabel }}
      </button>
      <button
        v-for="cat in categories"
        :key="cat.id"
        type="button"
        class="join-item gunget-join-btn rounded-lg! px-3 py-1.5"
        :class="modelValue === cat.id ? 'gunget-join-active' : ''"
        :aria-pressed="modelValue === cat.id"
        @click="emit('update:modelValue', cat.id)"
      >
        {{ getCategoryLabel(cat) }}
      </button>
    </div>

    <button
      v-if="showReset"
      type="button"
      class="btn btn-xs rounded-full font-mono border border-dashed border-secondary/60 bg-secondary/10 text-primary hover:bg-secondary/20 hover:border-primary cursor-pointer"
      @click="emit('reset')"
    >
      ✕ {{ resolvedResetLabel }}
    </button>
  </div>
</template>
