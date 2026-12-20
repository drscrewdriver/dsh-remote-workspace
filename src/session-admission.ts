/**
 * session-admission.ts -- put a session under the workspace its cwd names, once.
 *
 * Phase 4 (plan task_30/31). Two rules this module exists to keep:
 *
 *   1. A local session is never touched. A cwd outside every binding is a
 *      pass-through -- binding on a guess would move a user's files mid-turn.
 *   2. A failed selection is a REJECTION with its cause, never a fallback to
 *      local: silently continuing in the wrong place is the one outcome worse
 *      than stopping.
 *
 * Around those, three bookkeeping rules keep concurrent steps honest:
 *
 *   a. One in-flight selection per session. Twenty steps arriving together
 *      share the first answer instead of racing twenty selections.
 *   b. A reply belongs to the session that asked. Each selection captures the
 *      session id and a generation; when the session has moved on (disposed, or
 *      a newer question took its place) the late reply is DROPPED, not applied.
 *   c. Nothing here throws. The hooks run inside the host's step path, so every
 *      failure is a value with a sentence a human can act on.
 */
import { decideBind, type SessionBindingTarget } from './session-binding.ts'

/** What the host answers for `set(session, {host, cwd})`. */
export interface SelectOutcome {
  readonly ok: boolean
  readonly error?: string
}

/** Everything the admission needs from the host; all of it is a value, never a class. */
export interface AdmissionPorts {
  /** The binding whose placeholder contains the cwd, or null when none does. */
  readonly match: (cwd: unknown) => SessionBindingTarget | null
  /** The workspace id the session currently holds, if any. */
  readonly selectionOf: (sessionId: string) => unknown
  /** The workspace ids that still exist; a selection outside it names a removed host. */
  readonly knownWorkspaceIds?: () => readonly string[] | ReadonlySet<string>
  /** Ask the host to select the binding's host+root for this session. */
  readonly select: (sessionId: string, target: SessionBindingTarget) => SelectOutcome | void | Promise<SelectOutcome | void>
  /** Whether the session still exists; absent means "assume it does". */
  readonly isLive?: (sessionId: string) => boolean
}

export type AdmissionAction = 'none' | 'skip' | 'bind' | 'reject'

/** One answer to "may this step run?". `dropped` marks a reply that came too late. */
export interface AdmissionOutcome {
  readonly action: AdmissionAction
  readonly bindingId: string | null
  readonly ok: boolean
  readonly reason: string
  readonly error?: string
  readonly dropped?: boolean
  /** Set only when the action is `reject`; a machine-readable cause. */
  readonly code?: 'workspace-gone'
}

export interface AdmissionStats {
  /** Selections actually handed to the host. */
  selects: number
  /** Steps that joined a selection already in flight. */
  reused: number
  /** Sessions already holding the workspace. */
  skipped: number
  /** Selections the host refused (or that threw). */
  rejected: number
  /** Replies that arrived after the session had moved on. */
  dropped: number
}

export interface Admission {
  /** Decide, and select when needed. Never throws. */
  ensureBound(sessionId: string, cwd: unknown): Promise<AdmissionOutcome>
  /** The last real rejection, as a sentence for a log line or a status row. */
  lastFailure(): string | null
  readonly stats: AdmissionStats
}

/** The pre-step answer for an outcome: `{kind:'reject'}` on failure, nothing on success. */
export function preStepReply(outcome: AdmissionOutcome): { kind: 'reject' } | undefined {
  return outcome.ok ? undefined : { kind: 'reject' }
}

/** A sentence naming the workspace, the cause, and what a human can do about it. */
function describeFailure(target: SessionBindingTarget, error: string): string {
  return (
    `cannot bind workspace \`${target.id}\` (host ${target.host}, root under ${target.placeholder}): ${error}`
    + ' -- the session stays where it is; fix the host and retry, no local fallback is attempted'
  )
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  const text = typeof error === 'string' ? error : String(error)
  return text === '' ? 'the host gave no reason' : text
}

