/*
 * browse.ts — listing a remote directory, and the four facts a listing owes.
 *
 * `browse(host, path?)` is the first remote method the Add-workspace flow calls, so
 * it is written to be boring in the places that matter:
 *
 *   1. The path is validated here, before a host is asked. A path is absolute, has no
 *      parent segment and no control character; a child path is joined to the listed
 *      path, so `/data/proj` can never leak `/data/proj2`'s children.
 *   2. A listing never follows a link. `lstat` is the adapter's default and the target
 *      path is refused when it is a link, because v0.1 has no "follow" decision to make.
 *   3. A failure is a code with a message, never a retry. One call is one host call: the
 *      matrix cannot amplify a timeout into three of them.
 *   4. Only a successful listing may be cached (short ttl), and a response that lands
 *      after the caller cancelled is discarded instead of being written.
 */

import { gateFailure, openGate } from './remote-gate.ts'

/** The `remoteWorkspace/*` codes browse can answer with. */
export type BrowseErrorCode =
  | 'unknown-host'
  | 'unsupported-host'
  | 'not-a-directory'
  | 'unavailable'
  | 'refused'
  | 'outside-root'
  | 'cancelled'

export interface DirEntry {
  readonly name: string
  readonly path: string
  readonly isDir: boolean
  readonly isSymlink: boolean
}

export interface BrowseOk {
  readonly ok: true
  readonly host: string
  readonly path: string
  readonly entries: readonly DirEntry[]
}

export interface BrowseFail {
  readonly ok: false
  readonly host: string
  readonly code: BrowseErrorCode
  readonly message: string
  /** Present when the request named a path; a home lookup failure has none. */
  readonly path?: string
}

export type BrowseResult = BrowseOk | BrowseFail

/** One entry as the host described it; only the fields browse actually trusts are read. */
export interface RawEntry {
  readonly name?: unknown
  readonly isDir?: unknown
  readonly isSymlink?: unknown
}

/** What a family's files adapter hands back for one directory. */
export interface BrowseListing {
  readonly isDir: unknown
  /** `lstat` view of the listed path; a link is refused rather than followed. */
  readonly isSymlink?: unknown
  readonly entries?: unknown
}

/** The one adapter shape browse needs: the host's `home` and a directory listing. */
export interface BrowseAdapter {
  readonly home: () => string | Promise<string>
  readonly list: (path: string, options?: { readonly signal?: AbortSignal }) => Promise<unknown>
}

/** Resolve a host name to its adapter; `null` means this side does not know the host. */
export type BrowseLookup = (host: string) => BrowseAdapter | null | undefined

export interface BrowseRequest {
  readonly host: string
  /** Absolute remote path; omitted lists the host's home. */
  readonly path?: string
  readonly signal?: AbortSignal
}

export interface BrowseCache {
  read(key: string): BrowseOk | null
  write(key: string, value: BrowseOk): void
  size(): number
}

export interface BrowseOptions {
  /** Short-lived successful-listing cache; failures never enter it. */
  readonly cache?: BrowseCache
  /**
   * Local patience. When set, the wait ends either on the caller's cancel or on
   * this deadline, and the two are reported differently (task_48).
   */
  readonly timeoutMs?: number
}

/** Absolute POSIX (`/x`), Windows drive (`C:\x` or `C:/x`) or UNC (`\\\\srv\\share`). */
/** A drive start: `C:` plus one separator, read by character so no literal hides a slash. */
export function isDriveStart(text: string): boolean {
  if (text.length < 3) return false
  const head = text.charAt(0)
  const letter = (head >= 'A' && head <= 'Z') || (head >= 'a' && head <= 'z')
  if (!letter || text.charAt(1) !== ':') return false
  const separator = text.charAt(2)
  return separator === '/' || separator === '\\'
}

/** Absolute POSIX (`/x`), Windows drive (`C:\x`) or UNC (`\\srv\share`). */
export function isAbsoluteRemotePath(text: string): boolean {
  if (text.startsWith('/')) return true
  if (text.startsWith('\\\\')) return true
  return isDriveStart(text)
}

/** Split on either separator and drop empty components, so `a//b` is `a`, `b`. */
export function splitRemotePath(text: string): string[] {
  const parts: string[] = []
  let current = ''
  for (const char of text) {
    if (char === '/' || char === '\\') {
      if (current !== '') parts.push(current)
      current = ''
      continue
    }
    current += char
  }
  if (current !== '') parts.push(current)
  return parts
}
/** C0 controls and DEL: a remote path carrying one is a malformed request, not a name. */
const CONTROL = /[\u0000-\u001f\u007f]/

