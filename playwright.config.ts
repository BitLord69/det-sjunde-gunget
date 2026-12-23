import path from 'node:path'
import { defineConfig, devices } from '@playwright/test'
import 'dotenv/config'

const PORT = Number(process.env.PLAYWRIGHT_PORT || 3000)
const BASE_URL = process.env.TEST_BASE_URL || (process.argv.includes('--live') ? 'https://sjundegunget.se' : `http://127.0.0.1:${PORT}`)
const isExternalUrl = Boolean(process.env.TEST_BASE_URL || process.argv.includes('--live'))
const E2E_MEDIA_ROOT = path.resolve(process.cwd(), 'test-results/e2e-media-uploads')

const configuredDbUrl = process.env.TURSO_DATABASE_URL || 'file:local.db'
if (!isExternalUrl && !configuredDbUrl.startsWith('file:')) {
  throw new Error(
    `[Playwright Safety] Refusing to run local E2E suite against non-local TURSO_DATABASE_URL. Use a local SQLite file: URL.`,
  )
}

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report' }],
  ],
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    locale: 'sv-SE',
  },
  projects: [
    // Del 1: Publika hemsidan (utan inloggning)
    {
      name: 'public',
      testDir: './tests/e2e/public',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 900 },
      },
    },
    // Responsivitetstestning (viewport-matris & brytpunkter)
    {
      name: 'responsive',
      testDir: './tests/e2e/responsive',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 900 },
      },
    },
    // Tillgänglighetstestning (WCAG 2.2 AA & axe-core)
    {
      name: 'a11y',
      testDir: './tests/e2e/accessibility',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 900 },
      },
    },
    // Besökarresor (förstagångsbesökare, musikfan, eventarrangör)
    {
      name: 'journeys',
      testDir: './tests/e2e/journeys',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 900 },
      },
    },
    // Visuell regression (godkända skärmdumpsbaslinjer)
    {
      name: 'visual',
      testDir: './tests/e2e/visual',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 900 },
      },
    },
    // Extern mediaintegration (read-only kontroll av konfigurerade externa ljudresurser)
    {
      name: 'external-media',
      testDir: './tests/e2e/external',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 900 },
      },
    },
    // Autentiserings-setup för Admin
    {
      name: 'admin-setup',
      testMatch: /auth\.setup\.ts/,
    },
    // Del 2: Admin-kontrollrummet (autentiserad session)
    {
      name: 'admin',
      testDir: './tests/e2e/admin',
      dependencies: ['admin-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 900 },
        storageState: process.env.E2E_AUTH_STATE_FILE || 'playwright/.auth/admin.json',
      },
    },
  ],
  ...(isExternalUrl
    ? {}
    : {
        webServer: {
          command: `node ./node_modules/nuxt/bin/nuxt.mjs dev --host 127.0.0.1 --port ${PORT}`,
          url: `http://127.0.0.1:${PORT}/api/band`,
          env: {
            ...process.env,
            TURSO_DATABASE_URL: configuredDbUrl,
            E2E_SKIP_EMAIL: '1',
            E2E_SKIP_DISCORD: '1',
            E2E_SKIP_SOCIAL: '1',
            E2E_LOCAL_STORAGE: '1',
            E2E_MEDIA_ROOT,
            E2E_MOCK_AI: '1',
            E2E_MOCK_YOUTUBE_API: process.env.E2E_MOCK_YOUTUBE_API || '1',
          },
          reuseExistingServer: !process.env.CI && process.env.PLAYWRIGHT_REUSE_SERVER === '1',
          timeout: 120_000,
          stdout: 'pipe',
          stderr: 'pipe',
        },
      }),
})