interface Flight {
  readonly target: SessionBindingTarget
  readonly promise: Promise<AdmissionOutcome>
}

/**
 * Build one admission over a host. The returned object holds the in-flight map,
 * so a caller must keep it for the life of the plugin, not rebuild it per step.
 * @param ports - the host's answers.
 * @returns the admission, with its counters and its last real failure.
 */
export function createAdmission(ports: AdmissionPorts): Admission {
  const flights = new Map<string, Flight>()
  const generations = new Map<string, number>()
  const stats: AdmissionStats = { selects: 0, reused: 0, skipped: 0, rejected: 0, dropped: 0 }
  let lastFailure: string | null = null

  const apply = async (sessionId: string, target: SessionBindingTarget, generation: number): Promise<AdmissionOutcome> => {
    let answer: SelectOutcome | void
    try {
      answer = await ports.select(sessionId, target)
    } catch (error) {
      answer = { ok: false, error: messageOf(error) }
    }
    const movedOn = generations.get(sessionId) !== generation
    const gone = ports.isLive !== undefined && !ports.isLive(sessionId)
    if (movedOn || gone) {
      stats.dropped += 1
      return {
        action: 'bind',
        bindingId: target.id,
        ok: false,
        dropped: true,
        reason: 'the session moved on before the selection resolved: the reply is dropped',
      }
    }
    if (answer !== undefined && answer.ok === false) {
      const error = answer.error === undefined || answer.error.trim() === '' ? 'the host refused without a reason' : answer.error
      stats.rejected += 1
      lastFailure = describeFailure(target, error)
      return { action: 'bind', bindingId: target.id, ok: false, reason: lastFailure, error }
    }
    return { action: 'bind', bindingId: target.id, ok: true, reason: 'the cwd is under this workspace and the host selected it' }
  }

  return {
    stats,
    lastFailure(): string | null {
      return lastFailure
    },
    async ensureBound(sessionId: string, cwd: unknown): Promise<AdmissionOutcome> {
      const id = typeof sessionId === 'string' ? sessionId.trim() : ''
      // A cwd that is not a path names no workspace: the session runs locally.
      if (id === '' || typeof cwd !== 'string' || cwd.trim() === '') {
        return { action: 'none', bindingId: null, ok: true, reason: 'the session names no directory: it runs locally' }
      }
      const binding = ports.match(cwd)
      const knownIds = ports.knownWorkspaceIds?.()
      const decision = decideBind({
        binding,
        selection: binding === null ? undefined : ports.selectionOf(id),
        knownIds,
      })
      if (decision.action === 'reject') {
        // A session pointing at a removed host stops here: rebinding would move it.
        stats.rejected += 1
        lastFailure = decision.reason
        return { action: 'reject', bindingId: decision.bindingId, ok: false, code: decision.code, reason: decision.reason }
      }
      if (decision.action === 'none') {
        return { action: 'none', bindingId: null, ok: true, reason: decision.reason }
      }
      if (decision.action === 'skip') {
        stats.skipped += 1
        return { action: 'skip', bindingId: decision.bindingId, ok: true, reason: decision.reason }
      }
      const target = binding as SessionBindingTarget
      const inFlight = flights.get(id)
      if (inFlight !== undefined && inFlight.target.id === target.id) {
        stats.reused += 1
        return inFlight.promise
      }
      // A newer question supersedes the older one: its reply becomes a drop.
      const generation = (generations.get(id) ?? 0) + 1
      generations.set(id, generation)
      stats.selects += 1
      const promise = apply(id, target, generation)
      const flight: Flight = { target, promise }
      flights.set(id, flight)
      // Clear the slot only when it still holds this flight: a newer one must survive.
      void promise.then(
        () => { if (flights.get(id) === flight) flights.delete(id) },
        () => { if (flights.get(id) === flight) flights.delete(id) },
      )
      return promise
    },
  }
}
