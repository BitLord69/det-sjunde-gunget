import fs from 'node:fs'
import path from 'node:path'
import { expect, type Page, type Route } from '@playwright/test'
import { waitForHydration } from './layout-assertions'
import { installProductionBlobGuardAsync, type ProductionBlobGuard } from './resource-guard'

const FIXTURE_DIR = path.resolve(process.cwd(), 'tests/e2e/fixtures/audio')

const AUDIO_EXT_RE = /\.(mp3|wav|ogg|oga|m4a|aac|flac|opus|webm)(\?.*)?$/i
const VERCEL_BLOB_HOST_RE = /\.blob\.vercel-storage\.com$/i

function loadMp3Fixture(filename: string): Buffer {
  return fs.readFileSync(path.join(FIXTURE_DIR, filename))
}

async function fulfillAudioWithRangeSupport(
  route: Route,
  payload: Buffer,
  contentType: string,
  onBytesServed?: (bytes: number) => void,
) {
  const rangeHeader = route.request().headers()['range']
  const total = payload.length

  if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader)) {
    const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/i)
    const start = match?.[1] ? Number.parseInt(match[1], 10) : 0
    const end = match?.[2] ? Math.min(total - 1, Number.parseInt(match[2], 10)) : total - 1
    if (start >= 0 && start <= end && end < total) {
      const slice = payload.subarray(start, end + 1)
      onBytesServed?.(slice.length)
      await route.fulfill({
        status: 206,
        headers: {
          'Content-Type': contentType,
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Content-Length': String(slice.length),
          'Cache-Control': 'public, max-age=3600',
        },
        body: slice,
      })
      return
    }
  }

  onBytesServed?.(total)
  await route.fulfill({
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(total),
      'Cache-Control': 'public, max-age=3600',
    },
    body: payload,
  })
}

export interface AudioRequestLogEntry {
  url: string
  method: string
  rangeHeader: string | null
  status: number
  bytesServed: number
  isProductionBlobHost: boolean
}

export interface MountedAudioFixtures {
  requestedAudioUrls: string[]
  requestLog: AudioRequestLogEntry[]
  totalAudioBytesServed: () => number
  blobGuard: ProductionBlobGuard
  /** Dynamically toggle failure state (e.g. for failure -> recovery retry tests) */
  setFailPattern: (pattern: RegExp | null) => void
  /** Dynamically release a delayed request */
  releaseDelayed: () => void
}

export interface DeterministicJukeboxFixtureOptions {
  shortTrackPattern?: RegExp
  brokenTrackPattern?: RegExp
  invalidMediaPattern?: RegExp
  delayedTrackPattern?: RegExp
  delayMs?: number
  /** Fail the first N requests matching failFirstPattern, then succeed on subsequent Retry */
  failFirstPattern?: RegExp
  failFirstCount?: number
  /** Simulate complete storage outage for all track audio */
  outageAll?: boolean
}

/**
 * Intercepts track audio fetches in the browser and fulfills them with deterministic,
 * browser-decodable local synthetic MP3 fixtures (exercising Chromium's real MP3 decoder
 * and byte-range handling) while guaranteeing ZERO live requests to production Vercel Blob.
 */
