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
export const REMOTE_OPS = ['listHosts', 'browse', 'create', 'bindings', 'read', 'write', 'search', 'gitStatus', 'gitDiff', 'terminalOpen', 'terminalPoll', 'terminalInput', 'terminalClose'] as const

export type RemoteOp = (typeof REMOTE_OPS)[number]

/** What a reply carries. `ok:false` is a rendered line, never a thrown error. */
export type RemoteReply =
  | { readonly ok: true; readonly op: RemoteOp; readonly value: unknown }
  | {
      readonly ok: false
      readonly op: string
      readonly code: string
      readonly message: string
      /** Facts a refusal must carry for the page to act: a conflict's own text and version. */
      readonly detail?: unknown
    }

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
  /** Read one bound file; the session, not the page, names the workspace it lives in. */
  readonly read?: (input: { readonly sessionId: string; readonly path: string; readonly signal?: AbortSignal }) => Promise<unknown>
  /** Search one bound directory; the query travels as data, never as script text. */
  readonly search?: (input: {
    readonly sessionId: string
    readonly path: string
    readonly query: string
    readonly limit?: number
    readonly signal?: AbortSignal
  }) => Promise<unknown>
  /** Read-only git status for a repo path the session's root (or one of its worktrees) owns. */
  readonly gitStatus?: (input: {
    readonly sessionId: string
    readonly repoPath: string
    readonly signal?: AbortSignal
  }) => Promise<unknown>
  /** Read-only git diff for the same repo path; truncated at the module's ceiling. */
  readonly gitDiff?: (input: {
    readonly sessionId: string
    readonly repoPath: string
    readonly signal?: AbortSignal
  }) => Promise<unknown>
  /** Save one bound file under the version the caller read; a mismatch is `conflict`. */
  readonly write?: (input: {
    readonly sessionId: string
    readonly path: string
    readonly text: string
    readonly version: string
    readonly signal?: AbortSignal
  }) => Promise<unknown>
  /** v0.2 R5 (B1): the plugin's own fenced ssh terminal, one per bound session. */
  readonly terminalOpen?: (input: { readonly sessionId: string }) => Promise<unknown>
  /** What the terminal printed after `cursor`; waits up to waitMs for something to arrive. */
  readonly terminalPoll?: (input: {
    readonly sessionId: string
    readonly id: string
    readonly cursor?: number
    readonly waitMs?: number
  }) => Promise<unknown>
  /** Bytes for the child's stdin: data, never a command this side parses. */
  readonly terminalInput?: (input: { readonly sessionId: string; readonly id: string; readonly data: string }) => Promise<unknown>
  /** End the child; the session's next terminalOpen starts a fresh one. */
  readonly terminalClose?: (input: { readonly sessionId: string; readonly id: string }) => Promise<unknown>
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
  if (known === 'search') {
    // Same discipline as read: the SESSION names the workspace, and the query is data.
    const sessionId = body.sessionId
    if (typeof sessionId !== 'string' || sessionId.trim() === '') {
      return { ok: false, op: known, code: 'bad-request', message: 'search needs the session it acts for' }
    }
    const path = body.path
    if (typeof path !== 'string' || path.trim() === '') {
      return { ok: false, op: known, code: 'bad-request', message: 'search needs a directory to search under' }
    }
    const query = body.query
    if (typeof query !== 'string' || query.trim() === '') {
      return { ok: false, op: known, code: 'bad-request', message: 'search needs a query' }
    }
    const limit = body.limit
    if (limit !== undefined && (typeof limit !== 'number' || !Number.isFinite(limit))) {
      return { ok: false, op: known, code: 'bad-request', message: 'limit must be a number when present' }
    }
    const search = deps.search
    if (search === undefined) {
      return { ok: false, op: known, code: 'capability', message: 'this Host cannot search a bound workspace' }
    }
    const signal = body.signal instanceof AbortSignal ? body.signal : undefined
    return envelopeOf(
      known,
      await search({
        sessionId,
        path,
        query,
        ...(limit === undefined ? {} : { limit }),
        ...(signal === undefined ? {} : { signal }),
      }),
    )
  }
  if (known === 'gitStatus' || known === 'gitDiff') {
    // Same discipline as read: the SESSION names the workspace, and the repo path must
    // sit inside the root it owns (or one of that root's worktrees).
    const sessionId = body.sessionId
    if (typeof sessionId !== 'string' || sessionId.trim() === '') {
      return { ok: false, op: known, code: 'bad-request', message: `${known} needs the session it acts for` }
    }
    const repoPath = body.repoPath
    if (typeof repoPath !== 'string' || repoPath.trim() === '') {
      return { ok: false, op: known, code: 'bad-request', message: `${known} needs a repo path` }
    }
    const call = known === 'gitStatus' ? deps.gitStatus : deps.gitDiff
    if (call === undefined) {
      return { ok: false, op: known, code: 'capability', message: 'this Host cannot read git over a bound workspace' }
    }
    const signal = body.signal instanceof AbortSignal ? body.signal : undefined
    return envelopeOf(
      known,
      await call({ sessionId, repoPath, ...(signal === undefined ? {} : { signal }) }),
    )
  }
  if (known === 'terminalOpen' || known === 'terminalPoll' || known === 'terminalInput' || known === 'terminalClose') {
    // The SESSION names the bound workspace; a terminal is never opened for a local or
    // unbound session (the Host half decides with the same fence the launcher uses).
    const sessionId = body.sessionId
    if (typeof sessionId !== 'string' || sessionId.trim() === '') {
      return { ok: false, op: known, code: 'bad-request', message: `${known} needs the session it acts for` }
    }
    if (known === 'terminalOpen') {
      const open = deps.terminalOpen
      if (open === undefined) {
        return { ok: false, op: known, code: 'capability', message: 'this Host has no remote terminal channel' }
      }
      return envelopeOf(known, await open({ sessionId }))
    }
    const id = body.id
    if (typeof id !== 'string' || id.trim() === '') {
      return { ok: false, op: known, code: 'bad-request', message: `${known} needs the terminal id it was opened under` }
    }
    if (known === 'terminalInput') {
      const data = body.data
      if (typeof data !== 'string') {
        return { ok: false, op: known, code: 'bad-request', message: 'terminalInput needs string data' }
      }
      const input = deps.terminalInput
      if (input === undefined) {
        return { ok: false, op: known, code: 'capability', message: 'this Host has no remote terminal channel' }
      }
      return envelopeOf(known, await input({ sessionId, id, data }))
    }
    if (known === 'terminalPoll') {
      const cursor = body.cursor
      if (cursor !== undefined && (typeof cursor !== 'number' || !Number.isFinite(cursor))) {
        return { ok: false, op: known, code: 'bad-request', message: 'cursor must be a finite number when present' }
      }
      const waitMs = body.waitMs
      if (waitMs !== undefined && (typeof waitMs !== 'number' || !Number.isFinite(waitMs))) {
        return { ok: false, op: known, code: 'bad-request', message: 'waitMs must be a finite number when present' }
      }
      const poll = deps.terminalPoll
      if (poll === undefined) {
        return { ok: false, op: known, code: 'capability', message: 'this Host has no remote terminal channel' }
      }
      return envelopeOf(known, await poll({
        sessionId, id,
        ...(cursor === undefined ? {} : { cursor }),
        ...(waitMs === undefined ? {} : { waitMs }),
      }))
    }
    const close = deps.terminalClose
    if (close === undefined) {
      return { ok: false, op: known, code: 'capability', message: 'this Host has no remote terminal channel' }
    }
    return envelopeOf(known, await close({ sessionId, id }))
  }
  if (known === 'read' || known === 'write') {
    // The SESSION names the workspace, never a root the page sends: a page that could
    // choose its own root could read outside the binding it claims to be on.
    const sessionId = body.sessionId
    if (typeof sessionId !== 'string' || sessionId.trim() === '') {
      return { ok: false, op: known, code: 'bad-request', message: `${known} needs the session it acts for` }
    }
    const path = body.path
    if (typeof path !== 'string' || path.trim() === '') {
      return { ok: false, op: known, code: 'bad-request', message: `${known} needs a path` }
    }
    const signal = body.signal instanceof AbortSignal ? body.signal : undefined
    const carried = signal === undefined ? {} : { signal }
    if (known === 'read') {
      const read = deps.read
      if (read === undefined) {
        return { ok: false, op: known, code: 'capability', message: 'this Host cannot read a bound file' }
      }
      return envelopeOf(known, await read({ sessionId, path, ...carried }))
    }
    const write = deps.write
    if (write === undefined) {
      return { ok: false, op: known, code: 'capability', message: 'this Host cannot save a bound file' }
    }
    const text = body.text
    if (typeof text !== 'string') {
      return { ok: false, op: known, code: 'bad-request', message: 'write needs the text to save' }
    }
    const version = body.version
    if (typeof version !== 'string' || version === '') {
      return { ok: false, op: known, code: 'bad-request', message: 'write needs the version it read' }
    }
    const answer = await write({ sessionId, path, text, version, ...carried })
    const refusal = envelopeOf(known, answer)
    // A conflict is only actionable with the other side's text: the page shows both and
    // waits for an explicit overwrite, so the refusal carries the latest read with it.
    if (refusal.ok === false && refusal.code === 'conflict' && deps.read !== undefined) {
      try {
        const latest = await deps.read({ sessionId, path, ...carried })
        const detail = detailOf(latest)
        if (detail !== undefined) return { ...refusal, detail }
      } catch {
        // A read that failed leaves the refusal as it was: no blind overwrite.
      }
    }
    return refusal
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
/** What one files-face answer carries, trusted for no field. */
interface FilesAnswer {
  readonly ok?: unknown
  readonly code?: unknown
  readonly message?: unknown
  readonly text?: unknown
  readonly version?: unknown
}

/** The text and version a read answered with, or undefined when it answered none. */
function detailOf(answer: unknown): { readonly text: string; readonly version: string } | undefined {
  if (answer === null || typeof answer !== 'object') return undefined
  const view = answer as FilesAnswer
  if (view.ok !== true) return undefined
  if (typeof view.text !== 'string' || typeof view.version !== 'string' || view.version === '') return undefined
  return { text: view.text, version: view.version }
}

/**
 * Wrap a files-face answer in the one envelope the browser reads.
 *
 * A refusal keeps the files code (`conflict`, `missing`, `outside-root`, ...) and carries
 * the text and version it was answered with: that is what makes a conflict actionable
 * instead of a sentence the page can only print.
 * @param op - the op that was asked for.
 * @param answer - the files face answer.
 * @returns the reply envelope; never a thrown error.
 */
function envelopeOf(op: RemoteOp, answer: unknown): RemoteReply {
  if (answer === null || typeof answer !== 'object') {
    return { ok: false, op, code: 'unavailable', message: 'the files face answered nothing' }
  }
  const view = answer as FilesAnswer
  if (view.ok === true) return { ok: true, op, value: answer }
  const code = typeof view.code === 'string' ? view.code : 'unavailable'
  const message = typeof view.message === 'string' ? view.message : 'the files face refused'
  const detail = detailOf(answer)
  return { ok: false, op, code, message, ...(detail === undefined ? {} : { detail }) }
}
