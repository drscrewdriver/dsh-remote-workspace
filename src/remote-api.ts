/*
 * remote-api.ts — the one shape every browser call is answered in.
 *
 * The client half cannot import a Node module, so it asks over HTTP; this module is the
 * transport-agnostic core the route registers. Two rules keep it honest:
 *
 *   1. An unknown op is a refusal, not a crash: the browser sends strings, so the
 *      dispatcher validates before any dependency is touched.
 *   2. A failure keeps its own code. `browse` already names why a host or a directory
 *      could not be read (`unknown-host`, `unreachable`, `refused`, `not-a-directory`),
 *      and re-wrapping it into one generic error would hide the fact the picker needs
 *      to render.
 *
 * The route (`src/remote-routes.ts`) owns HTTP; this module owns meaning, which is why
 * it is testable with a plain object instead of a server.
 */
import type { BrowseResult } from './browse.ts'

/** Ops the browser may ask for. A closed set: an unlisted string is refused. */
export const REMOTE_OPS = ['listHosts', 'browse', 'create', 'bindings'] as const

export type RemoteOp = (typeof REMOTE_OPS)[number]

/** What a reply carries. `ok:false` is a rendered line, never a thrown error. */
export type RemoteReply =
  | { readonly ok: true; readonly op: RemoteOp; readonly value: unknown }
  | { readonly ok: false; readonly op: string; readonly code: string; readonly message: string }

/** The facts the browser half needs; supplied by the route, mocked by tests. */
export interface RemoteApiDeps {
  /** Host names the account may open a workspace on. */
  readonly hosts: () => readonly string[] | Promise<readonly string[]>
  /** One directory listing, cancelled by the caller's signal. */
  readonly browse: (request: { host: string; path?: string; signal?: AbortSignal }) => Promise<BrowseResult>
  /** Create (or find) the workspace at host+root; absent on a Host that cannot register one. */
  readonly create?: (input: { host: string; root: string; title?: string }) => Promise<unknown>
  /**
   * The claim one session holds, as the Host's own selection reports it; `undefined` asks
   * for the whole table instead. Absent leaves the panel with no claim at all.
   */
  readonly bindings?: (sessionId?: string) => Promise<unknown>
}

/**
 * Answer one browser call.
 * @param input - the parsed request body; anything but an object with a known `op` is refused.
 * @param deps - the Host facts this op needs.
 * @returns the reply envelope; never throws for a caller's mistake.
 */
export async function handleRemoteApi(input: unknown, deps: RemoteApiDeps): Promise<RemoteReply> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, op: '', code: 'bad-request', message: 'expected a JSON object body' }
  }
  const body = input as Record<string, unknown>
  const op = body.op
  if (typeof op !== 'string' || !(REMOTE_OPS as readonly string[]).includes(op)) {
    return {
      ok: false,
      op: typeof op === 'string' ? op : '',
      code: 'bad-op',
      message: `unknown op; expected one of ${REMOTE_OPS.join(', ')}`,
    }
  }
  // Validated above; the cast is the one narrowing point, kept next to the refusal.
  const known = op as RemoteOp
  if (known === 'listHosts') {
    return { ok: true, op: known, value: await deps.hosts() }
  }
  if (known === 'bindings') {
    // An absent table is a rendered sentence, never an empty one that would read as "no
    // remote workspaces" on a Host that simply has no store to speak from.
    const bindings = deps.bindings
    if (bindings === undefined) {
      return { ok: false, op: known, code: 'capability', message: 'this Host cannot report its bindings' }
    }
    const sessionId = body.sessionId
    if (sessionId !== undefined && typeof sessionId !== 'string') {
      return { ok: false, op: known, code: 'bad-request', message: 'sessionId must be a string when present' }
    }
    return { ok: true, op: known, value: await bindings(sessionId === '' ? undefined : sessionId) }
  }
  if (known === 'create') {
    // An absent capability is a rendered sentence, not a thrown error: the page shows it.
    const create = deps.create
    if (create === undefined) {
      return { ok: false, op: known, code: 'capability', message: 'this Host cannot register a workspace' }
    }
    const host = body.host
    if (typeof host !== 'string' || host.trim() === '') {
      return { ok: false, op: known, code: 'bad-request', message: 'create needs a host name' }
    }
    const root = body.root
    if (typeof root !== 'string' || root.trim() === '') {
      return { ok: false, op: known, code: 'bad-request', message: 'create needs an absolute root' }
    }
    const title = body.title
    if (title !== undefined && typeof title !== 'string') {
      return { ok: false, op: known, code: 'bad-request', message: 'title must be a string when present' }
    }
    try {
      const value = await create({ host, root, ...(title === undefined ? {} : { title }) })
      return { ok: true, op: known, value }
    } catch (error) {
      // The workspace layer already names its refusal (`workspace/registry`, ...): keep it.
      const raw = (error as { code?: unknown }).code
      const code = typeof raw === 'string' ? raw : 'workspace/invalid'
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, op: known, code, message }
    }
  }
  const host = body.host
  if (typeof host !== 'string' || host.trim() === '') {
    return { ok: false, op: known, code: 'bad-request', message: 'browse needs a host name' }
  }
  const path = body.path
  if (path !== undefined && typeof path !== 'string') {
    return { ok: false, op: known, code: 'bad-request', message: 'path must be a string when present' }
  }
  const signal = body.signal instanceof AbortSignal ? body.signal : undefined
  const result = await deps.browse({ host, ...(path === undefined ? {} : { path }), ...(signal === undefined ? {} : { signal }) })
  if (result.ok === true) return { ok: true, op: known, value: result }
  return { ok: false, op: known, code: result.code, message: result.message }
}