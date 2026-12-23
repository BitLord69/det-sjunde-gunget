import { eq } from 'drizzle-orm'
import { db as defaultDb } from '../db/client'
import { merchProducts, siteSettings } from '../db/schema'
import { sanitizeJobErrorMessage } from './jobs/auth'

export interface SyncResult {
  success: boolean
  partial?: boolean
  totalItems: number
  upsertedCount: number
  deactivatedCount: number
  deactivationSkipped?: boolean
  completenessVerified: boolean
  completenessReasons: string[]
  malformedCount: number
  duplicateIdCount: number
  writeFailures: number
  cleanupErrors: number
  syncedAt: number
  warning?: string
  error?: string
}

export interface SpreadshopProductType {
  id?: string | number
  name?: string
}

export interface SpreadshopProductTypesResponse {
  productTypes?: SpreadshopProductType[]
}

export interface SpreadshopSellable {
  sellableId: string
  productTypeId?: string | number
  name?: string
  price?: { formatted?: string; vatIncluded?: number; amount?: number | string }
  previewImage?: { url?: string }
  ideaId?: string | number
}

export interface SpreadshopSellablesResponse {
  sellables?: unknown[]
  count?: number | string
  totalCount?: number | string
  limit?: number | string
  offset?: number | string
  hasMore?: boolean
}

export type MerchFetchLike = <T>(
  url: string,
  options?: { headers?: Record<string, string>; timeout?: number; signal?: AbortSignal },
) => Promise<T>

export interface SyncMerchOptions {
  db?: typeof defaultDb
  signal?: AbortSignal
  clock?: () => number
  fetchImpl?: MerchFetchLike
  /** Ownership/cancellation fence invoked before DB mutations. */
  assertActive?: () => Promise<void>
  /** Transactional ownership-fenced DB write executor (verifies active lease inside SQLite write tx). */
  runOwnedWrite?: <T>(work: (tx: typeof defaultDb) => Promise<T>) => Promise<T>
}

export interface ParsedMerchFeed {
  validItems: Array<SpreadshopSellable & { sellableId: string; imageUrl: string; priceAmount: number }>
  rawCount: number
  malformedCount: number
  duplicateIdCount: number
  totalCount: number | null
  limit: number | null
  offset: number
  isTruncated: boolean
  hasAuthoritativeTotalCount: boolean
  completenessReasons: string[]
}

function parseNonNegativeInt(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : null
  }
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const parsed = Number(raw.trim())
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
  }
  return null
}

function parseRequiredNonNegativePrice(raw: unknown): { valid: boolean; value: number } {
  if (raw === undefined || raw === null || raw === '') {
    return { valid: false, value: 0 }
  }
  const num = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw.trim()) : Number.NaN
  if (!Number.isFinite(num) || num < 0) {
    return { valid: false, value: 0 }
  }
  return { valid: true, value: Math.round(num) }
}

function isValidHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (!trimmed || /\s/.test(trimmed)) return false
  try {
    const parsed = new URL(trimmed)
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.length > 0
  } catch {
    return false
  }
}

/**
 * Parses and validates a Spreadshop sellables response, separating valid unique items from
 * malformed entries and duplicate IDs, and evaluating authoritative completeness evidence
 * (pagination metadata, total count, offset, truncation flags) before any deactivation is allowed.
 */
