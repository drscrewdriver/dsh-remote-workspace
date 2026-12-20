/*
 * link-model.ts -- what a `dsh-resource://file/…` link means to THIS plugin.
 *
 * The host names a file through a Session; a remote workspace owns the Session,
 * not the filesystem. So an address is claimed only when the client binding
 * table names that Session, and the path it carries then has to land inside
 * that binding's root -- by component, after `..` folding. Every rule here is a
 * decision over strings (no fetch, no JSX), so each one can be asserted.
 *
 * The absolute scope is NOT claimed: `dsh-resource://file/absolute/…` names a
 * host-local file, and the built-in viewer keeps it (task_44's fallback).
 * @module
 */

/** One parsed file link: the host grammar's scope, plus the line a link may carry. */
export type FileTarget =
  | { readonly scope: 'session'; readonly sessionId: string; readonly path: string; readonly line?: number }
  | { readonly scope: 'absolute'; readonly path: string; readonly line?: number }

/** What a binding must offer for a link to resolve against it. */
export interface LinkBinding {
  readonly id: string
  readonly host: string
  readonly root: string
}

/** A link that resolves: which workspace answers, and the remote path to read. */
export interface RemoteFileTarget {
  readonly id: string
  readonly host: string
  readonly root: string
  /** Remote path, absolute from the host's point of view. */
  readonly path: string
  readonly line?: number
}

const PREFIX = 'dsh-resource://file/'

/** The positive integer a suffix names, or undefined: `?line=7`, `#L12`, `#12`. */
function lineOf(suffix: string): number | undefined {
  const named = /(?:^|[?&#])line=(\d+)/i.exec(suffix)
  const hash = /^#(?:L)?(\d+)$/i.exec(suffix)
  const digits = named !== null ? named[1] : hash !== null ? hash[1] : undefined
  if (digits === undefined) return undefined
  const line = Number(digits)
  return Number.isSafeInteger(line) && line > 0 ? line : undefined
}

/**
 * Read a `dsh-resource://file/…` address into its scope, path and line.
 * @param raw - a candidate link, as it arrives from the transcript.
 * @returns the parts, or undefined when the string is not a file address we parse.
 */
export function parseFileTarget(raw: unknown): FileTarget | undefined {
  if (typeof raw !== 'string' || !raw.startsWith(PREFIX)) return undefined
  const end = raw.search(/[?#]/)
  const body = raw.slice(PREFIX.length, end === -1 ? undefined : end)
  const suffix = end === -1 ? '' : raw.slice(end)
  const line = lineOf(suffix)
  const [scope, ...rest] = body.split('/')
  try {
    if (scope === 'session') {
      const [id, ...segments] = rest
      if (!id || segments.length === 0) return undefined
      const path = segments.map(decodeURIComponent).join('/')
      if (path === '') return undefined
      const base = { scope: 'session' as const, sessionId: decodeURIComponent(id), path }
      return line === undefined ? base : { ...base, line }
    }
    if (scope === 'absolute') {
      const unc = rest[0] === '' && rest.length > 1
      const segments = (unc ? rest.slice(1) : rest).map(decodeURIComponent)
      if (segments.length === 0 || segments[0] === '') return undefined
      const path = unc ? `//${segments.join('/')}` : segments.join('/')
      const base = { scope: 'absolute' as const, path }
      return line === undefined ? base : { ...base, line }
    }
    return undefined
  } catch {
    // decodeURIComponent throws URIError on a malformed escape.
    return undefined
  }
}

/** A root as a `/`-separated path with no trailing slash (except a bare `/`). */
function trimRoot(root: string): string {
  const flat = root.replace(/\\/g, '/').replace(/\/+$/, '')
  return flat === '' ? '/' : flat
}

/** Fold `.` and `..` in an absolute `/`-separated path. */
function fold(path: string): string {
  const parts: string[] = []
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') { parts.pop(); continue }
    parts.push(segment)
  }
  return `/${parts.join('/')}`
}

/** Whether `candidate` is `root` itself or inside it, by whole component. */
function isUnder(root: string, candidate: string): boolean {
  if (candidate === root) return true
  return candidate.startsWith(root === '/' ? '/' : `${root}/`)
}

/**
 * Resolve a parsed link against the client binding table.
 * @param target - the parsed link, or undefined when it was not a file address.
 * @param bindings - Session id to the binding the page holds for it.
 * @returns the workspace that answers, its host, and the remote path; undefined when no binding claims the link.
 */
export function resolveRemoteTarget(
  target: FileTarget | undefined,
  bindings: ReadonlyMap<string, LinkBinding>,
): RemoteFileTarget | undefined {
  if (target === undefined || target.scope !== 'session') return undefined
  const binding = bindings.get(target.sessionId)
  if (binding === undefined) return undefined
  const root = trimRoot(binding.root)
  const raw = target.path.startsWith('/') ? target.path : `${root}/${target.path}`
  const path = fold(raw)
  if (path === '/' && root !== '/') return undefined
  if (!isUnder(root, path)) return undefined
  const base = { id: binding.id, host: binding.host, root, path }
  return target.line === undefined ? base : { ...base, line: target.line }
}

/**
 * Whether the page may claim a link at all -- the only question the host asks.
 * @param target - the parsed link.
 * @param bindings - Session id to the binding the page holds for it.
 */
export function canOpenTarget(
  target: FileTarget | undefined,
  bindings: ReadonlyMap<string, LinkBinding>,
): boolean {
  return resolveRemoteTarget(target, bindings) !== undefined
}
