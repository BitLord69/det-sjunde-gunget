/**
 * Shared optimistic concurrency utilities for Det 7:e Gunget Admin persistence routes.
 *
 * Guarantees:
 * - Omitted (`undefined`, `null`, `""`) returns `{ mode: 'omitted' }` for backwards compatibility.
 * - Valid ISO string or finite millisecond timestamp returns `{ mode: 'expected', timestampMs, date }`.
 * - Invalid / unparseable values throw `InvalidConcurrencyTokenError` (HTTP 400) and NEVER
 *   silently bypass conditional database updates.
 * - `computeNextUpdatedAt()` guarantees strictly monotonic millisecond timestamps even when
 *   two competing writes occur within the same wall-clock millisecond.
 */

export class InvalidConcurrencyTokenError extends Error {
  statusCode = 400
  code = 'INVALID_EXPECTED_UPDATED_AT'

  constructor(message = 'Ogiltig versionsstämpel (expectedUpdatedAt). Ladda om sidan och försök igen.') {
    super(message)
    this.name = 'InvalidConcurrencyTokenError'
  }
}

export type ParsedExpectedUpdatedAt =
  | { mode: 'omitted' }
  | { mode: 'expected'; timestampMs: number; date: Date }

export function parseExpectedUpdatedAtStrict(raw: unknown): ParsedExpectedUpdatedAt {
  if (raw === undefined || raw === null) {
    return { mode: 'omitted' }
  }

  if (typeof raw === 'string' && raw.trim() === '') {
    return { mode: 'omitted' }
  }

  let ms: number
  if (typeof raw === 'number') {
    ms = raw
  } else if (raw instanceof Date) {
    ms = raw.getTime()
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (/^\d+$/.test(trimmed)) {
      ms = Number(trimmed)
    } else {
      ms = Date.parse(trimmed)
    }
  } else {
    throw new InvalidConcurrencyTokenError()
  }

  if (!Number.isFinite(ms) || ms <= 0) {
    throw new InvalidConcurrencyTokenError()
  }

  return {
    mode: 'expected',
    timestampMs: Math.trunc(ms),
    date: new Date(Math.trunc(ms)),
  }
}

export function computeNextUpdatedAt(currentUpdatedAt: Date | number | null | undefined, nowMs = Date.now()): Date {
  const currentMs =
    currentUpdatedAt instanceof Date
      ? currentUpdatedAt.getTime()
      : typeof currentUpdatedAt === 'number' && Number.isFinite(currentUpdatedAt)
        ? currentUpdatedAt
        : 0

  return new Date(Math.max(nowMs, currentMs + 1))
}