export function parseAndValidateMerchFeed(response: unknown): ParsedMerchFeed | null {
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    return null
  }
  const res = response as Record<string, unknown>
  if (!Array.isArray(res.sellables)) {
    return null
  }

  const rawSellables = res.sellables
  const rawCount = rawSellables.length
  const completenessReasons: string[] = []
  let paginationMalformed = false

  const hasCountField = res.count !== undefined && res.count !== null
  const hasTotalCountField = res.totalCount !== undefined && res.totalCount !== null
  const parsedCount = hasCountField ? parseNonNegativeInt(res.count) : null
  const parsedTotalCount = hasTotalCountField ? parseNonNegativeInt(res.totalCount) : null

  if (hasCountField && parsedCount === null) {
    paginationMalformed = true
    completenessReasons.push('ogiltigt count-värde i Spreadshop-svaret')
  }
  if (hasTotalCountField && parsedTotalCount === null) {
    paginationMalformed = true
    completenessReasons.push('ogiltigt totalCount-värde i Spreadshop-svaret')
  }
  if (parsedCount !== null && parsedTotalCount !== null && parsedCount !== parsedTotalCount) {
    paginationMalformed = true
    completenessReasons.push(`motstridiga totalantal (count=${parsedCount}, totalCount=${parsedTotalCount})`)
  }

  const totalCount = paginationMalformed ? null : (parsedCount ?? parsedTotalCount)

  const hasLimitField = res.limit !== undefined && res.limit !== null
  const parsedLimit = hasLimitField ? parseNonNegativeInt(res.limit) : null
  if (hasLimitField && (parsedLimit === null || parsedLimit === 0)) {
    paginationMalformed = true
    completenessReasons.push('ogiltigt limit-värde i Spreadshop-svaret')
  }
  const limit = parsedLimit

  const hasOffsetField = res.offset !== undefined && res.offset !== null
  const parsedOffset = hasOffsetField ? parseNonNegativeInt(res.offset) : 0
  if (hasOffsetField && parsedOffset === null) {
    paginationMalformed = true
    completenessReasons.push('ogiltigt offset-värde i Spreadshop-svaret')
  }
  const offset = parsedOffset ?? 0

  if (res.hasMore !== undefined && typeof res.hasMore !== 'boolean') {
    paginationMalformed = true
    completenessReasons.push('ogiltigt hasMore-värde i Spreadshop-svaret')
  }
  const hasMore = res.hasMore === true

  const validItems: Array<SpreadshopSellable & { sellableId: string; imageUrl: string; priceAmount: number }> = []
  const seenIds = new Set<string>()
  let malformedCount = 0
  let duplicateIdCount = 0

  for (const entry of rawSellables) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      malformedCount += 1
      continue
    }
    const item = entry as Record<string, unknown>
    const rawId = typeof item.sellableId === 'string' ? item.sellableId.trim() : ''
    const hasInvalidName = item.name !== undefined && item.name !== null && typeof item.name !== 'string'
    const hasInvalidTypeId =
      item.productTypeId !== undefined &&
      item.productTypeId !== null &&
      typeof item.productTypeId !== 'string' &&
      !(typeof item.productTypeId === 'number' && Number.isFinite(item.productTypeId))
    const previewImage = item.previewImage && typeof item.previewImage === 'object' && !Array.isArray(item.previewImage)
      ? (item.previewImage as Record<string, unknown>)
      : null
    const imageUrl = previewImage?.url
    const priceObj = item.price && typeof item.price === 'object' && !Array.isArray(item.price)
      ? (item.price as Record<string, unknown>)
      : null
    const parsedPrice = parseRequiredNonNegativePrice(priceObj?.amount)

    if (!rawId || hasInvalidName || hasInvalidTypeId || !isValidHttpUrl(imageUrl) || !parsedPrice.valid) {
      malformedCount += 1
      continue
    }

    if (seenIds.has(rawId)) {
      duplicateIdCount += 1
      continue
    }
    seenIds.add(rawId)

    const safeName = typeof item.name === 'string' && item.name.trim().length > 0 ? item.name.trim() : undefined

    validItems.push({
      ...(item as unknown as SpreadshopSellable),
      sellableId: rawId,
      name: safeName,
      imageUrl: imageUrl.trim(),
      priceAmount: parsedPrice.value,
    })
  }

  let isTruncated = false

  if (offset > 0) {
    isTruncated = true
    completenessReasons.push(`flödet började på offset ${offset} istället för 0`)
  }
  if (hasMore) {
    isTruncated = true
    completenessReasons.push('flödet indikerade fler sidor (hasMore=true)')
  }
  if (totalCount !== null && rawCount < totalCount) {
    isTruncated = true
    completenessReasons.push(`flödet var trunkerat (${rawCount} av ${totalCount} artiklar returnerades)`)
  }
  if (totalCount !== null && rawCount > totalCount) {
    paginationMalformed = true
    completenessReasons.push(`flödet innehöll fler poster (${rawCount}) än angivet totalantal (${totalCount})`)
  }
  if (limit !== null && limit > 0 && rawCount > limit) {
    paginationMalformed = true
    completenessReasons.push(`flödet innehöll fler poster (${rawCount}) än sidgränsen (${limit})`)
  }
  if (limit !== null && limit > 0 && totalCount === null && rawCount >= limit) {
    isTruncated = true
    completenessReasons.push(`flödet nådde sidgränsen (${limit}) utan totalantal`)
  }
  if (malformedCount > 0) {
    completenessReasons.push(`${malformedCount} ogiltiga eller ofullständiga artiklar i flödet`)
  }
  if (duplicateIdCount > 0) {
    completenessReasons.push(`${duplicateIdCount} duplicerade artikel-ID:n i flödet`)
  }

  const hasAuthoritativeTotalCount =
    !paginationMalformed &&
    totalCount !== null &&
    offset === 0 &&
    !hasMore &&
    rawCount === totalCount

  if (!paginationMalformed && !isTruncated && totalCount === null) {
    completenessReasons.push('Spreadshop-svaret saknar fullständigt totalantal (count)')
  }

  return {
    validItems,
    rawCount,
    malformedCount,
    duplicateIdCount,
    totalCount,
    limit,
    offset,
    isTruncated,
    hasAuthoritativeTotalCount,
    completenessReasons,
  }
}

