import { createHmac, timingSafeEqual } from 'node:crypto'
import { and, eq, ne, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { db as database } from '../../db/client'
import { mediaAssets, mediaReferences } from '../../db/schema'
import { getLibraryAsset, MediaLibraryError } from './library'
import { discoverApplicationMediaSnapshot } from './references'
import type { DrizzleExecutor } from './registry'
import type { StorageObjectHead } from '../storage/types'

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
const input = z.discriminatedUnion('action', [
  z.object({ action: z.literal('details'), id }).strict(),
  z.object({ action: z.literal('check'), id }).strict(),
  z.object({
    action: z.literal('remove'), id, confirmation: z.literal('RADERA'),
    expires: z.number().int().positive(), token: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict(),
])

export interface ArchiveStorage {
  head(url: string): Promise<StorageObjectHead | null>
  checksum(url: string, size: number): Promise<string>
  remove(url: string, etag: string): Promise<void>
  signingKey: string
}

function ensure(condition: unknown): asserts condition {
  if (!condition) throw new MediaLibraryError(409)
}

async function candidate(db: DrizzleExecutor, key: string, env: NodeJS.ProcessEnv) {
  const item = await getLibraryAsset(db, key, env)
  ensure(item.archiveSource && item.isProtected && item.sizeBytes && item.sizeBytes <= 50 * 1024 * 1024)
  const [asset] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, key))
  ensure(asset && asset.canonicalUrl === item.archiveSource && asset.sha256 && asset.sizeBytes === item.sizeBytes)
  return asset
}

type Asset = Awaited<ReturnType<typeof candidate>>

async function unused(db: DrizzleExecutor, a: Asset, env: NodeJS.ProcessEnv) {
  const indexed = await db.select({ id: mediaReferences.id }).from(mediaReferences)
    .where(eq(mediaReferences.mediaAssetId, a.id)).limit(1)
  ensure(!indexed.length)
  const aliases = await db.select({ id: mediaAssets.id }).from(mediaAssets).where(and(
    ne(mediaAssets.id, a.id), or(eq(mediaAssets.canonicalUrl, a.canonicalUrl), eq(mediaAssets.objectKey, a.objectKey)),
  )).limit(1)
  ensure(!aliases.length)
  const snapshot = await discoverApplicationMediaSnapshot(db, env)
  ensure(!snapshot.references.some(({ identity }) =>
    identity.canonicalUrl === a.canonicalUrl || identity.objectKey === a.objectKey))
  // Also catch embedded paths and non-registry links, including merchandise and tickets.
  const name = a.objectKey.split('/').pop()
  ensure(name && !name.includes('%'))
  const extra = await db.all<{ value: string }>(sql`
    select image_url as value from merch_products union all select product_url from merch_products
    union all select ticket_url from gigs union all select avatar_url from admin_accounts
    union all select image from "user" union all select value from site_settings
    union all select body_sv from news_posts union all select body_en from news_posts
    union all select notes_sv from gigs union all select notes_en from gigs
    union all select bio_sv from band_members union all select bio_en from band_members
    union all select lyrics from songs union all select lyrics_en from songs
    union all select chords from songs union all select setlist from gigs`)
  for (const value of [...extra.map(r => r.value), ...snapshot.references.map(r => r.rawUrl)]) {
    if (!value) continue
    let text = value
    for (let i = 0; i < 2; i++) {
      text = text.replace(/%([a-f0-9]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    }
    ensure(!text.toLowerCase().includes(name.toLowerCase()))
  }
}

export async function archiveRequest(db: typeof database, raw: unknown, actor: string,
  storage: ArchiveStorage, env: NodeJS.ProcessEnv = process.env) {
  const parsed = input.safeParse(raw)
  if (!parsed.success) throw new MediaLibraryError(400)
  const request = parsed.data
  const asset = await candidate(db, request.id, env)
  const head = await storage.head(asset.canonicalUrl)
  ensure(head && head.etag && head.uploadedAt && head.objectKey === asset.objectKey
    && head.storeNamespace === asset.storeNamespace && head.provider === asset.storageProvider
    && head.publicUrl === asset.canonicalUrl && head.contentType === asset.contentType
    && head.sizeBytes === asset.sizeBytes && Number.isFinite(Date.parse(head.uploadedAt)))
  const details = { uploadedAt: head.uploadedAt }
  if (request.action === 'details') return details
  const expires = request.action === 'check' ? Date.now() + 120000 : request.expires
  const token = createHmac('sha256', storage.signingKey)
    .update(JSON.stringify(['historical-media-removal-v1', actor, expires, asset, head.etag, head.uploadedAt])).digest('hex')
  if (request.action === 'check') {
    await unused(db, asset, env)
    return { ...details, token, expires }
  }
  const expected = Buffer.from(token, 'hex')
  const received = Buffer.from(request.token, 'hex')
  ensure(received.length === expected.length && timingSafeEqual(received, expected) && expires > Date.now())
  ensure(await storage.checksum(asset.canonicalUrl, head.sizeBytes) === asset.sha256)
  const etag = head.etag
  return db.transaction(async tx => {
    const current = await candidate(tx, request.id, env)
    ensure(JSON.stringify(current) === JSON.stringify(asset))
    await unused(tx, current, env)
    ensure(expires > Date.now())
    // Acquire the SQLite write lock before the irreversible, ETag-conditional call.
    // The row deletion is not visible until commit. Provider errors roll it back.
    const removed = await tx.delete(mediaAssets).where(and(eq(mediaAssets.id, current.id),
      eq(mediaAssets.isProtected, true), eq(mediaAssets.updatedAt, current.updatedAt),
      sql`not exists (select 1 from media_references where media_asset_id = ${current.id})`,
    )).returning({ id: mediaAssets.id })
    ensure(removed.length === 1)
    await storage.remove(current.canonicalUrl, etag)
    return { removed: true }
  })
}
