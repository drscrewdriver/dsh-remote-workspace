/*
 * remote-gate.ts -- one wait, two DIFFERENT ways to end.
 *
 * A Remote call can stop because the caller left (cancelled) or because our own
 * patience ran out (timed out). Those are not the same fact and must never be
 * merged: a timeout says "I stopped waiting", never "the remote command was
 * terminated" -- the host keeps running whatever it started, and claiming
 * otherwise is a lie the UI would repeat to the user. The gate composes the
 * caller's signal with a local deadline, remembers which side fired first, and
 * hands that decision back so each call site can name it honestly.
 */

/** What ended the wait. `open` means it is still running. */
export type GateEnd = 'open' | 'cancelled' | 'timed-out'

export interface GateOptions {
  /** The caller's signal; aborting it is a cancel. */
  readonly signal?: AbortSignal
  /** Local patience in milliseconds; omitted means "wait as long as the host takes". */
  readonly timeoutMs?: number
}

export interface Gate {
  /** Aborted on EITHER side, so a single check covers both. */
  readonly signal: AbortSignal
  /** Which side ended the wait, decided by whichever fired first. */
  end(): GateEnd
  /** Drop the listener and the timer; safe to call more than once. */
  dispose(): void
}

/** The message a call site owes the caller once the gate has ended. */
export interface GateFailure {
  readonly code: 'cancelled' | 'unavailable'
  readonly message: string
}

/**
 * Compose a caller signal with a local deadline.
 *
 * An already-aborted caller signal wins immediately and no timer is armed: a
 * cancelled request must not consume a millisecond of the host's time. The timer
 * is unref'd so a pending deadline never keeps the process alive.
 */
export function openGate(options: GateOptions = {}): Gate {
  const caller = options.signal
  const controller = new AbortController()
  let end: GateEnd = 'open'
  let timer: ReturnType<typeof setTimeout> | undefined

  const onCallerAbort = (): void => {
    if (end !== 'open') return
    end = 'cancelled'
    controller.abort()
  }

  if (caller !== undefined) {
    if (caller.aborted === true) {
      end = 'cancelled'
      controller.abort()
    } else if (typeof caller.addEventListener === 'function') {
      caller.addEventListener('abort', onCallerAbort)
    }
  }

  const timeoutMs = options.timeoutMs
  if (end === 'open' && typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      if (end !== 'open') return
      end = 'timed-out'
      controller.abort()
    }, timeoutMs)
    const holder = timer as { unref?: () => void }
    if (typeof holder.unref === 'function') holder.unref()
  }

  return {
    signal: controller.signal,
    end: () => end,
    dispose() {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      if (caller !== undefined && typeof caller.removeEventListener === 'function') {
        caller.removeEventListener('abort', onCallerAbort)
      }
    },
  }
}

/**
 * The failure a call site reports for an ended gate. A cancel keeps its own code
 * (the caller knows it left); a timeout is `unavailable` and says, in the same
 * sentence, that nothing was terminated remotely.
 */
export function gateFailure(end: GateEnd, what: string, timeoutMs?: number): GateFailure {
  if (end === 'timed-out') {
    const waited = typeof timeoutMs === 'number' && timeoutMs > 0 ? `${timeoutMs}ms` : 'the local deadline'
    return {
      code: 'unavailable',
      message: `the ${what} stopped waiting locally after ${waited}; the remote command was not terminated`,
    }
  }
  return { code: 'cancelled', message: `the ${what} was cancelled before the host answered` }
}
