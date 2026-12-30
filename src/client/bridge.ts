/*
 * client/bridge.ts — the browser half's only way to the Host: one same-origin POST.
 *
 * The client bundle cannot import a Node module, so every call the page needs travels as
 * `{op, ...}` to `/api/remote-workspace` and comes back as one envelope. Two rules:
 *
 *   1. A refusal is an Error with a code, never a silent empty value. An empty host list
 *      would read as "this Host offers nothing", which is a different fact from "the
 *      bridge refused".
 *   2. The Host's own code survives: `unreachable`, `refused`, `unknown-host` are what
 *      the page turns into a sentence, so collapsing them here would lose the message.
 */

/** Where the bridge lives. Mirrors the Host's `ROUTE_PATH`. */
export const BRIDGE_PATH = '/api/remote-workspace'

/** The slice of fetch this module uses; a browser's fetch satisfies it. */
export type FetchLike = (
  input: string,
  init: {
    method: string
    headers: Record<string, string>
    body: string
    credentials: 'same-origin'
  },
) => Promise<{ readonly ok: boolean; readonly status: number; json: () => Promise<unknown> }>

export interface BridgeOptions {
  /** Injected by tests; defaults to the global fetch at call time. */
  readonly fetch?: FetchLike
  readonly path?: string
}

/** The face the flow component consumes. */
export interface BridgeFace {
  readonly listHosts: () => Promise<unknown>
  readonly browse: (host: string, path?: string) => Promise<unknown>
  readonly create: (input: { host: string; root: string; title?: string }) => Promise<unknown>
  /** The Host's binding table; the Session panel decides per session from it. */
  readonly bindings: (sessionId?: string) => Promise<unknown>
  /**
   * Read one bound file. The SESSION names the workspace; the page never sends a root.
   * Optional so a bridge built by an older client half still lists without an editor.
   */
  readonly read?: (sessionId: string, path: string) => Promise<unknown>
  /** Save under the version that was read; a conflict throws with the other side attached. */
  readonly write?: (sessionId: string, path: string, text: string, version: string) => Promise<unknown>
  /** Search under one bound directory; the query is data, never a command. */
  readonly search?: (sessionId: string, path: string, query: string, limit?: number) => Promise<unknown>
  /** Read-only git status for a repo path the session's root owns (or a worktree of it). */
  readonly gitStatus?: (sessionId: string, repoPath: string) => Promise<unknown>
  /** Read-only git diff for the same repo path; the Host truncates at its ceiling. */
  readonly gitDiff?: (sessionId: string, repoPath: string) => Promise<unknown>
  /** v0.2 R5 (B1): the plugin's own fenced ssh terminal, session-scoped like every call. */
  readonly terminalOpen?: (sessionId: string) => Promise<unknown>
  readonly terminalPoll?: (sessionId: string, id: string, cursor: number, waitMs?: number) => Promise<unknown>
  readonly terminalInput?: (sessionId: string, id: string, data: string) => Promise<unknown>
  readonly terminalClose?: (sessionId: string, id: string) => Promise<unknown>
}

/** One failure the page can name. `code` is the Host's code when it gave one. */
export interface BridgeError extends Error {
  readonly code: string
  /** What the refusal brought with it: a conflict's latest text and version. */
  readonly detail?: unknown
}

function bridgeError(code: string, message: string, detail?: unknown): BridgeError {
  const error = new Error(message) as Error & { code?: string; detail?: unknown }
  error.name = 'BridgeError'
  error.code = code
  if (detail !== undefined) error.detail = detail
  return error as BridgeError
}

/**
 * Build the HTTP face. One instance is memoised by the caller, not by this module:
 * there is no module-level cache that could outlive the Host it described.
 * @param options - fetch and path, injected by tests.
 * @returns the three calls the page makes.
 */
export function createHttpFace(options: BridgeOptions = {}): BridgeFace {
  const call = async (op: string, extra: Record<string, unknown>): Promise<unknown> => {
    const fetchImpl = options.fetch ?? (globalThis as { fetch?: FetchLike }).fetch
    if (typeof fetchImpl !== 'function') {
      throw bridgeError('bridge/unavailable', 'this client has no fetch to reach the Host')
    }
    const path = options.path ?? BRIDGE_PATH
    let response: { readonly ok: boolean; readonly status: number; json: () => Promise<unknown> }
    try {
      response = await fetchImpl(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ op, ...extra }),
        credentials: 'same-origin',
      })
    } catch (error) {
      throw bridgeError('bridge/network', error instanceof Error ? error.message : String(error))
    }
    let payload: unknown
    try {
      payload = await response.json()
    } catch {
      payload = undefined
    }
    const envelope = payload as { ok?: unknown; code?: unknown; message?: unknown; value?: unknown; detail?: unknown } | undefined
    if (envelope !== undefined && envelope.ok === false) {
      const code = typeof envelope.code === 'string' ? envelope.code : `http-${response.status}`
      const message = typeof envelope.message === 'string' ? envelope.message : 'the Host refused the call'
      throw bridgeError(code, message, envelope.detail)
    }
    if (response.ok !== true) {
      throw bridgeError(`http-${response.status}`, `the Host answered ${response.status}`)
    }
    return envelope === undefined ? undefined : envelope.value
  }
  return {
    listHosts: () => call('listHosts', {}),
    browse: (host, path) => call('browse', { host, ...(path === undefined ? {} : { path }) }),
    create: (input) => call('create', {
      host: input.host,
      root: input.root,
      ...(input.title === undefined ? {} : { title: input.title }),
    }),
    bindings: (sessionId) => call('bindings', sessionId === undefined ? {} : { sessionId }),
    read: (sessionId, path) => call('read', { sessionId, path }),
    write: (sessionId, path, text, version) => call('write', { sessionId, path, text, version }),
    search: (sessionId, path, query, limit) =>
      call('search', { sessionId, path, query, ...(limit === undefined ? {} : { limit }) }),
    gitStatus: (sessionId, repoPath) => call('gitStatus', { sessionId, repoPath }),
    gitDiff: (sessionId, repoPath) => call('gitDiff', { sessionId, repoPath }),
    terminalOpen: (sessionId) => call('terminalOpen', { sessionId }),
    terminalPoll: (sessionId, id, cursor, waitMs) =>
      call('terminalPoll', { sessionId, id, cursor, ...(waitMs === undefined ? {} : { waitMs }) }),
    terminalInput: (sessionId, id, data) => call('terminalInput', { sessionId, id, data }),
    terminalClose: (sessionId, id) => call('terminalClose', { sessionId, id }),
  }
}
