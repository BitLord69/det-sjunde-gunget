/**
 * Deterministic latest-wins concurrency guard for asynchronous media selection,
 * local image decoding, resolution analysis, and audio/image uploads (Phase 3.2C).
 *
 * Prevents out-of-order async completions from overwriting newer selections,
 * mutating closed/switched forms, showing stale errors, or leaking `blob:` object URLs.
 */

export interface SelectionToken {
  readonly sequence: number
  isCurrent: () => boolean
}

export interface RunLatestOptions<T> {
  onCommit: (value: T) => void | Promise<void>
  /** Invoked when an async operation finishes after being superseded, cancelled, or disposed (e.g. to revoke blob URLs) */
  onStale?: (value: T) => void
  onError?: (err: unknown) => void
  onFinally?: (wasCurrent: boolean) => void
}

export interface LatestSelectionGuard {
  /** Starts a new selection operation and invalidates all earlier in-flight operations. */
  begin: () => SelectionToken
  /** Invalidates all currently in-flight operations (e.g. on removal, reset, modal close, or form switch). */
  invalidate: () => void
  /** Permanently disposes the guard (e.g. on component unmount). */
  dispose: () => void
  /** Returns whether a previously issued token is still the active selection. */
  isCurrent: (token: SelectionToken) => boolean
  /** Runs an async task and commits only if it is still the latest active selection. */
  runLatest: <T>(task: (token: SelectionToken) => Promise<T>, options: RunLatestOptions<T>) => Promise<boolean>
}

export function createLatestSelectionGuard(): LatestSelectionGuard {
  let sequence = 0
  let disposed = false

  const isSeqCurrent = (seq: number): boolean => !disposed && seq === sequence

  const begin = (): SelectionToken => {
    sequence += 1
    const captured = sequence
    return {
      sequence: captured,
      isCurrent: () => isSeqCurrent(captured),
    }
  }

  const invalidate = (): void => {
    sequence += 1
  }

  const dispose = (): void => {
    disposed = true
    sequence += 1
  }

  const isCurrent = (token: SelectionToken): boolean => isSeqCurrent(token.sequence)

  const runLatest = async <T>(
    task: (token: SelectionToken) => Promise<T>,
    options: RunLatestOptions<T>,
  ): Promise<boolean> => {
    const token = begin()
    try {
      const result = await task(token)
      if (!token.isCurrent()) {
        options.onStale?.(result)
        return false
      }
      await options.onCommit(result)
      return true
    } catch (err: unknown) {
      if (token.isCurrent()) {
        options.onError?.(err)
      }
      return false
    } finally {
      options.onFinally?.(token.isCurrent())
    }
  }

  return {
    begin,
    invalidate,
    dispose,
    isCurrent,
    runLatest,
  }
}
