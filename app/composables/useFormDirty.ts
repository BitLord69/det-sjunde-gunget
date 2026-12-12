/**
 * Tracks whether a reactive admin form has actual unsaved changes
 * compared to the snapshot captured when the form was opened.
 */
export function useFormDirty<T>(
  source: () => T,
  isOpen: Ref<boolean> | ComputedRef<boolean>,
) {
  const initialSnapshot = ref('')

  const markClean = () => {
    initialSnapshot.value = JSON.stringify(source())
  }

  const isDirty = computed(() => {
    if (!isOpen.value) return false
    return JSON.stringify(source()) !== initialSnapshot.value
  })

  return {
    isDirty,
    markClean,
  }
}
