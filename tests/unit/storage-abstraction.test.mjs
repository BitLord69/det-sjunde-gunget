import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  ADMIN_UPLOAD_POLICY,
  FAN_UPLOAD_POLICY,
  classifyStorageReference,
  computeSha256Hex,
  isTrustedMediaUrl,
  sanitizeObjectKey,
  validateStorageFile,
} from '../../server/utils/storage/index.ts'
import { LocalMediaStorageProvider } from '../../server/utils/storage/localProvider.ts'

test('storage validation enforces allowed extensions, blocks SVG/HTML/JS, and enforces size limits', () => {
  const validMp3 = validateStorageFile('track.mp3', 'audio/mpeg', 1024, ADMIN_UPLOAD_POLICY)
  assert.equal(validMp3.valid, true)

  const blockedSvg = validateStorageFile('evil.svg', 'image/svg+xml', 100, ADMIN_UPLOAD_POLICY)
  assert.equal(blockedSvg.valid, false)
  assert.equal(blockedSvg.reason, 'invalid_type')

  const oversizedFan = validateStorageFile('photo.jpg', 'image/jpeg', 11 * 1024 * 1024, FAN_UPLOAD_POLICY)
  assert.equal(oversizedFan.valid, false)
  assert.equal(oversizedFan.reason, 'too_large')

  const emptyFile = validateStorageFile('empty.jpg', 'image/jpeg', 0, FAN_UPLOAD_POLICY)
  assert.equal(emptyFile.valid, false)
  assert.equal(emptyFile.reason, 'empty')
})

test('sanitizeObjectKey strips path traversal segments safely', () => {
  assert.equal(sanitizeObjectKey('../../etc/passwd'), 'etc/passwd')
  assert.equal(sanitizeObjectKey('/media\\uploads/photo.jpg'), 'media/uploads/photo.jpg')
})

test('isTrustedMediaUrl preserves Vercel Blob and site domains while supporting configured future media hosts', () => {
  assert.equal(isTrustedMediaUrl('https://dzwipt0k62qouxsq.public.blob.vercel-storage.com/media/a.mp3', {}), true)
  assert.equal(isTrustedMediaUrl('https://www.sjundegunget.se/media/brand/Logotyp.webp', {}), true)
  assert.equal(isTrustedMediaUrl('http://www.sjundegunget.se/media/brand/Logotyp.webp', {}), false)
  assert.equal(isTrustedMediaUrl('https://evil.example.com/a.mp3', {}), false)

  const futureEnv = { MEDIA_PUBLIC_BASE_URL: 'https://media.sjundegunget.se', TRUSTED_MEDIA_HOSTS: 'cdn.example-storage.net' }
  assert.equal(isTrustedMediaUrl('https://media.sjundegunget.se/audio/song.mp3', futureEnv), true)
  assert.equal(isTrustedMediaUrl('https://cdn.example-storage.net/img/pic.webp', futureEnv), true)
  assert.equal(classifyStorageReference('https://cdn.example-storage.net/img/pic.webp', futureEnv), 'configured-media')
  assert.equal(classifyStorageReference('https://dzwipt0k62qouxsq.public.blob.vercel-storage.com/x.mp3', futureEnv), 'vercel-blob')
  assert.equal(classifyStorageReference('/media/uploads/test.jpg', futureEnv), 'local')
})

test('LocalMediaStorageProvider uploads, computes SHA-256 metadata, and deletes cleanly in isolated temp dir', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gunget-storage-test-'))
  try {
    const provider = new LocalMediaStorageProvider({ publicRootDir: tmpRoot })
    const payload = Buffer.from('hello-blues-world', 'utf-8')
    const meta = await provider.upload({
      objectKey: 'media/uploads/test-clip.txt',
      data: payload,
      contentType: 'text/plain',
      originalFilename: 'test-clip.txt',
    })

    assert.equal(meta.provider, 'local')
    assert.equal(meta.publicUrl, '/media/uploads/test-clip.txt')
    assert.equal(meta.sizeBytes, payload.byteLength)
    assert.equal(meta.sha256, computeSha256Hex(payload))

    const stored = await fs.readFile(path.join(tmpRoot, 'media/uploads/test-clip.txt'))
    assert.deepEqual(stored, payload)

    await provider.delete(meta.objectKey)
    await assert.rejects(() => fs.access(path.join(tmpRoot, 'media/uploads/test-clip.txt')))

    // Reject empty / traversal-only object keys before touching filesystem
    assert.throws(() => provider.getPublicUrl(''), /Invalid empty storage object key/)
    assert.throws(() => provider.getPublicUrl('../../'), /Invalid empty storage object key/)
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true })
  }
})
