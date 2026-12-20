/**
 * client/dir-model.ts -- the directory page's decisions, as values.
 *
 * The host page (flow-model.ts) ends at "which host"; this module begins at "which
 * directory on that host". Everything the second page decides is a pure function so it can
 * be asserted without a DOM:
 *
 *   1. A typed path costs ONE listing. Keystrokes feed `TypeAhead`, which only reports due
 *      after `DEBOUNCE_MS` (900ms) of quiet -- a page that listed per keystroke would open an
 *      SSH connection per character.
 *   2. A listing is cached by host+path, and an empty listing is a fact worth caching. A
 *      failure is never cached: the next open must be allowed to retry.
 *   3. A reply that lost its generation is dropped. Arrival order is not evidence of
 *      freshness, so every request carries the token it was issued under.
 */

/** Quiet window a typed path waits for before it is listed (the plan pins 900ms). */
export const DEBOUNCE_MS = 900

/** How many (host, path) listings a page keeps. Small on purpose: a listing is a network call. */
export const DIR_CACHE_LIMIT = 32

/** What the second page is doing right now. `idle` means no host chosen yet. */
export type DirPhase = 'idle' | 'loading' | 'ready' | 'empty' | 'error'

/** One row of a remote listing, reduced to what the page prints and sends back. */
export interface DirEntry {
  readonly name: string
  /** The absolute remote path, already joined to the directory that listed it. */
  readonly path: string
  readonly isDir: boolean
  readonly isSymlink: boolean
}

/** The directory page state: no React, no requests, just these fields. */
export interface DirView {
  readonly phase: DirPhase
  readonly host: string | null
  /** The directory currently listed ('' before one is known). */
  readonly path: string
  readonly entries: readonly DirEntry[]
  /** The directory chosen as the workspace root, or null. Never pre-filled. */
  readonly chosen: string | null
  readonly message: string | null
}

/** The page before a host was chosen. */
export const DIR_IDLE: DirView = { phase: 'idle', host: null, path: '', entries: [], chosen: null, message: null }

const CONTROL = /[\u0000-\u001f\u007f]/
const DRIVE = /^[A-Za-z]:/

/**
 * Fold a typed remote path: trim, `\\`->`/`, collapse repeated separators, drop a trailing
 * slash, keep a root. Relative input is NOT a remote path (`browse` needs an absolute one),
 * so it is refused rather than guessed against a home directory this half does not know.
 */
export function normalizeRemotePath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  let text = raw.trim().replace(/\\/g, '/')
  if (text.length === 0) return null
  if (CONTROL.test(text)) return null
  const drive = DRIVE.exec(text)
  if (!text.startsWith('/') && drive === null) return null
  const root = drive !== null ? drive[0] + '/' : '/'
  const rest = text.slice(root.length)
  const parts = rest.split('/').filter(part => part.length > 0)
  const joined = parts.join('/')
  return joined.length === 0 ? root : root + joined
}

/** The parent directory, one component up. The root has no parent (`null`). */
export function parentOf(path: string): string | null {
  const normal = normalizeRemotePath(path)
  if (normal === null) return null
  const root = DRIVE.test(normal) ? normal.slice(0, 3) : '/'
  if (normal === root) return null
  const rest = normal.slice(root.length)
  const cut = rest.lastIndexOf('/')
  return cut < 0 ? root : root + rest.slice(0, cut)
}

/** One crumb per component, root first; the last crumb is the directory itself. */
export function breadcrumbs(path: string): { label: string; path: string }[] {
  const normal = normalizeRemotePath(path)
  if (normal === null) return []
  const drive = DRIVE.exec(normal)
  const root = drive !== null ? drive[0] + '/' : '/'
  const crumbs = [{ label: root, path: root }]
  let walked = root
  for (const part of normal.slice(root.length).split('/').filter(seg => seg.length > 0)) {
    walked = walked.endsWith('/') ? walked + part : walked + '/' + part
    crumbs.push({ label: part, path: walked })
  }
  return crumbs
}

/** A name that cannot escape its parent: one component, no separators, no dot segments. */
export function isSafeDirName(name: unknown): boolean {
  if (typeof name !== 'string') return false
  if (name.length === 0 || name === '.' || name === '..') return false
  if (name !== name.trim()) return false
  if (name.includes('/') || name.includes('\\')) return false
  return !CONTROL.test(name)
}

/** Join a safe name under a directory; `null` when the name would leave it. */
export function joinRemote(base: string, name: string): string | null {
  const normal = normalizeRemotePath(base)
  if (normal === null || !isSafeDirName(name)) return null
  return normal === '/' ? '/' + name : normal + '/' + name
}

/** The children of `parent`, reduced to safe rows: unsafe names are dropped, never shown. */
export function normalizeEntries(raw: unknown, parent = ''): DirEntry[] {
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as { entries?: unknown })?.entries)
      ? (raw as { entries: unknown[] }).entries
      : []
  const rows: DirEntry[] = []
  const seen = new Set<string>()
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue
    const record = item as Record<string, unknown>
    const name = typeof record.name === 'string' ? record.name : ''
    if (!isSafeDirName(name) || seen.has(name)) continue
    seen.add(name)
    const own = typeof record.path === 'string' ? record.path : ''
    const path = normalizeRemotePath(own) ?? joinRemote(parent, name) ?? ''
    rows.push({ name, path, isDir: record.isDir === true, isSymlink: record.isSymlink === true })
  }
  rows.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1))
  return rows
}

