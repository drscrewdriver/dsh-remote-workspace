/*
 * open-model.ts -- what happens after a file link resolves to a remote workspace.
 *
 * `link-model` decides WHICH workspace owns a link; this module decides what the page
 * then asks for and what it paints. Four rules are worth naming:
 *
 *   1. The request names the remote path. A path shaped like this host's placeholder
 *      (`…/remote-workspaces/<id>/root/…`) is refused before the reader is called: the
 *      placeholder is a marker, never the file a link meant.
 *   2. A read is keyed by workspace+path, so the same file asked twice is one entry, and
 *      a line never changes the key -- scrolling is not a second read.
 *   3. A requested line is clamped into the file that actually answered. A link may carry
 *      a line past EOF after an edit; the page shows the last line instead of guessing.
 *   4. A cancel is `cancelled`, which is NOT a failure of the remote. A caller who walked
 *      away must not see the host blamed for it.
 *
 * Everything here is a decision over values (no fetch, no JSX), so each rule is asserted.
 * @module
 */

/** The four things an open can be doing. */
export type OpenPhase = 'loading' | 'ready' | 'failed' | 'cancelled'

/** What one remote file looks like to the page. */
export interface OpenState {
  readonly phase: OpenPhase
  readonly key: string
  /** The remote path that was asked for; never a local placeholder path. */
  readonly path: string
  /** The line the link carried, or null. */
  readonly line: number | null
  /** 1-based line the view should focus; 1 when the file is empty or no line was named. */
  readonly focus: number
  readonly text: string | null
  readonly eol: string | null
  readonly version: string | null
  /** The code a wall reported, or `placeholder`/`cancelled`; null when ready. */
  readonly code: string | null
  readonly message: string | null
}

/** A file to open, as `link-model` resolved it. */
export interface OpenTarget {
  readonly id: string
  readonly host: string
  readonly path: string
  readonly line?: number
}

/** What the reader is called with: the host, the remote path, and the caller's signal. */
export interface OpenRequest {
  readonly host: string
  readonly path: string
  readonly signal?: AbortSignal
}

/** The host call this module makes; typed loosely so a fake and the bridge both fit. */
export type OpenReader = (request: OpenRequest) => Promise<unknown>

/** One entry keyed by workspace+path: a line never makes a second entry. */
export function openKey(target: OpenTarget): string {
  return target.id + '|' + target.path
}

/** A path shaped like this host's placeholder root: `…/remote-workspaces/<id>/root…`. */
const PLACEHOLDER = /(?:^|\/)remote-workspaces\/[^/]+\/root(?:\/|$)/

/**
 * Whether a path names the local placeholder rather than a remote file.
 * @param path - a candidate path, remote or local, in either separator.
 */
export function isPlaceholderPath(path: string): boolean {
  if (typeof path !== 'string') return false
  return PLACEHOLDER.test(path.replace(/\\/g, '/'))
}

/** One trailing EOL is a terminator, not an empty last line. */
function trimFinalEol(text: string): string {
  if (text.endsWith('\r\n')) return text.slice(0, -2)
  if (text.endsWith('\n') || text.endsWith('\r')) return text.slice(0, -1)
  return text
}

/**
 * The lines a text holds, for counting and for rendering.
 * @param text - the text as the host decoded it.
 */
export function linesOf(text: string): string[] {
  const body = trimFinalEol(typeof text === 'string' ? text : '')
  return body === '' ? [] : body.split(/\r\n|\r|\n/)
}

/**
 * The 1-based line to focus, clamped into the file that answered.
 * @param line - the line the link carried, if any.
 * @param count - how many lines the file actually has.
 */
export function lineFocus(line: number | undefined, count: number): number {
  if (!Number.isSafeInteger(count) || count <= 0) return 1
  if (line === undefined || !Number.isSafeInteger(line) || line < 1) return 1
  return line > count ? count : line
}

