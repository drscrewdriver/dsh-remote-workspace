/**
 * session-hooks.ts -- the two places a session is put under its workspace.
 *
 * Plan task_30: `session/created` and `agent/pre-step` each call `ensureBound`
 * ONCE. The split matters:
 *
 *   - a created session has not asked to run yet, so a failure is a WARNING --
 *     there is no step to reject, and a session that never binds simply stays
 *     local until someone looks.
 *   - a pre-step failure is a REJECTION with the cause attached to the admission
 *     (the host's decision type carries no reason field), never a quiet fallback
 *     to the local working directory.
 *
 * Both handlers tolerate a session shape they do not recognize: an id or a cwd
 * that cannot be read means "leave it alone", because guessing would move a
 * user's files.
 */
import { preStepReply, type Admission } from './session-admission.ts'

/** The parts of a Cordis host this module uses; structurally typed, never imported. */
export interface HookHost {
  on(event: 'session/created', handler: (session: unknown) => unknown): unknown
  readonly logger?: { info?: (message: string) => void; warn?: (message: string) => void }
}

/** The listeners one attach owns, and the way to drop every one of them. */
export interface SessionHooks {
  /** The disposers the host handed back, in registration order. */
  readonly disposers: readonly (() => void)[]
  /** Run every disposer once; safe to call more than once, never throws. */
  dispose(): void
}

/** The readable parts of a session (an Agent's `session` has the same shape). */
export interface SessionLike {
  readonly id?: string
  readonly header?: { readonly cwd?: string }
  readonly cwd?: string
}

/**
 * Read the id a session is known by.
 * @param session - a session, an agent's session, or anything else.
 * @returns the trimmed id, or null when the value does not name one.
 */
export function sessionIdOf(session: unknown): string | null {
  if (typeof session !== 'object' || session === null) return null
  const id = (session as SessionLike).id
  if (typeof id !== 'string') return null
  const trimmed = id.trim()
  return trimmed === '' ? null : trimmed
}

/**
 * Read the working directory a session already carries.
 * @param session - a session whose `header.cwd` (or own `cwd`) is set.
 * @returns the cwd as written, or undefined when the session does not have one.
 */
export function cwdOf(session: unknown): string | undefined {
  if (typeof session !== 'object' || session === null) return undefined
  const record = session as SessionLike
  const header = record.header
  if (typeof header === 'object' && header !== null && typeof header.cwd === 'string') return header.cwd
  return typeof record.cwd === 'string' ? record.cwd : undefined
}

/** The agent payload a pre-step listener receives, as far as this module reads it. */
interface PreStepPayload { readonly agent?: { readonly session?: unknown } }

function sessionOf(payload: PreStepPayload | unknown): unknown {
  if (typeof payload !== 'object' || payload === null) return undefined
  const agent = (payload as PreStepPayload).agent
  if (typeof agent !== 'object' || agent === null) return undefined
  return agent.session
}

/**
 * Attach both hooks, once each. Registration is idempotent in effect: the host
 * calls `apply` once per plugin instance, and a second attach would double the
 * in-flight reuse rather than double the selections.
 * @param host - the context exposing `on` and an optional logger.
 * @param admission - the admission this plugin keeps for its lifetime.
 */
export function attachSessionHooks(host: HookHost, admission: Admission): SessionHooks {
  // Every listener's disposer comes back from `on`; keeping them here is what makes
  // "disable the plugin" mean "no listener left", instead of "hidden until reload".
  const disposers: (() => void)[] = []
  const keep = (returned: unknown): void => {
    if (typeof returned === 'function') disposers.push(returned as () => void)
  }
  keep(host.on('session/created', (session: unknown) => {
    const id = sessionIdOf(session)
    if (id === null) return
    // Returned, not void: an observer (a test, a host) can wait for the answer.
    return admission.ensureBound(id, cwdOf(session)).then((outcome) => {
      if (outcome.ok || outcome.action !== 'bind') return
      host.logger?.warn?.(`[remote-workspace] ${outcome.reason}`)
    })
  }))

  const stepHost = host as unknown as {
    on(event: 'agent/pre-step', handler: (payload: unknown, next: () => Promise<unknown>) => Promise<unknown>): unknown
  }
  keep(stepHost.on('agent/pre-step', async (payload: unknown, next: () => Promise<unknown>) => {
    const session = sessionOf(payload)
    const id = sessionIdOf(session)
    const outcome = await admission.ensureBound(id ?? '', cwdOf(session))
    const reply = preStepReply(outcome)
    if (reply !== undefined) {
      // The host's decision type carries no reason: the sentence lives on the admission.
      host.logger?.warn?.(`[remote-workspace] ${outcome.reason}`)
      return reply
    }
    return next()
  }))

  return {
    disposers,
    dispose(): void {
      while (disposers.length > 0) {
        const dispose = disposers.pop()
        if (dispose === undefined) continue
        try {
          dispose()
        } catch {
          // A disposer that throws has already lost its registration; the rest still run.
        }
      }
    },
  }
}
