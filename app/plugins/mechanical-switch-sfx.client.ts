export default defineNuxtPlugin(() => {
  if (!import.meta.client) return

  const { playSwitchTick } = useMechanicalSwitchSfx()

  document.addEventListener(
    'click',
    (event) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (target.closest('.gunget-join-btn')) {
        playSwitchTick()
      }
    },
    { passive: true },
  )
})
