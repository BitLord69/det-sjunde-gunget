import { createClient } from '@libsql/client'
import { test, expect } from '@playwright/test'
import {
  buildOwnedRunIds,
  verifyIsolatedFixtureBeforeMutation,
} from '../lib/disposableFixtureGuard.mjs'

async function seedOwnedAttentionRuns(verifiedFixture, ownedIds) {
  const client = createClient({ url: verifiedFixture.dbUrl })
  const now = Date.now()
  try {
    await client.execute({
      sql: 'INSERT INTO scheduled_job_runs (id, job_key, trigger, triggered_by, status, started_at, finished_at, duration_ms, summary_sv, error_code, error_message) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      args: [
        ownedIds.milestonesFailedId,
        'evaluate-milestones',
        'cron',
        null,
        'failed',
        now - 120_000,
        now - 119_000,
        1000,
        'Milstolpskontroll misslyckades i E2E-fixture.',
        'E2E_FAILED',
        'Simulerat fel för deterministiskt badge-test.',
      ],
    })
    await client.execute({
      sql: 'INSERT INTO scheduled_job_runs (id, job_key, trigger, triggered_by, status, started_at, finished_at, duration_ms, summary_sv, error_code, error_message) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      args: [
        ownedIds.discordUncertainId,
        'dispatch-reports',
        'cron',
        null,
        'uncertain',
        now - 60_000,
        now - 50_000,
        10_000,
        'Discord-utskick fick osäkert svar i E2E-fixture.',
        'DELIVERY_UNCERTAIN',
        'Tidsgräns vid väntan på Discord-svar.',
      ],
    })
  } finally {
    client.close()
  }
}

async function cleanupOwnedRuns(verifiedFixture, ownedIds) {
  if (!verifiedFixture?.verified || !ownedIds) return
  const client = createClient({ url: verifiedFixture.dbUrl })
  try {
    await client.execute({
      sql: 'DELETE FROM scheduled_job_runs WHERE id IN (?, ?)',
      args: [ownedIds.milestonesFailedId, ownedIds.discordUncertainId],
    })
  } finally {
    client.close()
  }
}

