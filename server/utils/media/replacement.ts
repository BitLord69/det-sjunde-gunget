import { createHash } from 'node:crypto'
import { inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { db as database } from '../../db/client'
import { mediaAssets } from '../../db/schema'
import { computeNextUpdatedAt } from '../optimisticConcurrency'
import { getLibraryItems } from './library'
import { discoverApplicationMediaSnapshot, discoverMediaAssetUsageLocations, type MediaUsageLocation } from './references'
import { resolveMediaRegistryMode, syncMediaSlotsIfReady, type DrizzleExecutor } from './registry'
import { replacementOffsets } from './replacementText'
import { extractEmbeddedMediaUrls } from './resolver'

const assetId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const pair = z.object({ sourceId: assetId, targetId: assetId }).strict()
const selection = pair.extend({
  revision: digest,
  scope: z.enum(['here', 'selected', 'everywhere']),
  keys: z.array(digest).min(1).max(100),
})
const confirmation = selection.extend({ token: digest })
type Pair = z.infer<typeof pair>
type Selection = z.infer<typeof selection>
type Row = Record<string, unknown> & { id: string; updated_at: number }
export class ReplacementError extends Error {
  readonly statusCode: number
  constructor(status: number) {
    super('Media replacement unavailable')
    this.statusCode = status
  }
}

function reject(status = 409): never {
  throw new ReplacementError(status)
}

function fingerprint(input: unknown) {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex')
}

// SQL identifiers are chosen only from this list, never supplied by the request.
const writers = new Map([
  ['gallery_item', { table: 'gallery_items', fields: ['media_url'] }],
  ['song', { table: 'songs', fields: ['cover_image'] }],
  ['gig', { table: 'gigs', fields: ['poster_url', 'notes_sv', 'notes_en'] }],
  ['news_post', { table: 'news_posts', fields: ['cover_image_url', 'body_sv', 'body_en'] }],
  ['band_member', { table: 'band_members', fields: ['photo_url'] }],
  ['video', { table: 'videos', fields: ['thumbnail_url'] }],
])
type Field = { loc: MediaUsageLocation; original: string; offsets: number[]; keys: string[] }
type Parent = { table: string; row: Row; fields: Field[] }

function presentations(loc: MediaUsageLocation, row: Row) {
  if (loc.entityType === 'gallery_item') {
    return ['gallery', ...(row.show_on_band_page ? ['band'] : []), ...(row.is_epk ? ['epk'] : [])]
  }
  return [loc.fieldName]
}

async function inspect(db: DrizzleExecutor, request: Pair, actor: string, env: NodeJS.ProcessEnv) {
  const { sourceId, targetId } = request
  if (sourceId === targetId) reject(400)
  const [source, target] = await getLibraryItems(db, [sourceId, targetId], env)
  if (!source || !target) reject(404)
  const from = source.previewUrl
  const to = target.previewUrl
  if (!from || !to || from === to) reject(422)
  const assets = await db.select({
    id: mediaAssets.id, updatedAt: mediaAssets.updatedAt, hash: mediaAssets.sha256,
  }).from(mediaAssets).where(inArray(mediaAssets.id, [sourceId, targetId])).orderBy(mediaAssets.id)
  const now = new Date()
  const snapshot = await discoverApplicationMediaSnapshot(db, env, now)
  const live = await discoverMediaAssetUsageLocations(db, sourceId, { env, now, snapshot })
  const other = await discoverMediaAssetUsageLocations(db, targetId, { env, now, snapshot })
  for (const result of [live, other]) {
    if (!result.asset || result.staleRegistryReferences.length || result.missingRegistryReferences.length
      || result.unverifiedUsageLocations.length || result.verifiedUsageLocations.some(l =>
        ['admin', 'site_setting', 'voice_memo', 'fan_submission'].includes(l.entityType))) reject(422)
  }
  if (!live.verifiedUsageCount || live.verifiedUsageCount > 100) reject(422)

  const parents = new Map<string, Parent>()
  for (const [type, writer] of writers) {
    const ids = [...new Set(live.verifiedUsageLocations.filter(l => l.entityType === type).map(l => l.entityId))]
    if (!ids.length) continue
    const rows = await db.all<Row>(sql`select * from ${sql.identifier(writer.table)} where id in ${ids}`)
    for (const row of rows) {
      parents.set(JSON.stringify([writer.table, row.id]), { table: writer.table, row, fields: [] })
    }
  }
  const choices: Array<{
    key: string; label: string; field: string; locale: string; publication: string
    views: string[]; occurrence: number; total: number; resolution: string | null
  }> = []
  let blocked = 0
  for (const loc of live.verifiedUsageLocations) {
    const writer = writers.get(loc.entityType)
    if (!writer?.fields.includes(loc.fieldName) || !loc.parentUpdatedAt) {
      blocked++
      continue
    }
    const group = JSON.stringify([writer.table, loc.entityId])
    const parent = parents.get(group)
    if (!parent || parent.row.updated_at !== Date.parse(loc.parentUpdatedAt)) reject()
    const row = parent.row
    const original = row[loc.fieldName]
    if (typeof original !== 'string' || (loc.entityType === 'gallery_item' && row.category !== 'photo')) {
      blocked++
      continue
    }
    const offsets = loc.requiresContextualHandling
      ? replacementOffsets(original, from, to, env) : original === from ? [0] : []
    if (!offsets.length) {
      blocked++
      continue
    }
    const keys = offsets.map((offset, index) => {
      const key = fingerprint([group, loc.fieldName, loc.locale, offset])
      choices.push({
        key, label: loc.entityLabel || loc.entityId, field: loc.fieldName,
        locale: loc.locale, publication: loc.publicationStatus, views: presentations(loc, row),
        occurrence: index + 1, total: offsets.length,
        resolution: row.is_epk && typeof row.epk_resolution === 'string' ? row.epk_resolution : null,
      })
      return key
    })
    parent.fields.push({ loc, original, offsets, keys })
  }
  if (!choices.length || choices.length > 100) reject(422)
  // Include all live uses, even for "here", so changes between steps invalidate the plan.
  const revision = fingerprint([actor, source, target, assets, live.verifiedUsageLocations,
    other.verifiedUsageLocations, [...parents.keys()].sort().map(key => parents.get(key)!.row), choices])
  return { parents, from, to, now, result: { revision, choices, blocked, source, target } }
}

function validateSelection(input: Selection, result: Awaited<ReturnType<typeof inspect>>['result']) {
  if (input.revision !== result.revision) reject()
  const keys = new Set(input.keys)
  if (keys.size !== input.keys.length || input.keys.some(k => !result.choices.some(c => c.key === k))
    || (input.scope === 'here' && keys.size !== 1)
    || (input.scope === 'everywhere' && (result.blocked || keys.size !== result.choices.length))) reject(400)
  return fingerprint([result.revision, input.scope, input.keys])
}

export async function previewReplacement(db: DrizzleExecutor, raw: unknown, actor: string, env = process.env) {
  const parsed = z.union([pair, selection]).safeParse(raw)
  if (!parsed.success) reject(400)
  const { result } = await inspect(db, parsed.data, actor, env)
  const token = 'keys' in parsed.data ? validateSelection(parsed.data, result) : null
  return { ...result, token }
}

async function writeParent(db: DrizzleExecutor, parent: Parent, selected: Set<string>,
  plan: Awaited<ReturnType<typeof inspect>>, env: NodeJS.ProcessEnv) {
  const { table, row, fields } = parent
  const changes = []
  const slots = []
  for (const { loc, original, offsets, keys } of fields) {
    let value = original
    for (let i = offsets.length - 1; i >= 0; i--) {
      if (!selected.has(keys[i]!)) continue
      const at = offsets[i]!
      value = value.slice(0, at) + plan.to + value.slice(at + plan.from.length)
    }
    if (value === original) continue
    changes.push(sql`${sql.identifier(loc.fieldName)} = ${value}`)
    const urls = loc.requiresContextualHandling ? extractEmbeddedMediaUrls(value) : [value]
    if (!urls.includes(plan.to)) reject(422)
    slots.push({
      entityType: loc.entityType, entityId: loc.entityId, fieldName: loc.fieldName,
      locale: loc.locale, referenceKind: loc.referenceKind, urls,
    })
  }
  if (!changes.length) return 0
  const stamp = computeNextUpdatedAt(row.updated_at, plan.now.getTime()).getTime()
  const result = await db.all(sql`update ${sql.identifier(table)} set ${sql.join(changes, sql`, `)},
    updated_at = ${stamp} where id = ${row.id} and updated_at = ${row.updated_at} returning id`)
  if (result.length !== 1) reject()
  if (!await syncMediaSlotsIfReady(db, slots, () => plan.now, env)) reject(503)
  return changes.length
}

export async function applyReplacement(db: typeof database, raw: unknown, actor: string, env = process.env) {
  const parsed = confirmation.safeParse(raw)
  if (!parsed.success) reject(400)
  const input = parsed.data
  if (resolveMediaRegistryMode(env) === 'disabled') reject(503)
  return db.transaction(async (tx) => {
    const plan = await inspect(tx, input, actor, env)
    if (validateSelection(input, plan.result) !== input.token) reject()
    const keys = new Set(input.keys)
    let fields = 0
    for (const parent of plan.parents.values()) {
      fields += await writeParent(tx, parent, keys, plan, env)
    }
    if (!fields) reject()
    const snapshot = await discoverApplicationMediaSnapshot(tx, env, plan.now)
    for (const id of [input.sourceId, input.targetId]) {
      const after = await discoverMediaAssetUsageLocations(tx, id, { env, now: plan.now, snapshot })
      if (!after.asset || after.staleRegistryReferences.length || after.missingRegistryReferences.length
        || after.unverifiedUsageLocations.length) reject()
      if (id === input.sourceId && input.scope === 'everywhere' && after.verifiedUsageCount) reject()
    }
    return { fields, occurrences: keys.size }
  })
}
