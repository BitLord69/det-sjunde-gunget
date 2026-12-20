import { test, expect } from '@playwright/test'

test('Mediebibliotek preserves selection, distinguishes failed usage and restores mobile focus', async ({ page }) => {
  const files = ['Första bilden', 'Andra bilden'].map((name, i) => ({
    name, id: 'med-' + i, type: 'image', contentType: 'image/jpeg', createdAt: '2026-12-19T00:00:00Z',
    verificationStatus: 'VERIFIED', ownershipConfirmed: true, indexedReferenceCount: 0, previewUrl: null,
  }))
  const writes: string[] = []
  let fail = true
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  let started!: () => void
  const firstUsage = new Promise<void>((resolve) => { started = resolve })
  await page.route(/\/api\/admin\/media\/assets(?:[/?]|$)/, async (route) => {
    const req = route.request()
    if (req.method() !== 'GET') writes.push(req.method())
    const path = new URL(req.url()).pathname
    if (path.endsWith('/assets')) return route.fulfill({ json: { items: files, hasMore: false } })
    const file = files.find(item => path.includes(item.id))!
    if (!path.endsWith('/usage')) return route.fulfill({ json: file })
    if (file.id === 'med-0') {
      started()
      await held
    } else if (fail) {
      fail = false
      return route.fulfill({ status: 503, json: {} })
    }
    await route.fulfill({ json: {
      id: file.id, locations: [], counts: { verifiedFields: 0, missing: 0, stale: 0, unverified: 0 },
      needsReview: false, separateBinaryDuplicateAssetIds: [],
    } })
  })
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.goto('/admin/media')
  const second = page.getByRole('button', { name: /Andra bilden/ })
  await expect(second).toContainText('Utan registerträff')
  await firstUsage
  await second.click()
  release()
  const details = page.locator('#media-detail')
  await expect(details).toContainText('Användningen kunde inte kontrolleras')
  await expect(details).not.toContainText('Ingen användning hittad')
  await details.getByRole('button', { name: 'Försök igen' }).click()
  await expect(details).toContainText('Ingen användning hittad')
  await expect(details.getByRole('heading', { level: 2 })).toHaveText('Andra bilden')
  await page.setViewportSize({ width: 390, height: 844 })
  await second.press('Enter')
  const back = page.getByRole('button', { name: 'Alla filer' })
  await expect(back).toBeFocused()
  await expect(details).toContainText('Andra bilden')
  await back.click()
  await expect(second).toBeFocused()
  expect(writes).toEqual([])
})