export interface PathVerdict {
  readonly ok: boolean
  readonly path: string
  readonly code?: BrowseErrorCode
  readonly message?: string
}

function refuse(raw: string, code: BrowseErrorCode, message: string): PathVerdict {
  return { ok: false, path: raw, code, message }
}

/**
 * Validate and normalise a remote path without touching a host. The rules are pure so
 * the client can run them on a breadcrumb click as cheaply as the server can on entry.
 */
export function normalizeRemotePath(raw: unknown): PathVerdict {
  if (typeof raw !== 'string') return refuse('', 'refused', 'a remote path is required')
  const text = raw.trim()
  if (text === '') return refuse('', 'refused', 'a remote path is required')
  if (CONTROL.test(text)) return refuse(text, 'refused', 'a remote path may not carry control characters')
  if (!isAbsoluteRemotePath(text)) return refuse(text, 'refused', 'a remote path must be absolute')

  let prefix = '/'
  let segments = splitRemotePath(text)
  if (isDriveStart(text)) {
    prefix = `${text.charAt(0).toUpperCase()}:/`
    segments = segments.slice(1)
  } else if (text.startsWith('\\\\')) {
    // UNC keeps its two leading separators and its server/share pair; the rest is components.
    if (segments.length >= 2) {
      prefix = `//${segments[0]}/${segments[1]}/`
      segments = segments.slice(2)
    } else {
      prefix = '//'
    }
  }

  const kept: string[] = []
  for (const segment of segments) {
    if (segment === '.') continue
    if (segment === '..') {
      return refuse(text, 'outside-root', 'a parent segment (..) may not appear in a remote path')
    }
    kept.push(segment)
  }
  return { ok: true, path: kept.length === 0 ? prefix : prefix + kept.join('/') }
}

/** One path component, as a host may report it: never a separator, never a dot segment. */
export function isListableName(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw === '' || raw === '.' || raw === '..') return false
  if (CONTROL.test(raw)) return false
  return !raw.includes('/') && !raw.includes('\\')
}

/** A child of a normalised directory: the parent ends in a separator, so join is exact. */
export function joinRemotePath(dir: string, name: string): string {
  return dir.endsWith('/') ? dir + name : `${dir}/${name}`
}

/**
 * Normalise whatever the host listed into entries, skipping anything that is not a
 * single component. A refused name is a fact about the host's data, not a reason to
 * fail the whole directory; the caller renders what it can trust.
 */
export function normalizeEntries(dir: string, raw: unknown): DirEntry[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const entries: DirEntry[] = []
  for (const item of raw as RawEntry[]) {
    if (item === null || typeof item !== 'object') continue
    const name = item.name
    if (!isListableName(name) || seen.has(name)) continue
    seen.add(name)
    const isSymlink = item.isSymlink === true
    entries.push({
      name,
      path: joinRemotePath(dir, name),
      // A link is never a directory to us: follow nothing, assume nothing.
      isDir: isSymlink ? false : item.isDir === true,
      isSymlink,
    })
  }
  return entries
}

/** Every code a `remoteWorkspace/*` result may carry, so a raw error can be re-labelled. */
const CANONICAL_CODES: ReadonlySet<string> = new Set<BrowseErrorCode>([
  'unknown-host',
  'unsupported-host',
  'not-a-directory',
  'unavailable',
  'refused',
  'outside-root',
  'cancelled',
])

/** Errno to plan code. Anything else is `unavailable`: an unknown error is still a wall. */
const CODE_BY_ERRNO: Readonly<Record<string, BrowseErrorCode>> = {
  ENOTDIR: 'not-a-directory',
  EACCES: 'refused',
  EPERM: 'refused',
  ENOENT: 'unavailable',
  EHOSTUNREACH: 'unavailable',
  ENETUNREACH: 'unavailable',
  ECONNREFUSED: 'unavailable',
  ETIMEDOUT: 'unavailable',
  ECONNRESET: 'unavailable',
  ENOTCONN: 'unavailable',
}

function codeOf(error: unknown): BrowseErrorCode {
  if (error === null || typeof error !== 'object') return 'unavailable'
  const code = (error as { code?: unknown }).code
  if (typeof code === 'string') {
    if (CANONICAL_CODES.has(code)) return code as BrowseErrorCode
    const mapped = CODE_BY_ERRNO[code]
    if (mapped !== undefined) return mapped
  }
  return 'unavailable'
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : String(error)
}

/** Cache key: one row per host AND path, so two hosts never share an answer. */
export function cacheKey(host: string, path: string): string {
  return `${host}\u0000${path}`
}

