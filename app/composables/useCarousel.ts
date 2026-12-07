import type { ComputedRef, Ref } from 'vue'

export function useCarousel<T>(items: Ref<T[]> | ComputedRef<T[]>) {
  const activeIndex = ref(0)

  watch(items, (list) => {
    if (activeIndex.value >= list.length) {
      activeIndex.value = 0
    }
  })

  const currentItem = computed<T | null>(() => items.value[activeIndex.value] ?? null)

  const prev = () => {
    if (items.value.length <= 1) return
    activeIndex.value = (activeIndex.value - 1 + items.value.length) % items.value.length
  }

  const next = () => {
    if (items.value.length <= 1) return
    activeIndex.value = (activeIndex.value + 1) % items.value.length
  }

  const swipeStartX = ref<number | null>(null)
  const swipeStartY = ref<number | null>(null)

  const onTouchStart = (e: TouchEvent) => {
    const touch = e.changedTouches[0]
    if (!touch) return
    swipeStartX.value = touch.clientX
    swipeStartY.value = touch.clientY
  }

  const onTouchEnd = (e: TouchEvent) => {
    const touch = e.changedTouches[0]
    if (!touch || swipeStartX.value === null || swipeStartY.value === null) return
    const dx = touch.clientX - swipeStartX.value
    const dy = touch.clientY - swipeStartY.value
    swipeStartX.value = null
    swipeStartY.value = null
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) {
      if (dx < 0) next()
      else prev()
    }
  }

  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return
    swipeStartX.value = e.clientX
    swipeStartY.value = e.clientY
  }

  const onPointerUp = (e: PointerEvent) => {
    if (e.pointerType === 'touch' || swipeStartX.value === null || swipeStartY.value === null) return
    const dx = e.clientX - swipeStartX.value
    const dy = e.clientY - swipeStartY.value
    swipeStartX.value = null
    swipeStartY.value = null
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy)) {
      if (dx < 0) next()
      else prev()
    }
  }

  return {
    activeIndex,
    currentItem,
    prev,
    next,
    onTouchStart,
    onTouchEnd,
    onPointerDown,
    onPointerUp,
  }
}
