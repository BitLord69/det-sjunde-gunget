export function useMediaEditVersion<T extends { id: string; updatedAt: Date }>(
  form: Record<string, unknown>, url: string, imageKey: keyof T, reopen: (row: T) => void,
) {
  const version = ref<string>()
  const conflict = ref(false)
  const latest = shallowRef<T>()
  const pending = ref(false)
  const { showToast } = useAdminToast()
  let initial: Record<string, unknown> = {}
  let sequence = 0

  function capture(row?: T) {
    sequence++
    version.value = row ? new Date(row.updatedAt).toISOString() : undefined
    initial = { ...form }
    conflict.value = false
    pending.value = false
    latest.value = undefined
  }

  async function refreshConflict() {
    const active = sequence
    pending.value = true
    try {
      const rows = await $fetch<T[]>(url, { cache: 'no-store', query: { refresh: Date.now() }, retry: 0 })
      if (sequence !== active) return
      latest.value = rows.find(row => row.id === form.id)
      if (!latest.value) showToast('Posten finns inte längre. Ditt utkast finns kvar.')
    } catch {
      if (sequence === active) showToast('Kunde inte hämta posten. Ditt utkast finns kvar.')
    } finally {
      if (sequence === active) pending.value = false
    }
  }

  async function handleConflict(err: unknown, originalVersion: string | undefined) {
    if ((err as { statusCode?: number })?.statusCode !== 409) return false
    if (version.value === originalVersion) {
      conflict.value = true
      await refreshConflict()
    }
    return true
  }

  function review(keepChanges: boolean) {
    if (!latest.value || latest.value.id !== form.id) return
    const changes = Object.entries(form).filter(([key, value]) =>
      key !== imageKey && key !== 'postToSocials' && key !== 'epkResolution' && initial[key] !== value,
    )
    reopen(latest.value)
    if (keepChanges) Object.assign(form, Object.fromEntries(changes))
    showToast('Aktuell bild inläst. Kontrollera uppgifterna innan du sparar.')
  }
  return { version, conflict, pending, latest, handleConflict, capture, review, refreshConflict }
}
