export function getServerErrorMessage(err: unknown, fallback = 'Ett oväntat fel uppstod'): string {
  if (err instanceof Error && err.message) {
    return err.message
  }
  if (err && typeof err === 'object' && 'message' in err) {
    const msg = (err as { message?: unknown }).message
    if (typeof msg === 'string' && msg) return msg
  }
  if (typeof err === 'string' && err) {
    return err
  }
  return fallback
}
