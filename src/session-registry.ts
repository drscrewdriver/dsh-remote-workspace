/**
 * session-registry.ts -- the Session OBJECTS this host has published, by id.
 *
 * A Host's `toolExecHosts.selectionOf(session)` and `.set(session, target)` take the
 * Session itself, never its id: handed a string the real service throws (findings 18).
 * The browser bridge only receives a sessionId from the page, so it needs the object
 * the Host already published. This is one small map fed by the admission tracker --
 * not a second source of truth: an id nobody published has no entry, and callers treat
 * that as 'no claim' instead of guessing.
 * @module
 */
import { sessionIdOf } from './session-hooks.ts'

/** What the admission tracker and the browser bridge share: one map per plugin mount. */
export interface SessionRegistry {
  /** Record the Host's own Session object under the id it carries. */
  remember(session: unknown): void
  /** The published object for a session id, or undefined when the Host never named it. */
  objectOf(id: string): unknown
}

export function createSessionRegistry(): SessionRegistry {
  const byId = new Map<string, unknown>()
  return {
    remember(session: unknown): void {
      const id = sessionIdOf(session)
      if (id !== null) byId.set(id, session)
    },
    objectOf(id: string): unknown {
      return byId.get(id)
    },
  }
}
