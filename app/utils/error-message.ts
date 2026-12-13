export interface FetchErrorPayload {
  code?: string
  fieldErrors?: Record<string, unknown>
  statusMessage?: string
  message?: string
}

export function getFetchErrorPayload(err: unknown): FetchErrorPayload | null {
  if (!err || typeof err !== 'object' || !('data' in err)) return null
  const outer = (err as { data?: unknown }).data
  if (!outer || typeof outer !== 'object') return null
  const outerRec = outer as { data?: unknown; code?: unknown; fieldErrors?: unknown; statusMessage?: unknown; message?: unknown }
  const inner = outerRec.data && typeof outerRec.data === 'object' ? (outerRec.data as FetchErrorPayload) : null
  return {
    code: typeof inner?.code === 'string' ? inner.code : (typeof outerRec.code === 'string' ? outerRec.code : undefined),
    fieldErrors: inner?.fieldErrors && typeof inner.fieldErrors === 'object'
      ? inner.fieldErrors
      : (outerRec.fieldErrors && typeof outerRec.fieldErrors === 'object' ? (outerRec.fieldErrors as Record<string, unknown>) : undefined),
    statusMessage: typeof outerRec.statusMessage === 'string' ? outerRec.statusMessage : undefined,
    message: typeof outerRec.message === 'string' ? outerRec.message : undefined,
  }
}

export function getErrorMessage(err: unknown, fallback = 'Ett oväntat fel uppstod'): string {
  if (err && typeof err === 'object') {
    const record = err as {
      data?: { statusMessage?: unknown; message?: unknown }
      statusMessage?: unknown
      message?: unknown
    }
    if (typeof record.data?.message === 'string' && record.data.message) {
      return record.data.message
    }
    if (typeof record.data?.statusMessage === 'string' && record.data.statusMessage) {
      return record.data.statusMessage
    }
    if (typeof record.statusMessage === 'string' && record.statusMessage) {
      return record.statusMessage
    }
    if (typeof record.message === 'string' && record.message) {
      return record.message
    }
  }
  if (err instanceof Error && err.message) {
    return err.message
  }
  if (typeof err === 'string' && err) {
    return err
  }
  return fallback
}
