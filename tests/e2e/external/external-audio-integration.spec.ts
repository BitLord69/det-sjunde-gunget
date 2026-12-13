import { test, expect } from '@playwright/test'

/**
 * Strictly read-only external media integration check (TD-01 / Section 14).
 * Verifies that configured public song audio URLs actually return HTTP 200/206
 * with playable audio content-type rather than 403/404 storage errors.
 * Kept separate from deterministic local audio tests so external outages are
 * never silently hidden.
 */
test.describe('Extern mediaintegration — Publik ljudtillgänglighet (read-only)', () => {
  test('Konfigurerade publika låt-URL:er svarar med spelbar ljudresurs', async ({ request }) => {
    const res = await request.get('/api/songs')
    expect(res.ok(), `GET /api/songs failed with status ${res.status()}`).toBe(true)

    const songs = (await res.json()) as Array<{ id: string; title: string; audioUrl?: string | null }>
    const songsWithAudio = songs.filter((s) => Boolean(s.audioUrl))
    expect(songsWithAudio.length, 'Expected at least one song with audioUrl in catalog').toBeGreaterThan(0)

    const failures: string[] = []
    for (const song of songsWithAudio) {
      const url = song.audioUrl!
      const headRes = await request.fetch(url, { method: 'HEAD' })
      const contentType = headRes.headers()['content-type'] || ''
      if (!headRes.ok() || !contentType.startsWith('audio/')) {
        failures.push(`${song.title} (${url}): HTTP ${headRes.status()} content-type="${contentType}"`)
      }
    }

    expect(
      failures,
      `External audio resources unavailable:\n${failures.join('\n')}`,
    ).toEqual([])
  })
})
