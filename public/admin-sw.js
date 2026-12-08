// Minimal pass-through Service Worker for installable Admin PWA (online-only).
// Also cleans up any legacy offline-reader caches on activation.

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('gunget-admin-reader-')) {
        await caches.delete(key)
      }
    }
    await self.clients.claim()
  })())
})
