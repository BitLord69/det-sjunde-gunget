import { expect, test } from '@playwright/test'

test('Gallery conflict keeps the caption and requires review of the replaced image', async ({ page }) => {
  const versions = ['2026-12-19T10:00:00.000Z', '2026-12-19T10:00:00.001Z']
  const saves: Record<string, unknown>[] = []
  await page.route('**/api/gallery*', route => route.fulfill({ json: [{
    id: 'gallery-review', mediaUrl: saves.length ? '/new.jpg' : '/old.jpg',
    mediaType: 'image', captionSv: 'Original', updatedAt: versions[saves.length ? 1 : 0],
  }] }))
  await page.route('**/api/admin/gallery', async (route) => {
    saves.push(route.request().postDataJSON())
    await route.fulfill({ status: saves.length === 1 ? 409 : 200, json: { success: saves.length > 1 } })
  })
  await page.goto('/admin/gallery')
  await page.getByRole('button', { name: 'Redigera', exact: true }).first().click()
  const caption = page.getByPlaceholder(/Hela gänget samlat/)
  await expect(caption).toHaveValue('Original')
  await caption.fill('Utkast')
  const save = page.getByRole('button', { name: 'Spara bild' })
  await save.click()
  await expect(page.getByAltText('Aktuell bild')).toHaveAttribute('src', '/new.jpg')
  await page.getByText('Behåll övriga ändringar').click()
  await expect(caption).toHaveValue('Utkast')
  expect(saves).toHaveLength(1)
  expect(saves[0]?.expectedUpdatedAt).toBe(versions[0])
  await save.click()
  await expect.poll(() => saves[1]).toMatchObject({
    expectedUpdatedAt: versions[1], mediaUrl: '/new.jpg', captionSv: 'Utkast',
  })
})

test('Quick frame changes use the displayed gallery version', async ({ page }) => {
  const item = { id: 'framed', mediaUrl: '/photo.jpg', category: 'photo', updatedAt: '2026-12-19T10:00:00.000Z' }
  await page.route('**/api/gallery*', route => route.fulfill({ json: [item] }))
  await page.route('**/api/admin/gallery', route => route.fulfill({ json: { success: true } }))
  await page.goto('/admin/gallery')
  const request = page.waitForRequest('**/api/admin/gallery')
  await page.getByTitle('Ändra fastsättning / ramstil direkt').selectOption('pinned')
  expect((await request).postDataJSON()).toMatchObject({
    id: item.id, expectedUpdatedAt: item.updatedAt, frameStyle: 'pinned',
  })
})