export async function mountDeterministicJukeboxFixtures(
  page: Page,
  options: DeterministicJukeboxFixtureOptions = {},
): Promise<MountedAudioFixtures> {
  const trackABuffer = loadMp3Fixture('track-a.mp3')
  const trackBBuffer = loadMp3Fixture('track-b.mp3')
  const shortTrackBuffer = loadMp3Fixture('track-short.mp3')
  const invalidBuffer = loadMp3Fixture('invalid-corrupt.mp3')

  // Install production Vercel Blob guard FIRST (LIFO: AUDIO_EXT_RE below takes precedence for audio,
  // while all production Blob images and any unexpected non-audio Blob requests are blocked locally)
  const blobGuard = await installProductionBlobGuardAsync(page)

  const requestedAudioUrls: string[] = []
  const requestLog: AudioRequestLogEntry[] = []
  const seenUrlOrder: string[] = []
  const attemptCounts = new Map<string, number>()

  let activeFailPattern: RegExp | null = options.brokenTrackPattern ?? null
  let delayResolvers: Array<() => void> = []

  const releaseDelayed = () => {
    const pending = delayResolvers
    delayResolvers = []
    for (const resolve of pending) resolve()
  }

  await page.route(AUDIO_EXT_RE, async (route) => {
    const url = route.request().url()
    // Let local static SFX like /audio/vinyl-crackle.mp3 pass through from the local Nuxt server
    if (url.includes('/audio/vinyl-crackle.mp3')) {
      await route.continue()
      return
    }

    let isProductionBlobHost = false
    try {
      const parsed = new URL(url)
      isProductionBlobHost = VERCEL_BLOB_HOST_RE.test(parsed.hostname)
    } catch {
      isProductionBlobHost = false
    }

    const rangeHeader = route.request().headers()['range'] ?? null
    requestedAudioUrls.push(url)

    const record = (status: number, bytesServed: number) => {
      requestLog.push({
        url,
        method: route.request().method(),
        rangeHeader,
        status,
        bytesServed,
        isProductionBlobHost,
      })
    }

    // Controlled delay for loading/cancellation tests
    if (options.delayedTrackPattern && options.delayedTrackPattern.test(url)) {
      if (options.delayMs && options.delayMs > 0) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, options.delayMs)
          delayResolvers.push(() => {
            clearTimeout(timer)
            resolve()
          })
        })
      } else {
        await new Promise<void>((resolve) => {
          delayResolvers.push(resolve)
        })
      }
    }

    // Complete outage mode
    if (options.outageAll) {
      record(503, 0)
      await route.fulfill({
        status: 503,
        contentType: 'text/plain',
        body: 'Synthetic storage outage',
      })
      return
    }

    // Fail-first-N then recover mode
    if (options.failFirstPattern && options.failFirstPattern.test(url)) {
      const prevCount = attemptCounts.get(url) ?? 0
      attemptCounts.set(url, prevCount + 1)
      const failLimit = options.failFirstCount ?? 1
      if (prevCount < failLimit) {
        record(503, 0)
        await route.fulfill({
          status: 503,
          contentType: 'text/plain',
          body: 'Synthetic transient failure',
        })
        return
      }
    }

    // Controlled unavailable HTTP 404/503 resource
    if (activeFailPattern && activeFailPattern.test(url)) {
      record(404, 0)
      await route.fulfill({
        status: 404,
        contentType: 'text/plain',
        body: 'Synthetic unavailable audio fixture',
      })
      return
    }

    // Controlled invalid / corrupt MP3 resource (triggers browser MEDIA_ERR_DECODE)
    if (options.invalidMediaPattern && options.invalidMediaPattern.test(url)) {
      record(200, invalidBuffer.length)
      await route.fulfill({
        status: 200,
        headers: {
          'Content-Type': 'audio/mpeg',
          'Content-Length': String(invalidBuffer.length),
          'Cache-Control': 'no-store',
        },
        body: invalidBuffer,
      })
      return
    }

    // Short track fixture (2.2s MP3 for natural completion testing)
    if (options.shortTrackPattern && options.shortTrackPattern.test(url)) {
      await fulfillAudioWithRangeSupport(route, shortTrackBuffer, 'audio/mpeg', (bytes) => record(200, bytes))
      return
    }

    if (!seenUrlOrder.includes(url)) {
      seenUrlOrder.push(url)
    }
    const idx = seenUrlOrder.indexOf(url)
    const buffer = idx % 2 === 0 ? trackABuffer : trackBBuffer
    await fulfillAudioWithRangeSupport(route, buffer, 'audio/mpeg', (bytes) => record(200, bytes))
  })

  return {
    requestedAudioUrls,
    requestLog,
    totalAudioBytesServed: () => requestLog.reduce((sum, entry) => sum + entry.bytesServed, 0),
    blobGuard,
    setFailPattern: (pattern: RegExp | null) => {
      activeFailPattern = pattern
    },
    releaseDelayed,
  }
}

// A direct /music load gets its catalogue through SSR, outside page.route.
// Start a fresh document, then navigate through Nuxt so the fixture handles useFetch.
export async function openFixtureJukebox(page: Page, { english = false, demo = false } = {}) {
  const prefix = english ? '/en' : ''
  await page.goto(prefix + '/about', { waitUntil: 'domcontentloaded' })
  await waitForHydration(page)
  const songs = ['first', 'second', '7e_Gunget', 'Himlen_gra_ter'].map((name, sortOrder) => ({
    id: 'fixture-' + name,
    title: 'Testlåt ' + (sortOrder + 1),
    isOriginal: sortOrder < 2,
    audioUrl: '/tracks/' + name + '.mp3',
    sortOrder,
  }))
  const catalogue = demo
    ? [...songs, { id: 'song-no-audio-fixture', title: 'Unreleased Demo', isOriginal: false,
        embedProvider: 'spotify', embedUrl: '', audioUrl: null, coverImage: null, duration: null, sortOrder: 99 }]
    : songs
  await page.route('**/api/songs', route => route.fulfill({ json: catalogue }), { times: 1 })
  const path = prefix + '/music'
  await page.locator('a[href="' + path + '"]').first().dispatchEvent('click')
  await page.waitForURL('**' + path)
  await expect(page.getByTestId('jukebox-cabinet')).toHaveAttribute('data-song-id', songs[0]!.id)
}