test.describe('Admin — Schemalagda jobb (/admin/jobs)', () => {
  let verifiedFixture: Awaited<ReturnType<typeof verifyIsolatedFixtureBeforeMutation>> | null = null
  let ownedIds: ReturnType<typeof buildOwnedRunIds> | null = null

  test.afterEach(async () => {
    await cleanupOwnedRuns(verifiedFixture, ownedIds)
    verifiedFixture = null
    ownedIds = null
  })

  test('verifierad isolering, badge-uppdatering, misslyckat reglage, fokusåterställning och Discord-bekräftelse (Jobs, Analytics, Settings)', async ({
    page,
    baseURL,
  }) => {
    // 0. Fail-closed verification BEFORE any seeding, cleanup, or write-capable request:
    //    Uses strictly read-only GET /api/band (SELECT-only) to confirm server-to-DB identity.
    verifiedFixture = await verifyIsolatedFixtureBeforeMutation({
      baseURL,
      fetchReadOnlyBand: async () => {
        const res = await page.request.get('/api/band')
        expect(res.status()).toBe(200)
        return (await res.json()) as Array<{ id?: string }>
      },
    })
    ownedIds = buildOwnedRunIds(verifiedFixture)
    await seedOwnedAttentionRuns(verifiedFixture, ownedIds)

    // 1. Desktop (1366x900)
    await page.setViewportSize({ width: 1366, height: 900 })
    await page.goto('/admin/jobs', { waitUntil: 'networkidle' })

    await expect(page.getByRole('heading', { name: 'Schemalagda jobb' })).toBeVisible()
    await expect(page.getByText('vercel.json • 04:00–08:00 UTC')).toBeVisible()
    await expect(page.getByText('05:00 vintertid / 06:00 sommartid')).toBeVisible()
    await expect(page.getByText('09:00 vintertid / 10:00 sommartid')).toBeVisible()
    await expect(page.locator('input[type="time"]')).toHaveCount(0)

    const desktopOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    )
    expect(desktopOverflow).toBe(true)

    const kpiAttention = page.locator('div.stage-card').filter({ hasText: 'Kräver tillsyn' })
    const initialAttention = Number((await kpiAttention.locator('p.font-heading').textContent())?.trim() || '0')
    expect(initialAttention).toBeGreaterThanOrEqual(2)

    const moreBtn = page.getByTestId('admin-nav-more-btn')
    await expect(moreBtn).toBeVisible()
    await expect(moreBtn.locator('.badge')).toHaveText(String(initialAttention))

    // 2. Discord-bekräftelsedialog på /admin/jobs: fokusstyrning, Tab-fälla, Escape-återställning och 0 POST vid avbryt
    let jobsDiscordPosts = 0
    await page.route('**/api/admin/jobs/dispatch-reports/run', async (route) => {
      jobsDiscordPosts++
      await route.abort()
    })

    const discordCard = page.locator('article').filter({ hasText: 'Discord-statistikrapport' })
    const discordRunBtn = discordCard.getByRole('button', { name: /Kör nu/i })
    await discordRunBtn.focus()
    await discordRunBtn.click()

    const confirmDialog = page.getByRole('dialog', { name: /Bekräfta manuellt Discord-utskick/i })
    await expect(confirmDialog).toBeVisible()
    await expect(confirmDialog).toContainText('Osäker leverans')
    await expect(confirmDialog).toContainText('kringgår medvetet det schemalagda dubblettskyddet')

    const cancelBtn = confirmDialog.getByRole('button', { name: 'Avbryt' })
    const confirmBtn = confirmDialog.getByRole('button', { name: 'Ja, skicka till Discord nu' })
    await expect(cancelBtn).toBeFocused()

    await page.keyboard.press('Tab')
    await expect(confirmBtn).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(cancelBtn).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(confirmBtn).toBeFocused()

    await page.keyboard.press('Escape')
    await expect(confirmDialog).toBeHidden()
    await expect(discordRunBtn).toBeFocused()
    expect(jobsDiscordPosts).toBe(0)
    await page.unroute('**/api/admin/jobs/dispatch-reports/run')

    // 3. Misslyckat reglageanrop återställer kryssrutan (ingen vilseledande checkbox-status)
    const merchToggle = page.locator('#toggle-sync-merch')
    const initialChecked = await merchToggle.isChecked()
    await page.route('**/api/admin/jobs/sync-merch', async (route) => {
      if (route.request().method() === 'PATCH') {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ statusMessage: 'Simulerat serverfel vid sparande' }),
        })
        return
      }
      await route.continue()
    })
    await merchToggle.click()
    await expect(merchToggle).toHaveJSProperty('checked', initialChecked)
    await page.unroute('**/api/admin/jobs/sync-merch')

    // Lyckat reglage sparas och kvarstår efter omladdning
    await merchToggle.click()
    await expect(merchToggle).toHaveJSProperty('checked', !initialChecked)
    await page.reload({ waitUntil: 'networkidle' })
    await expect(page.locator('#toggle-sync-merch')).toHaveJSProperty('checked', !initialChecked)
    await page.locator('#toggle-sync-merch').click()
    await expect(page.locator('#toggle-sync-merch')).toHaveJSProperty('checked', initialChecked)

    // 4. Deterministisk badge-uppdatering efter körning utan omladdning
    const milestonesCard = page.locator('article').filter({ hasText: 'Automatiska milstolpar' })
    await milestonesCard.getByRole('button', { name: /Kör nu/i }).click()
    await expect(kpiAttention.locator('p.font-heading')).toHaveText(String(initialAttention - 1))
    await expect(moreBtn.locator('.badge')).toHaveText(String(initialAttention - 1))

    const milestonesFilter = page.getByRole('group', { name: 'Filtrera körhistorik per jobb' }).getByRole('button', { name: 'Milstolpar' })
    await expect(milestonesFilter).toHaveAttribute('aria-pressed', 'false')
    await milestonesFilter.click()
    await expect(milestonesFilter).toHaveAttribute('aria-pressed', 'true')

    // 5. Analytics: avbryt -> 0 POST; bekräftat misslyckat/osäkert utskick -> badge + varning uppdateras och fokus återställs efter re-enable
    let analyticsSentBodies: Array<Record<string, unknown>> = []
    let mockUncertainActive = false
    await page.route('**/api/admin/jobs', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            summary: { totalJobs: 5, enabledJobs: 4, runningJobs: 0, attentionJobs: mockUncertainActive ? 1 : 0 },
            jobs: [
              {
                key: 'dispatch-reports',
                latestRun: { status: mockUncertainActive ? 'uncertain' : 'success' },
              },
            ],
            history: [],
          }),
        })
        return
      }
      await route.continue()
    })
    await page.route('**/api/admin/discord-stats', async (route) => {
      analyticsSentBodies.push(JSON.parse(route.request().postData() || '{}') as Record<string, unknown>)
      mockUncertainActive = true
      await new Promise((r) => setTimeout(r, 120))
      await route.fulfill({
        status: 504,
        contentType: 'application/json',
        body: JSON.stringify({ statusMessage: 'Osäker leverans till Discord (timeout).' }),
      })
    })

    await page.goto('/admin/analytics', { waitUntil: 'networkidle' })
    const analyticsSendBtn = page.getByRole('button', { name: /Skicka statistikrapport/i })
    await expect(analyticsSendBtn).toBeVisible()
    await expect(moreBtn.locator('.badge')).toHaveCount(0)

    await analyticsSendBtn.click()
    await expect(confirmDialog).toBeVisible()
    await expect(confirmDialog).not.toContainText('Osäker leverans')
    await expect(confirmDialog).toContainText('Valt tidsintervall:')
    await confirmDialog.getByRole('button', { name: 'Avbryt' }).click()
    await expect(confirmDialog).toBeHidden()
    await expect(analyticsSendBtn).toBeFocused()
    expect(analyticsSentBodies).toHaveLength(0)

    await analyticsSendBtn.click()
    await expect(confirmDialog).toBeVisible()
    await confirmDialog.getByRole('button', { name: 'Ja, skicka till Discord nu' }).click()
    await expect(confirmDialog).toBeHidden()
    await expect(moreBtn.locator('.badge')).toHaveText('1')
    await expect(analyticsSendBtn).toBeEnabled()
    await expect(analyticsSendBtn).toBeFocused()
    expect(analyticsSentBodies).toHaveLength(1)
    expect(analyticsSentBodies[0]?.range).toBeTruthy()

    await analyticsSendBtn.click()
    await expect(confirmDialog).toContainText('Osäker leverans')
    await page.keyboard.press('Escape')
    await expect(analyticsSendBtn).toBeFocused()

    // 6. Settings: bevarar webhookUrl + range, uppdaterar badge vid fel och återställer fokus efter tillfällig disable
    analyticsSentBodies = []
    mockUncertainActive = false
    await page.goto('/admin/settings', { waitUntil: 'networkidle' })
    const webhookInput = page.locator('input[placeholder*="discord.com/api/webhooks"]').first()
    await expect(webhookInput).toBeVisible()
    const testWebhook = 'https://discord.com/api/webhooks/000000000/disposable-e2e-only'
    await webhookInput.fill(testWebhook)
    const settingsSendBtn = page.getByRole('button', { name: /Skicka statistikrapport/i })
    await expect(settingsSendBtn).toBeEnabled()

    await settingsSendBtn.click()
    await expect(confirmDialog).toBeVisible()
    await confirmDialog.getByRole('button', { name: 'Ja, skicka till Discord nu' }).click()
    await expect(confirmDialog).toBeHidden()
    await expect(moreBtn.locator('.badge')).toHaveText('1')
    await expect(settingsSendBtn).toBeEnabled()
    await expect(settingsSendBtn).toBeFocused()
    expect(analyticsSentBodies).toHaveLength(1)
    expect(analyticsSentBodies[0]?.webhookUrl).toBe(testWebhook)
    expect(analyticsSentBodies[0]?.range).toBeTruthy()

    await settingsSendBtn.click()
    await expect(confirmDialog).toContainText('Osäker leverans')
    await page.keyboard.press('Escape')
    await expect(settingsSendBtn).toBeFocused()

    await page.unroute('**/api/admin/discord-stats')
    await page.unroute('**/api/admin/jobs')

    // 7. Mobil (390x844) och bandmanual (/admin/help#sec-admin-jobs)
    await page.goto('/admin/jobs', { waitUntil: 'networkidle' })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(200)
    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    )
    expect(mobileOverflow).toBe(true)

    await page.setViewportSize({ width: 1366, height: 900 })
    await page.goto('/admin/help', { waitUntil: 'networkidle' })
    await expect(page.locator('#sec-admin-jobs')).toBeVisible()
    await expect(page.locator('#sec-admin-jobs')).toContainText('Osäker leverans')
  })
})