/** A reply to a listing: rows, or the empty fact when the directory is empty. */
export function entriesView(raw: unknown, host: string, path: string): DirView {
  const entries = normalizeEntries(raw, path)
  return {
    phase: entries.length === 0 ? 'empty' : 'ready',
    host,
    path,
    entries,
    chosen: null,
    message: null,
  }
}

/** The path a listing reply names, or `fallback` when it names none. */
export function pathOfReply(raw: unknown, fallback: string): string {
  const named = typeof (raw as { path?: unknown })?.path === 'string' ? (raw as { path: string }).path : ''
  return normalizeRemotePath(named) ?? fallback
}

/**
 * A reply to `browse`. The reply may name the directory it listed (the Host resolves a
 * home directory this half never guesses), and its path wins over the requested one.
 */
export function listingOf(raw: unknown, host: string, requested: string): DirView {
  return entriesView(raw, host, pathOfReply(raw, requested))
}

/** A failed listing: no rows, one message, and no selection to carry forward. */
export function dirErrorView(host: string, path: string, message: string): DirView {
  return {
    phase: 'error',
    host,
    path,
    entries: [],
    chosen: null,
    message: message.length > 0 ? message : 'directory listing failed',
  }
}

/**
 * Choose the workspace root. Only a directory the current page actually offers counts --
 * the directory being listed itself is offered too, so "use this folder" needs no extra call.
 */
export function chooseDir(view: DirView, path: string): DirView {
  const normal = normalizeRemotePath(path)
  if (normal === null) return view
  if (normal !== view.path && !view.entries.some(row => row.isDir && row.path === normal)) return view
  if (view.chosen === normal) return view
  return { ...view, chosen: normal }
}

/** The cache key for one listing: host and normalised path, kept apart by NUL. */
export function pathKey(host: string, path: string): string {
  const normal = normalizeRemotePath(path) ?? ''
  return host + String.fromCharCode(0) + normal
}

/**
 * Listings already paid for, least-recently-used first out. `set` is only ever called with a
 * real reply, so a failure cannot hide in here; `invalidate` drops one entry (after a mkdir
 * the parent listing is stale).
 */
export class RemoteDirCache {
  private readonly limit: number
  /** Insertion order is also recency order (an LRU on hits, refreshed on set). */
  private readonly rows = new Map<string, DirEntry[]>()

  constructor(options: { limit?: number } = {}) {
    this.limit = Math.max(1, options.limit ?? DIR_CACHE_LIMIT)
  }

  /** The cached listing, or null (a miss is not an empty directory). */
  get(host: string, path: string): DirEntry[] | null {
    const key = pathKey(host, path)
    const hit = this.rows.get(key)
    if (hit === undefined) return null
    this.rows.delete(key)
    this.rows.set(key, hit)
    return hit
  }

  /** Remember a good reply, evicting the least recently used when full. */
  set(host: string, path: string, entries: readonly DirEntry[]): void {
    const key = pathKey(host, path)
    this.rows.delete(key)
    this.rows.set(key, [...entries])
    while (this.rows.size > this.limit) {
      const oldest = this.rows.keys().next().value
      if (oldest === undefined) break
      this.rows.delete(oldest)
    }
  }

  /** Drop one listing (the parent after a mkdir); a stale row must not outlive the change. */
  invalidate(host: string, path: string): void {
    this.rows.delete(pathKey(host, path))
  }

  /** How many listings are held. */
  get size(): number {
    return this.rows.size
  }
}

/**
 * Debounce for a typed path. `input` records the keystroke and moves the deadline; `due`
 * reports the value to list once the quiet window has passed, and clears it so one keystroke
 * cannot fire twice.
 */
export class TypeAhead {
  private value = ''
  private deadline = -1

  /** Record a keystroke at `now`; returns the absolute time it will be due. */
  input(value: string, now: number): number {
    this.value = value
    this.deadline = now + DEBOUNCE_MS
    return this.deadline
  }

  /** What to list when `now` has passed the quiet window, else null. */
  due(now: number): string | null {
    if (this.deadline < 0 || now < this.deadline) return null
    const value = this.value
    this.cancel()
    return value
  }

  /** Forget the pending keystrokes (the page closed, or the dialog was withdrawn). */
  cancel(): void {
    this.deadline = -1
    this.value = ''
  }
}

/**
 * Request generations. Every request takes the token it was issued under; a reply is only
 * allowed to repaint the page when its token is still the current one.
 */
export class Generation {
  private token = 0

  /** Issue a token for a new request. */
  next(): number {
    this.token += 1
    return this.token
  }

  /** Whether `token` is still the newest one. */
  current(token: number): boolean {
    return token === this.token
  }

  /** Invalidate everything already in flight. */
  bump(): void {
    this.token += 1
  }
}
