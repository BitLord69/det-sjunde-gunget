import { eq } from 'drizzle-orm'
import { db } from '../db/client'
import { merchProducts } from '../db/schema'
import { sanitizeJobErrorMessage } from '../utils/jobs/auth'
import { runMerchSyncJob } from '../utils/jobs/adapters/merch'
import { applyPublicCacheHeader } from '../utils/publicApi'

interface MerchProduct {
  id: string
  name: string
  typeSv: string
  typeEn: string
  categorySv: string
  categoryEn: string
  price: string
  image: string
  url: string
}

const MERCH_PUBLIC_CACHE_CONTROL = 'public, max-age=120, s-maxage=300, stale-while-revalidate=600'

/**
 * Kept as a backwards-compatible no-op after removing process-local memory cache (CACHE-01).
 * The database table `merch_products` is the single source of truth across serverless instances,
 * and CDN/browser caching is governed solely by HTTP Cache-Control headers.
 */
export function invalidateMerchServerCache() {
  // No process-local cache to invalidate
}

const FALLBACK_MERCH_ITEMS: MerchProduct[] = [
  {
    id: 'w8dZkrLmpBurqyz9gdg8-6-7',
    name: 'Det 7:e gunget',
    typeSv: 'T-shirt herr',
    typeEn: "Men's T-Shirt",
    categorySv: 'Kläder & Mode',
    categoryEn: 'Apparel & Clothing',
    price: '258 kr',
    image: 'https://image.spreadshirtmedia.net/image-server/v1/products/T6A444PA8124PT17X65Y58D359193817W25000H25000/views/1,width=500,height=500,appearanceId=444,crop=list,modelId=22663/den-officiella-logotypen-foer-bluesrockbandet-det-7e-gunget.jpg',
    url: 'https://det-7e-gunget.myspreadshop.se/?sellable=w8dZkrLmpBurqyz9gdg8-6-7',
  },
  {
    id: 'w8dZkrLmpBurqyz9gdg8-1007-22',
    name: 'Det 7:e gunget',
    typeSv: 'Kontrastluvtröja',
    typeEn: 'Contrast Hoodie',
    categorySv: 'Kläder & Mode',
    categoryEn: 'Apparel & Clothing',
    price: '460 kr',
    image: 'https://image.spreadshirtmedia.net/image-server/v1/products/T1007A738PA8165PT17X61Y9D359193817W24000H24000/views/1,width=500,height=500,appearanceId=738,crop=list,modelId=11277/den-officiella-logotypen-foer-bluesrockbandet-det-7e-gunget.jpg',
    url: 'https://det-7e-gunget.myspreadshop.se/?sellable=w8dZkrLmpBurqyz9gdg8-1007-22',
  },
  {
    id: 'w8dZkrLmpBurqyz9gdg8-1435-32',
    name: 'Det 7:e gunget',
    typeSv: 'Matlåda',
    typeEn: 'Lunch Box',
    categorySv: 'Accessoarer',
    categoryEn: 'Accessories',
    price: '220 kr',
    image: 'https://image.spreadshirtmedia.net/image-server/v1/products/T1435A675PA4397PT10X44Y17D359193817W6149H6149/views/1,width=500,height=500,appearanceId=675,crop=list,modelId=12007/den-officiella-logotypen-foer-bluesrockbandet-det-7e-gunget.jpg',
    url: 'https://det-7e-gunget.myspreadshop.se/?sellable=w8dZkrLmpBurqyz9gdg8-1435-32',
  },
  {
    id: 'w8dZkrLmpBurqyz9gdg8-1464-36',
    name: 'Det 7:e gunget',
    typeSv: 'Fiskarhatt',
    typeEn: 'Bucket Hat',
    categorySv: 'Kläder & Mode',
    categoryEn: 'Apparel & Clothing',
    price: '220 kr',
    image: 'https://image.spreadshirtmedia.net/image-server/v1/products/T1464A2PA6606PT32X36Y1D359193817W4777H4777/views/1,width=500,height=500,appearanceId=2,crop=list,modelId=11321/den-officiella-logotypen-foer-bluesrockbandet-det-7e-gunget.jpg',
    url: 'https://det-7e-gunget.myspreadshop.se/?sellable=w8dZkrLmpBurqyz9gdg8-1464-36',
  },
]

export default defineEventHandler(async (event): Promise<MerchProduct[]> => {
  try {
    let items = await db
      .select()
      .from(merchProducts)
      .where(eq(merchProducts.isActive, true))

    // If database is empty, perform initial sync automatically under the shared job lease
    if (items.length === 0) {
      await runMerchSyncJob({
        trigger: 'public_fallback',
        triggeredBy: 'public-merch',
      })
      items = await db
        .select()
        .from(merchProducts)
        .where(eq(merchProducts.isActive, true))
    }

    if (items.length > 0) {
      applyPublicCacheHeader(event, MERCH_PUBLIC_CACHE_CONTROL)

      const shuffled = [...items].sort(() => Math.random() - 0.5)

      const selected: (typeof merchProducts.$inferSelect)[] = []
      const usedTypes = new Set<string>()

      for (const item of shuffled) {
        if (!usedTypes.has(item.productTypeId)) {
          selected.push(item)
          usedTypes.add(item.productTypeId)
        }
      }

      for (const item of shuffled) {
        if (!selected.some((s) => s.id === item.id)) {
          selected.push(item)
        }
      }

      return selected.map((item): MerchProduct => ({
        id: item.id,
        name: item.name,
        typeSv: item.typeSv,
        typeEn: item.typeEn,
        categorySv: item.categorySv || 'Kläder & Mode',
        categoryEn: item.categoryEn || 'Apparel & Clothing',
        price: item.price,
        image: item.imageUrl,
        url: item.productUrl,
      }))
    }
  } catch (err: unknown) {
    console.error('[MerchAPI] Error querying merch_products table:', sanitizeJobErrorMessage(err))
  }

  // Graceful fallback if database query fails or returns empty — NEVER cache publicly!
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return FALLBACK_MERCH_ITEMS
})