export function resolveMerchCategory(nameSv: string, nameEn: string): { sv: string; en: string } {
  const svLow = (nameSv || '').toLowerCase()
  const enLow = (nameEn || '').toLowerCase()
  const combined = `${svLow} ${enLow}`

  if (/keps|mössa|hatt|fiskarhatt|cap|beanie|hat|bucket/i.test(combined)) {
    return { sv: 'Huvudbonader', en: 'Headwear' }
  }
  if (/mugg|flaska|vattenflaska|matlåda|underlägg|förkläde|mug|bottle|apron|lunchbox|coaster/i.test(combined)) {
    return { sv: 'Muggar & Kök', en: 'Mugs & Kitchen' }
  }
  if (/knapp|pin|klistermärke|sticker|kudde|cushion|musmatta|mousepad|kasse|påse|ryggsäck|väska|tote|backpack|bag/i.test(combined)) {
    return { sv: 'Accessoarer & Hem', en: 'Accessories & Home' }
  }
  if (/baby|bodysuit|onesie|tonåring|teen|junior|kids/i.test(combined) || (svLow.includes('barn') && !svLow.includes('baddräkt'))) {
    return { sv: 'Barn & Baby', en: 'Kids & Baby' }
  }
  return { sv: 'Kläder & Mode', en: 'Apparel & Clothing' }
}

