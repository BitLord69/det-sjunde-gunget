import { createAdminPwa } from '../utils/admin-pwa'

export default defineNuxtPlugin((nuxtApp) => {
  let registered = false
  const register = async () => {
    const path = window.location.pathname
    if (registered || !(path === '/admin' || path.startsWith('/admin/')) || !('serviceWorker' in navigator)) return
    registered = true
    try {
      await navigator.serviceWorker.register('/admin-sw.js', { scope: '/admin' })
    } catch {
      registered = false
    }
  }
  void register()
  nuxtApp.hook('page:finish', () => { void register() })
  return { provide: { adminPwa: createAdminPwa(window) } }
})
