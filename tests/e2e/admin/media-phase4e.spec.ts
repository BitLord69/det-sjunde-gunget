import { test, expect } from '@playwright/test'

test('4E mobile confirmation is explicit and never automatically retried after a lost response', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const image = '/media/brand/Logotyp_mini.webp'
  const files = ['Original', 'Ersättning'].map((name, i) => ({
    name, id: 'med-' + i, type: 'image', contentType: 'image/webp', createdAt: '2026-12-19T00:00:00Z',
    verificationStatus: 'VERIFIED', ownershipConfirmed: true, indexedReferenceCount: 1, previewUrl: image,
  }))
  const choices = [
    { key: 'one', label: 'Bandfoto', field: 'media_url', publication: 'published', views: ['gallery', 'epk'] },
    { key: 'two', label: 'Senaste nytt', field: 'cover_image_url', publication: 'draft', views: ['cover_image_url'] },
  ]
  const attempts: unknown[] = []
  await page.route(/\/api\/admin\/media\//, async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path.endsWith('/assets')) return route.fulfill({ json: { items: files, hasMore: false } })
    if (path.endsWith('/usage')) {
      return route.fulfill({ json: {
        locations: [{ entityType: 'gallery_item', presentations: ['gallery', 'epk'] }],
        counts: { verifiedFields: 1 }, needsReview: false, separateBinaryDuplicateAssetIds: [],
      } })
    }
    if (path.endsWith('/preview')) return route.fulfill({ json: {
      source: files[0], target: files[1], revision: 'r', choices, blocked: 0,
      token: req.postDataJSON().keys ? 'approved' : null,
    } })
    if (path.endsWith('/apply')) {
      attempts.push(req.postDataJSON())
      return route.abort('failed')
    }
    return route.fulfill({ json: files[0] })
  })
  await page.goto('/admin/media')
  await page.getByRole('button', { name: /Original/ }).click()
  await page.getByRole('button', { name: /Byt bild/ }).click()
  const modal = page.getByRole('dialog')
  await modal.getByRole('button', { name: 'Ersättning' }).click()
  await expect(modal).toContainText('De ändras tillsammans')
  await modal.getByText('Byt på valda platser').click()
  await modal.getByText(/Senaste nytt/).click()
  await modal.getByRole('button', { name: /Förhandsgranska/ }).click()
  await expect(modal).toContainText('Utkast')
  expect(attempts).toHaveLength(0)
  await modal.getByRole('button', { name: /Bekräfta byte/ }).click()
  await expect(modal).toContainText('Bytet kan ha sparats')
  await modal.getByText('Hämta aktuella uppgifter').click()
  await expect(modal).toHaveCount(0)
  expect(attempts).toEqual([{ sourceId: 'med-0', targetId: 'med-1', revision: 'r', scope: 'selected', keys: ['two'], token: 'approved' }])
})