// Omfattande uppslagstabell för Spreadshop-produkttyper
const KNOWN_PRODUCT_TYPES: Record<string, { sv: string; en: string }> = {
  '813': { sv: 'Ekologisk premium-T-shirt dam', en: "Women's Standard T-Shirt" },
  '141': { sv: 'Förkläde', en: 'Apron' },
  '725': { sv: 'T-shirt tonåring', en: 'Teen T-Shirt Classic' },
  '1007': { sv: 'Kontrastluvtröja', en: 'Kontrast-Kapuzenpullover' },
  '949': { sv: 'Enfärgad mugg', en: 'Colored Mug' },
  '6': { sv: 'T-shirt herr', en: 'Männer Basis-T-Shirt' },
  '631': { sv: 'T-shirt dam', en: 'Frauen Basis-T-Shirt' },
  '560': { sv: 'Baby Premium kortärmad bodysuit', en: 'Babys Body' },
  '1089': { sv: 'Jerseymössa', en: 'Unisex Jersey Beanie' },
  '1183': { sv: 'Vintage-T-shirt herr', en: "Men's Spray Dye T-Shirt with Raw-cut trims" },
  '127': { sv: 'Små knappar 25 mm (5-pack)', en: 'Small Buttons 25mm' },
  '125': { sv: 'Stora knappar 56 mm (5-pack)', en: 'Large Buttons 56mm' },
  '1088': { sv: 'Basebollinne herr', en: 'Männer Basketball-Trikot' },
  '1413': { sv: 'Soffkudde med stoppning 45 x 45 cm', en: 'Sofa Pillow' },
  '1435': { sv: 'Matlåda', en: 'Lunchbox' },
  '1459': { sv: 'Klistermärke storlek S (10 x 10 cm)', en: 'Sticker 10x10cm' },
  '1464': { sv: 'Fiskarhatt', en: 'Bucket Hat' },
  '15': { sv: 'Basebollkeps', en: 'Baseball Cap' },
  '1515': { sv: 'JAKO matchlinne Center 2.0', en: 'JAKO Trikot Center 2.0' },
  '1614': { sv: 'Softshelljacka dam', en: "Women's Softshell Jacket" },
  '1615': { sv: 'Softshelljacka unisex', en: 'Unisex Softshell Jacket' },
  '2963': { sv: 'Hoodie unisex oversize kraftig', en: 'Oversized Unisex Hoodie' },
  '3109': { sv: 'Ledig vintagekeps', en: 'Vintage Cap' },
  '4249': { sv: 'Bikini för dam', en: "Women's Bikini" },
  '4250': { sv: 'Baddräkt för dam', en: "Women's Swimsuit" },
  '996': { sv: 'Underlägg (4-pack)', en: 'Coasters (set of 4)' },
}

