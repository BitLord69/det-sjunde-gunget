import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyMusicUrl, buildMusicEmbedSrc } from '../../app/utils/musicExternalLink.ts'

test('MUSIC-01: genuine Spotify track/album/artist URLs classify as Spotify and build embeds', () => {
  const track = classifyMusicUrl('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT?si=abc', 'spotify')
  assert.equal(track.kind, 'spotify')
  assert.equal(track.providerLabel, 'Spotify')
  assert.equal(track.isExternalProvider, true)
  assert.equal(track.isEmbeddable, true)
  assert.equal(track.isDirectAudio, false)
  assert.match(buildMusicEmbedSrc(track.href, 'spotify'), /^https:\/\/open\.spotify\.com\/embed\/track\/4cOdK2wGLETKBW3PvgPWqT/)

  const album = classifyMusicUrl('https://open.spotify.com/album/1DFixLWuPkv3KT3TnV35m3', null)
  assert.equal(album.kind, 'spotify')
  assert.match(buildMusicEmbedSrc(album.href), /\/embed\/album\//)

  const artist = classifyMusicUrl('https://open.spotify.com/artist/0OdUWJ0sBjDrqHygGUXeCF', null)
  assert.equal(artist.kind, 'spotify')
})

test('MUSIC-01: genuine YouTube URLs classify as YouTube and build embeds', () => {
  const watch = classifyMusicUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=12s', 'youtube')
  assert.equal(watch.kind, 'youtube')
  assert.equal(watch.providerLabel, 'YouTube')
  assert.equal(watch.isExternalProvider, true)
  assert.equal(buildMusicEmbedSrc(watch.href), 'https://www.youtube.com/embed/dQw4w9WgXcQ?autoplay=1')

  const shortUrl = classifyMusicUrl('https://youtu.be/dQw4w9WgXcQ?si=xyz', null)
  assert.equal(shortUrl.kind, 'youtube')
  assert.equal(buildMusicEmbedSrc(shortUrl.href), 'https://www.youtube.com/embed/dQw4w9WgXcQ?autoplay=1')
})

test('MUSIC-01: Vercel Blob MP3 and direct hosted MP3 are NEVER labelled as Spotify or YouTube', () => {
  const blobMp3 = classifyMusicUrl(
    'https://dzwipt0k62qouxsq.public.blob.vercel-storage.com/media/7de_Gunget.mp3?download=1#t=5',
    'spotify',
  )
  assert.equal(blobMp3.kind, 'direct-audio')
  assert.equal(blobMp3.providerLabel, null)
  assert.equal(blobMp3.isExternalProvider, false)
  assert.equal(blobMp3.isEmbeddable, false)
  assert.equal(blobMp3.isDirectAudio, true)
  assert.equal(buildMusicEmbedSrc(blobMp3.href, 'spotify'), '')

  const hostedWav = classifyMusicUrl('https://cdn.example.com/tracks/blues.wav?v=2', 'youtube')
  assert.equal(hostedWav.kind, 'direct-audio')
  assert.equal(hostedWav.isExternalProvider, false)
})

test('MUSIC-01: local /media/ audio URLs classify as direct-audio even with query strings', () => {
  const local = classifyMusicUrl('/media/songs/blues-fran-alla-hall.mp3?v=3#t=0', 'spotify')
  assert.equal(local.kind, 'direct-audio')
  assert.equal(local.isExternalProvider, false)
  assert.equal(local.isDirectAudio, true)
})

test('MUSIC-01: missing, placeholder, malformed, or unsupported URLs return kind=none', () => {
  for (const bad of ['', null, undefined, '#', 'NONE', 'javascript:alert(1)', 'not-a-url', 'https://example.com/page']) {
    const res = classifyMusicUrl(bad, 'spotify')
    assert.equal(res.kind, 'none', `Expected none for ${String(bad)}`)
    assert.equal(res.isExternalProvider, false)
    assert.equal(res.href, null)
  }
})