/**
 * A short-lived cache of successful listings. Failures are absent by construction:
 * `write` is only reached on the success path, so a host that came back cannot be
 * masked by a row recorded while it was down.
 */
export function createBrowseCache(options: { ttlMs?: number; now?: () => number } = {}): BrowseCache {
  const ttlMs = options.ttlMs ?? 2000
  const now = options.now ?? (() => Date.now())
  const rows = new Map<string, { readonly at: number; readonly value: BrowseOk }>()
  return {
    read(key: string): BrowseOk | null {
      const row = rows.get(key)
      if (row === undefined) return null
      if (now() - row.at > ttlMs) {
        rows.delete(key)
        return null
      }
      return row.value
    },
    write(key: string, value: BrowseOk): void {
      rows.set(key, { at: now(), value })
    },
    size(): number {
      return rows.size
    },
  }
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal !== undefined && signal.aborted === true
}

/**
 * List one directory on one host. Every path is cancelled (not thrown) as a result:
 * the caller is rendering a picker, so a failure is a line of text, not an exception.
 */
export async function browse(
  lookup: BrowseLookup,
  request: BrowseRequest,
  options: BrowseOptions = {},
): Promise<BrowseResult> {
  const timeoutMs = options.timeoutMs
  if (timeoutMs === undefined) return browseCore(lookup, request, options)
  // A cancelled caller is answered before the host is asked anything at all.
  if (request.signal?.aborted === true) return browseCore(lookup, request, options)
  const gate = openGate({ signal: request.signal, timeoutMs })
  try {
    const result = await browseCore(lookup, { ...request, signal: gate.signal }, options)
    if (result.ok === false && result.code === 'cancelled') {
      const failure = gateFailure(gate.end(), 'browse', timeoutMs)
      return { ...result, code: failure.code, message: failure.message }
    }
    return result
  } finally {
    gate.dispose()
  }
}

async function browseCore(
  lookup: BrowseLookup,
  request: BrowseRequest,
  options: BrowseOptions = {},
): Promise<BrowseResult> {
  const host = request.host
  if (typeof host !== 'string' || host.trim() === '') {
    return { ok: false, host: String(host), code: 'unknown-host', message: 'a host name is required' }
  }
  const adapter = lookup(host)
  if (adapter == null || typeof adapter.list !== 'function') {
    return { ok: false, host, code: 'unknown-host', message: `the host ${host} is not configured on this side` }
  }
  const signal = request.signal
  if (isAborted(signal)) {
    return { ok: false, host, code: 'cancelled', message: 'the browse was cancelled before it started' }
  }

  let path: string
  if (request.path === undefined) {
    try {
      const home = await adapter.home()
      const verdict = normalizeRemotePath(home)
      if (!verdict.ok) {
        return { ok: false, host, code: verdict.code ?? 'refused', message: verdict.message ?? 'the host reported no usable home' }
      }
      path = verdict.path
    } catch (error) {
      return { ok: false, host, code: codeOf(error), message: messageOf(error) }
    }
  } else {
    const verdict = normalizeRemotePath(request.path)
    if (!verdict.ok) {
      return { ok: false, host, code: verdict.code ?? 'refused', message: verdict.message ?? 'the path is not usable', path: verdict.path }
    }
    path = verdict.path
  }

  const cache = options.cache
  const key = cacheKey(host, path)
  const hit = cache?.read(key)
  if (hit !== null && hit !== undefined) return hit

  let raw: unknown
  try {
    // Exactly one host call. There is no retry loop to turn a slow host into a timeout sum.
    raw = await adapter.list(path, signal === undefined ? undefined : { signal })
  } catch (error) {
    return { ok: false, host, code: codeOf(error), message: messageOf(error), path }
  }

  if (isAborted(signal)) {
    // The response arrived after the caller left: report the cancel, cache nothing.
    return { ok: false, host, code: 'cancelled', message: 'the browse was cancelled while the host was answering', path }
  }

  if (raw === null || typeof raw !== 'object') {
    return { ok: false, host, code: 'unavailable', message: 'the host returned no listing', path }
  }
  const listing = raw as BrowseListing
  if (listing.isSymlink === true) {
    return { ok: false, host, code: 'refused', message: 'the listed path is a symbolic link and is never followed', path }
  }
  if (listing.isDir !== true) {
    return { ok: false, host, code: 'not-a-directory', message: 'the listed path is not a directory', path }
  }

  const result: BrowseOk = { ok: true, host, path, entries: normalizeEntries(path, listing.entries) }
  cache?.write(key, result)
  return result
}