const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept': 'application/json, text/plain, */*',
  'Referer': 'https://det-7e-gunget.myspreadshop.se/',
}

function createDefaultFetch(): MerchFetchLike {
  return async <T>(
    url: string,
    options?: { headers?: Record<string, string>; timeout?: number; signal?: AbortSignal },
  ): Promise<T> => {
    if (options?.signal?.aborted) {
      throw Object.assign(new Error('Merch-hämtningen avbröts före nätverksanrop.'), { name: 'AbortError' })
    }
    const controller = new AbortController()
    const timeoutMs = options?.timeout ?? 10_000
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const onExternalAbort = () => controller.abort()
    options?.signal?.addEventListener('abort', onExternalAbort, { once: true })

    try {
      const res = await fetch(url, {
        headers: options?.headers,
        signal: controller.signal,
      })
      if (!res.ok) {
        throw new Error(`Spreadshop svarade med HTTP ${res.status}`)
      }
      return (await res.json()) as T
    } finally {
      clearTimeout(timer)
      options?.signal?.removeEventListener('abort', onExternalAbort)
    }
  }
}

export async function syncMerchFromSpreadshop(options?: SyncMerchOptions): Promise<SyncResult> {
  const dbInstance = options?.db ?? defaultDb
  const runOwnedWrite = options?.runOwnedWrite ?? (<T>(work: (tx: typeof defaultDb) => Promise<T>) => work(dbInstance))
  const syncedAt = options?.clock ? options.clock() : Date.now()
  const syncedDate = new Date(syncedAt)
  const fetchImpl = options?.fetchImpl ?? createDefaultFetch()

  try {
    // 1. Bygg produkttypsmappning från känd lista och befintlig databas
    const mapSv: Record<string, string> = {}
    const mapEn: Record<string, string> = {}

    for (const [id, names] of Object.entries(KNOWN_PRODUCT_TYPES)) {
      mapSv[id] = names.sv
      mapEn[id] = names.en
    }

    try {
      const dbTypes = await dbInstance
        .select({
          productTypeId: merchProducts.productTypeId,
          typeSv: merchProducts.typeSv,
          typeEn: merchProducts.typeEn,
        })
        .from(merchProducts)
      for (const row of dbTypes) {
        const id = String(row.productTypeId)
        if (row.typeSv && !mapSv[id]) mapSv[id] = String(row.typeSv)
        if (row.typeEn && !mapEn[id]) mapEn[id] = String(row.typeEn)
      }
    } catch {
      // Ignore db type lookup errors if table is empty or initializing
    }

    // Försök hämta färska produkttyper från Spreadshop om de är tillgängliga (tyst fallback vid 403)
    try {
      const [svRes, enRes] = await Promise.all([
        fetchImpl<SpreadshopProductTypesResponse>(
          'https://det-7e-gunget.myspreadshop.se/api/v1/shops/1553619/productTypes?locale=sv_SE&limit=1000',
          {
            headers: BROWSER_HEADERS,
            timeout: 4000,
            signal: options?.signal,
          },
        ).catch(() => null),
        fetchImpl<SpreadshopProductTypesResponse>(
          'https://det-7e-gunget.myspreadshop.se/api/v1/shops/1553619/productTypes?locale=en_US&limit=1000',
          {
            headers: BROWSER_HEADERS,
            timeout: 4000,
            signal: options?.signal,
          },
        ).catch(() => null),
      ])

      if (Array.isArray(svRes?.productTypes)) {
        for (const p of svRes.productTypes) {
          if (p?.id && p?.name) mapSv[String(p.id)] = p.name
        }
      }
      if (Array.isArray(enRes?.productTypes)) {
        for (const p of enRes.productTypes) {
          if (p?.id && p?.name) mapEn[String(p.id)] = p.name
        }
      }
    } catch {
      // Ignore product type fetching error
    }

    // 2. Hämta live sellables från Spreadshop (limit=1000 för att undvika oavsiktlig standardpaginering)
    const sellablesRes = await fetchImpl<SpreadshopSellablesResponse>(
      'https://det-7e-gunget.myspreadshop.se/api/v1/shops/1553619/sellables?limit=1000',
      {
        headers: BROWSER_HEADERS,
        timeout: 10_000,
        signal: options?.signal,
      },
    )

    const parsedFeed = parseAndValidateMerchFeed(sellablesRes)
    if (!parsedFeed) {
      return {
        success: false,
        totalItems: 0,
        upsertedCount: 0,
        deactivatedCount: 0,
        completenessVerified: false,
        completenessReasons: ['Ogiltigt svarsformat från Spreadshop'],
        malformedCount: 0,
        duplicateIdCount: 0,
        writeFailures: 0,
        cleanupErrors: 0,
        syncedAt,
        error: 'Spreadshop returnerade ett ogiltigt svarsformat.',
      }
    }

    if (parsedFeed.validItems.length === 0) {
      return {
        success: false,
        totalItems: 0,
        upsertedCount: 0,
        deactivatedCount: 0,
        completenessVerified: false,
        completenessReasons: parsedFeed.completenessReasons,
        malformedCount: parsedFeed.malformedCount,
        duplicateIdCount: parsedFeed.duplicateIdCount,
        writeFailures: 0,
        cleanupErrors: 0,
        syncedAt,
        error: 'Inga giltiga artiklar returnerades från Spreadshop',
      }
    }

    // Läs befintliga aktiva produkter före skrivning
    const existingActiveRows = await dbInstance
      .select({ id: merchProducts.id })
      .from(merchProducts)
      .where(eq(merchProducts.isActive, true))

    const activeSellableIds = new Set<string>()
    let upsertedCount = 0
    let writeFailures = 0

    // 3. Upsert unika giltiga artiklar i databasen (ownership-fenced per skrivning)
    for (const item of parsedFeed.validItems) {
      await options?.assertActive?.()
      if (options?.signal?.aborted) {
        throw Object.assign(new Error('Merch-synkroniseringen avbröts.'), { name: 'AbortError' })
      }
      const typeIdStr = String(item.productTypeId ?? '')
      const sellableIdStr = item.sellableId
      activeSellableIds.add(sellableIdStr)

      const nameSv = mapSv[typeIdStr] || item.name || 'Officiell Band-merch'
      const nameEn = mapEn[typeIdStr] || item.name || 'Official Band Merch'
      const categories = resolveMerchCategory(nameSv, nameEn)
      const priceAmount = item.priceAmount
      const priceStr = `${priceAmount} kr`
      const imageUrl = item.imageUrl

      // Bygg Spreadshop deep link URL
      const rawName = item.name || 'det 7e gunget'
      const slug = rawName
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/7:e/g, '7e')
        .replace(/[^a-z0-9]+/g, '+')
        .replace(/^\+|\+$/g, '') || 'det+7e+gunget'

      const ideaId = item.ideaId ? `-A${item.ideaId}` : ''
      const pt = item.productTypeId ? `productType=${item.productTypeId}` : ''
      const sellable = `sellable=${sellableIdStr}`
      const query = [pt, sellable].filter(Boolean).join('&')
      const productUrl = `https://det-7e-gunget.myspreadshop.se/${slug}${ideaId}${query ? '?' + query : ''}`

      try {
        await runOwnedWrite(async (tx) => {
          await tx
            .insert(merchProducts)
            .values({
              id: sellableIdStr,
              productTypeId: typeIdStr,
              name: item.name || 'Det 7:e gunget',
              typeSv: nameSv,
              typeEn: nameEn,
              categorySv: categories.sv,
              categoryEn: categories.en,
              price: priceStr,
              priceAmount,
              currency: 'SEK',
              imageUrl,
              productUrl,
              isActive: true,
              lastSyncedAt: syncedDate,
              createdAt: syncedDate,
              updatedAt: syncedDate,
            })
            .onConflictDoUpdate({
              target: merchProducts.id,
              set: {
                productTypeId: typeIdStr,
                name: item.name || 'Det 7:e gunget',
                typeSv: nameSv,
                typeEn: nameEn,
                categorySv: categories.sv,
                categoryEn: categories.en,
                price: priceStr,
                priceAmount,
                currency: 'SEK',
                imageUrl,
                productUrl,
                isActive: true,
                lastSyncedAt: syncedDate,
                updatedAt: syncedDate,
              },
            })
        })
        upsertedCount += 1
      } catch (itemErr: unknown) {
        if (
          itemErr instanceof Error &&
          (itemErr.name === 'JobOwnershipLostError' || itemErr.name === 'AbortError')
        ) {
          throw itemErr
        }
        writeFailures += 1
        console.error(
          `[MerchSync] Kunde inte spara artikel ${sellableIdStr}:`,
          sanitizeJobErrorMessage(itemErr),
        )
      }
    }

    if (upsertedCount === 0) {
      return {
        success: false,
        totalItems: parsedFeed.validItems.length,
        upsertedCount: 0,
        deactivatedCount: 0,
        completenessVerified: false,
        completenessReasons: [...parsedFeed.completenessReasons, 'inga artiklar kunde sparas'],
        malformedCount: parsedFeed.malformedCount,
        duplicateIdCount: parsedFeed.duplicateIdCount,
        writeFailures,
        cleanupErrors: 0,
        syncedAt,
        error: 'Inga merch-artiklar kunde skrivas till databasen.',
      }
    }

    // 4. Pålitlig fullständighetskontroll innan inaktivering (H3):
    // Kräv auktoritativt totalantal (offset=0, rawCount===count, ej trunkerat) samt
    // noll skrivfel, noll ogiltiga poster och noll duplicerade ID:n innan produkter inaktiveras.
    const completenessReasons = [...parsedFeed.completenessReasons]
    if (writeFailures > 0) {
      completenessReasons.push(`${writeFailures} artiklar misslyckades att sparas`)
    }

    const completenessVerified =
      parsedFeed.hasAuthoritativeTotalCount &&
      !parsedFeed.isTruncated &&
      parsedFeed.malformedCount === 0 &&
      parsedFeed.duplicateIdCount === 0 &&
      writeFailures === 0

    const missingActiveIds = existingActiveRows
      .map((row) => String(row.id))
      .filter((id) => !activeSellableIds.has(id))

    let deactivatedCount = 0
    let cleanupErrors = 0
    let deactivationSkipped = false
    const warnings: string[] = []

    if (missingActiveIds.length > 0 && !completenessVerified) {
      deactivationSkipped = true
      warnings.push(
        `Inaktivering av ${missingActiveIds.length} befintliga produkter hoppades över eftersom fullständigheten inte kunde bekräftas (${completenessReasons.join('; ')}).`,
      )
    } else if (missingActiveIds.length > 0 && completenessVerified) {
      for (const id of missingActiveIds) {
        await options?.assertActive?.()
        if (options?.signal?.aborted) {
          throw Object.assign(new Error('Merch-synkroniseringen avbröts.'), { name: 'AbortError' })
        }
        try {
          await runOwnedWrite(async (tx) => {
            await tx
              .update(merchProducts)
              .set({ isActive: false, updatedAt: syncedDate })
              .where(eq(merchProducts.id, id))
          })
          deactivatedCount += 1
        } catch (deactivateErr: unknown) {
          if (
            deactivateErr instanceof Error &&
            (deactivateErr.name === 'JobOwnershipLostError' || deactivateErr.name === 'AbortError')
          ) {
            throw deactivateErr
          }
          cleanupErrors += 1
          console.error(
            `[MerchSync] Kunde inte inaktivera artikel ${id}:`,
            sanitizeJobErrorMessage(deactivateErr),
          )
        }
      }
      if (cleanupErrors > 0) {
        warnings.push(`${cleanupErrors} utgångna artiklar kunde inte inaktiveras.`)
      }
    } else if (!completenessVerified) {
      warnings.push(
        `Merch-flödet sparades men fullständigheten var osäker (${completenessReasons.join('; ')}).`,
      )
    }

    // 5. Uppdatera last_merch_sync i site_settings (fenced inside write transaction)
    await options?.assertActive?.()
    if (options?.signal?.aborted) {
      throw Object.assign(new Error('Merch-synkroniseringen avbröts.'), { name: 'AbortError' })
    }
    await runOwnedWrite(async (tx) => {
      await tx
        .insert(siteSettings)
        .values({
          key: 'last_merch_sync',
          value: String(syncedAt),
          createdAt: syncedDate,
          updatedAt: syncedDate,
        })
        .onConflictDoUpdate({
          target: siteSettings.key,
          set: {
            value: String(syncedAt),
            updatedAt: syncedDate,
          },
        })
    })

    const isPartial =
      !completenessVerified ||
      writeFailures > 0 ||
      cleanupErrors > 0 ||
      deactivationSkipped ||
      parsedFeed.malformedCount > 0 ||
      parsedFeed.duplicateIdCount > 0

    return {
      success: true,
      partial: isPartial,
      totalItems: parsedFeed.validItems.length,
      upsertedCount,
      deactivatedCount,
      deactivationSkipped,
      completenessVerified,
      completenessReasons,
      malformedCount: parsedFeed.malformedCount,
      duplicateIdCount: parsedFeed.duplicateIdCount,
      writeFailures,
      cleanupErrors,
      syncedAt,
      warning: warnings.length > 0 ? warnings.join(' ') : undefined,
    }
  } catch (err: unknown) {
    if (
      err instanceof Error &&
      (err.name === 'JobOwnershipLostError' || err.name === 'AbortError')
    ) {
      throw err
    }
    const safeErr = sanitizeJobErrorMessage(err)
    console.error('[MerchSync] Fel vid synkronisering från Spreadshop:', safeErr)
    return {
      success: false,
      totalItems: 0,
      upsertedCount: 0,
      deactivatedCount: 0,
      completenessVerified: false,
      completenessReasons: [],
      malformedCount: 0,
      duplicateIdCount: 0,
      writeFailures: 0,
      cleanupErrors: 0,
      syncedAt,
      error: safeErr,
    }
  }
}
