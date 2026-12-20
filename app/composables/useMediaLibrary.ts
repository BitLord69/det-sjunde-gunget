import type { getLibraryAsset, getLibraryUsage } from '../../server/utils/media/library'
import { createLatestSelectionGuard } from '~/utils/async-selection-guard'

type StoredAsset = Awaited<ReturnType<typeof getLibraryAsset>>
export type LibraryItem = Omit<StoredAsset, 'createdAt'> & { createdAt: string }
type Usage = Awaited<ReturnType<typeof getLibraryUsage>>
interface Catalogue {
  items: LibraryItem[]
  hasMore: boolean
}

function failure(error: unknown) {
  const status = (error as { statusCode?: number })?.statusCode
  if (status === 401) return 'Din inloggning har gått ut. Logga in igen.'
  if (status === 404) return 'Filen finns inte längre i registret.'
  if (status === 400) return 'Kontrollera sökningen och försök igen.'
  return 'Kunde inte läsa medieregistret just nu.'
}

export function useMediaLibrary() {
  const base = '/api/admin/media/assets'
  const filters = reactive({ q: '', type: 'all', usage: 'all', status: 'all', sort: 'newest' })
  const page = ref(1)
  const items = shallowRef<LibraryItem[]>([])
  const hasMore = ref(false)
  const loading = ref(true)
  const error = ref('')
  const selected = ref('')
  const asset = shallowRef<LibraryItem>()
  const usage = shallowRef<Usage>()
  const detailError = ref('')
  const usageError = ref('')
  const catalogue = createLatestSelectionGuard()
  const details = createLatestSelectionGuard()
  let timer: ReturnType<typeof setTimeout> | undefined
  let listRequest: AbortController | undefined
  let detailRequest: AbortController | undefined

  function clearSelection() {
    details.invalidate()
    detailRequest?.abort()
    selected.value = ''
    asset.value = undefined
    usage.value = undefined
    detailError.value = ''
    usageError.value = ''
  }

  async function select(id: string) {
    clearSelection()
    selected.value = id
    const token = details.begin()
    detailRequest = new AbortController()
    const options = { signal: detailRequest.signal, retry: 0, timeout: 20000 }
    const url = base + '/' + encodeURIComponent(id)
    try {
      const result = await $fetch<LibraryItem>(url, options)
      if (!token.isCurrent()) return
      asset.value = result
      items.value = items.value.map(item => item.id === id ? result : item)
    } catch (err) {
      if (token.isCurrent()) detailError.value = failure(err)
      return
    }
    try {
      const result = await $fetch<Usage>(url + '/usage', options)
      if (token.isCurrent()) usage.value = result
    } catch (err) {
      if (token.isCurrent()) usageError.value = failure(err)
    }
  }

  function load(nextPage = 1, delay = 0) {
    clearTimeout(timer)
    listRequest?.abort()
    const token = catalogue.begin()
    clearSelection()
    loading.value = true
    error.value = ''
    page.value = nextPage
    items.value = []
    hasMore.value = false
    timer = setTimeout(async () => {
      listRequest = new AbortController()
      try {
        const data = await $fetch<Catalogue>(base, {
          query: { ...filters, q: filters.q.trim(), page: nextPage, limit: 24 },
          retry: 0, signal: listRequest.signal, timeout: 20000,
        })
        if (!token.isCurrent()) return
        items.value = data.items
        hasMore.value = data.hasMore
        if (data.items[0] && window.matchMedia('(min-width: 768px)').matches) {
          void select(data.items[0].id)
        }
      } catch (err) {
        if (token.isCurrent()) error.value = failure(err)
      } finally {
        if (token.isCurrent()) loading.value = false
      }
    }, delay)
  }

  watch(() => filters.q, () => load(1, 300))
  watch(() => [filters.type, filters.usage, filters.status, filters.sort], () => load())
  onMounted(() => load())
  onBeforeUnmount(() => {
    clearTimeout(timer)
    catalogue.dispose()
    details.dispose()
    listRequest?.abort()
    detailRequest?.abort()
  })
  async function renameAsset(id: string, displayName: string | null) {
    const updated = await $fetch<LibraryItem>(base + '/' + encodeURIComponent(id), {
      method: 'PATCH',
      body: { displayName },
      retry: 0,
      timeout: 20000,
    })
    if (selected.value === id) {
      asset.value = updated
    }
    items.value = items.value.map(item => item.id === id ? updated : item)
    return updated
  }

  return { filters, page, items, hasMore, loading, error, selected, asset, usage,
    detailError, usageError, load, select, renameAsset }
}