/** A failed or cancelled open, with every field a ready one would carry. */
function ending(
  phase: 'failed' | 'cancelled',
  key: string,
  path: string,
  line: number | null,
  code: string,
  message: string,
): OpenState {
  return { phase, key, path, line, focus: 1, text: null, eol: null, version: null, code, message }
}

/** What a reader answered, narrowed without trusting any field blindly. */
interface ReadReply {
  readonly ok?: unknown
  readonly text?: unknown
  readonly version?: unknown
  readonly eol?: unknown
  /** A binary read answers bytes instead of text; the page still shows what it got. */
  readonly bytes?: unknown
  readonly code?: unknown
  readonly message?: unknown
}

/**
 * Read one remote file for the page.
 * @param target - the resolved target: which workspace, which remote path, which line.
 * @param read - the host call (`remoteWorkspace.read` or its fake).
 * @param options - the caller's signal; an already-aborted one never reaches the host.
 * @returns the state to paint. Never throws: a wall and a cancel are values.
 */
export async function openRemote(
  target: OpenTarget,
  read: OpenReader,
  options?: { readonly signal?: AbortSignal },
): Promise<OpenState> {
  const key = openKey(target)
  const line = target.line === undefined ? null : target.line
  if (isPlaceholderPath(target.path)) {
    return ending('failed', key, target.path, line, 'placeholder', 'a placeholder path is never the file a link means')
  }
  const signal = options?.signal
  if (signal?.aborted === true) {
    return ending('cancelled', key, target.path, line, 'cancelled', 'the caller walked away before the read started')
  }
  let reply: ReadReply
  try {
    reply = (await read({ host: target.host, path: target.path, signal })) as ReadReply
  } catch (error) {
    const named = (error as { name?: unknown } | null)?.name
    // Read `aborted` through the wider type: the early return above narrowed the field to
    // `false`, and a signal aborted while the call was out must still count as a cancel.
    const walkedAway = (signal as AbortSignal | undefined)?.aborted === true
    if (named === 'AbortError' || walkedAway) {
      return ending('cancelled', key, target.path, line, 'cancelled', 'the caller walked away while the read was out')
    }
    const message = error instanceof Error ? error.message : String(error)
    return ending('failed', key, target.path, line, 'read-failed', message)
  }
  if (reply === null || typeof reply !== 'object' || reply.ok !== true) {
    const code = typeof reply?.code === 'string' && reply.code !== '' ? reply.code : 'read-failed'
    const message = typeof reply?.message === 'string' && reply.message !== '' ? reply.message : 'the host refused the read'
    return ending('failed', key, target.path, line, code, message)
  }
  const text = typeof reply.text === 'string' ? reply.text : typeof reply.bytes === 'string' ? reply.bytes : ''
  const count = linesOf(text).length
  return {
    phase: 'ready',
    key,
    path: target.path,
    line,
    focus: lineFocus(line ?? undefined, count),
    text,
    eol: typeof reply.eol === 'string' ? reply.eol : null,
    version: typeof reply.version === 'string' ? reply.version : null,
    code: null,
    message: null,
  }
}

/** A token handed to the caller with the open it names. */
export interface OpenToken {
  readonly token: string
  readonly key: string
}

/**
 * Which open is the one in flight, for one page.
 *
 * Opening b while a is out must paint b and drop a: a late reply for a file the operator
 * already left would otherwise replace what they are reading now.
 */
export class OpenSession {
  private current: string | null = null
  private seq = 0

  /** Start an attempt; the token names exactly this one. */
  begin(target: OpenTarget): OpenToken {
    this.seq += 1
    this.current = String(this.seq)
    return { token: this.current, key: openKey(target) }
  }

  /** Whether this token is still the one the page is showing. */
  isCurrent(token: string): boolean {
    return this.current !== null && this.current === token
  }

  /** Forget the open in flight, without naming a successor. */
  cancel(): void {
    this.current = null
  }

  /** Settle one attempt: the state to paint, and whether it was still the current one. */
  settle(token: string, state: OpenState): { readonly state: OpenState; readonly applied: boolean } {
    const applied = this.isCurrent(token)
    return { state, applied }
  }
}