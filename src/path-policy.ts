/**
 * path-policy.ts — the one place a remote path is resolved under a workspace root.
 *
 * The Phase-3 rules, stated once:
 *
 *   1. A root is realpathed EXACTLY ONCE, when the policy is built. Every later
 *      question compares canonical strings, so listing 500 entries costs no
 *      filesystem calls.
 *   2. Containment is by COMPONENT, never by prefix: `/data/proj` does not contain
 *      `/data/proj2`.
 *   3. `..` folds inside the root; a candidate that climbs above it is
 *      `outside-root`, never repaired.
 *   4. Windows: separators are interchangeable, the drive letter is upper-cased, and
 *      containment compares case-insensitively. UNC roots keep `//server/share`.
 *   5. A link is never followed: `lstat` is the default view (DEFAULT_LINK_POLICY)
 *      and `descend` refuses a link under the root.
 */
import { realpathSync } from 'node:fs'
import { isAbsoluteRemotePath, isDriveStart, isListableName, splitRemotePath } from './browse.ts'

/** The two ways a candidate can be wrong without naming a host. */
export type PathCode = 'refused' | 'outside-root'

export interface PathVerdict {
  readonly ok: boolean
  /** Canonical path when ok; the refused input (trimmed) otherwise. */
  readonly path: string
  readonly code?: PathCode
  readonly message?: string
}

export interface RootPolicy {
  /** The root as the caller wrote it, canonical: `C:/x`, `//server/share`, `/x`. */
  readonly root: string
  /** What `realpath` said. Equal to `root` when the root does not resolve yet. */
  readonly realRoot: string
  readonly win32: boolean
  /** Comparison keys (link form + real form), so a caller may use either spelling. */
  readonly keys: readonly string[]
}

export interface RootOptions {
  /** Injected for tests; defaults to `realpathSync`. Called at most once. */
  readonly realpath?: (path: string) => string
  /** Injected for tests; defaults to the running platform. */
  readonly win32?: boolean
}

/** A report of an entry as `lstat` sees it: a link is a link, not its target. */
export interface LstatLike {
  readonly isSymbolicLink?: () => boolean
  readonly isDirectory?: () => boolean
}

/** The default view of a directory entry. There is no "follow" mode in v0.1. */
export const DEFAULT_LINK_POLICY = 'lstat' as const

const CONTROL = /[\u0000-\u001f\u007f]/
const BACKSLASH = String.fromCharCode(92)
const UNC_START = BACKSLASH + BACKSLASH

function refuse(raw: string, code: PathCode, message: string): PathVerdict {
  return { ok: false, path: raw, code, message }
}

/** The prefix a canonical path keeps (a drive, a UNC pair, or the POSIX root). */
function prefixOf(text: string): { prefix: string; segments: string[] } {
  const parts = splitRemotePath(text)
  if (isDriveStart(text)) return { prefix: `${text.charAt(0).toUpperCase()}:/`, segments: parts.slice(1) }
  // A leading separator pair is a UNC server/share; one component is not, and a
  // single leading separator is the POSIX root.
  const doubled = text.startsWith(UNC_START) || text.startsWith('//')
  if (doubled && parts.length >= 2) {
    return { prefix: `//${parts[0]}/${parts[1]}/`, segments: parts.slice(2) }
  }
  return { prefix: '/', segments: parts }
}

/** Fold `.` and `..` and normalise separators. `null` means the path climbed out. */
function foldCanonical(text: string): string | null {
  const { prefix, segments } = prefixOf(text)
  const kept: string[] = []
  for (const segment of segments) {
    if (segment === '.') continue
    if (segment === '..') {
      if (kept.length === 0) return null
      kept.pop()
      continue
    }
    kept.push(segment)
  }
  return kept.length === 0 ? prefix : prefix + kept.join('/')
}

function comparisonKey(path: string, win32: boolean): string {
  return win32 ? path.toLowerCase() : path
}

/** True when `candidate` is the root itself or lives under it, by component. */
function isUnder(key: string, candidate: string, win32: boolean): boolean {
  const root = comparisonKey(key, win32)
  const path = comparisonKey(candidate, win32)
  if (path === root) return true
  return path.startsWith(root.endsWith('/') ? root : `${root}/`)
}

/**
 * Build the policy for one workspace root. `realpath` runs once here; a root that
 * does not exist yet (a placeholder about to be created) keeps its own spelling.
 * A malformed root is a programming error: callers validate the root first.
 */
export function createRootPolicy(rawRoot: unknown, options: RootOptions = {}): RootPolicy {
  if (typeof rawRoot !== 'string') throw new TypeError('a workspace root is a string')
  const text = rawRoot.trim()
  if (text === '') throw new TypeError('a workspace root is required')
  if (CONTROL.test(text)) throw new TypeError('a workspace root may not carry control characters')
  if (!isAbsoluteRemotePath(text)) throw new TypeError('a workspace root must be absolute')
  const root = foldCanonical(text)
  if (root === null) throw new TypeError('a workspace root may not climb above itself')

  const win32 = options.win32 ?? process.platform === 'win32'
  const realpath = options.realpath ?? realpathSync
  let realRoot = root
  try {
    const folded = foldCanonical(String(realpath(root)))
    if (folded !== null) realRoot = folded
  } catch {
    // The root does not resolve yet: the placeholder flow creates it afterwards.
    realRoot = root
  }
  const keys = realRoot === root ? [root] : [root, realRoot]
  return { root, realRoot, win32, keys }
}

/**
 * Validate and canonicalise a remote path without knowing a root: absolute, no
 * control characters, `.`/`..` folded. Containment is `resolveUnderRoot`'s job.
 */
export function foldPath(raw: unknown): PathVerdict {
  if (typeof raw !== 'string') return refuse('', 'refused', 'a remote path is required')
  const text = raw.trim()
  if (text === '') return refuse('', 'refused', 'a remote path is required')
  if (CONTROL.test(text)) return refuse(text, 'refused', 'a remote path may not carry control characters')
  if (!isAbsoluteRemotePath(text)) return refuse(text, 'refused', 'a remote path must be absolute')
  const folded = foldCanonical(text)
  if (folded === null) return refuse(text, 'outside-root', 'a parent segment (..) may not climb above the root')
  return { ok: true, path: folded }
}

/** A canonical candidate that stays inside this policy's root, or the reason why not. */
export function resolveUnderRoot(policy: RootPolicy, raw: unknown): PathVerdict {
  const verdict = foldPath(raw)
  if (!verdict.ok) return verdict
  const inside = policy.keys.some((key) => isUnder(key, verdict.path, policy.win32))
  if (!inside) return refuse(verdict.path, 'outside-root', 'a remote path must stay inside its workspace root')
  return verdict
}

/** Is this (already canonical or canonicalisable) path inside the root? */
export function isUnderRoot(policy: RootPolicy, raw: unknown): boolean {
  return resolveUnderRoot(policy, raw).ok
}

/** A name a host may return for one entry: one component, never a dot segment. */
export function isSafeRemoteName(raw: unknown): raw is string {
  return isListableName(raw)
}

/** What an `lstat` view says, without ever looking through a link. */
export function kindOfLstat(stat: unknown): 'link' | 'dir' | 'file' | 'other' {
  if (stat === null || typeof stat !== 'object') return 'other'
  const view = stat as LstatLike
  if (typeof view.isSymbolicLink === 'function' && view.isSymbolicLink()) return 'link'
  if (typeof view.isDirectory === 'function') return view.isDirectory() ? 'dir' : 'file'
  return 'other'
}

/**
 * One safe name joined to a directory already inside the root. A name that is a
 * path (separator, `.` or `..`) is refused, and so is a link under the root when
 * the caller hands in an `lstat` view.
 */
export function descend(policy: RootPolicy, dir: unknown, name: unknown, stat?: unknown): PathVerdict {
  const parent = resolveUnderRoot(policy, dir)
  if (!parent.ok) return parent
  if (!isSafeRemoteName(name)) {
    return refuse(parent.path, 'refused', 'an entry name is one component: no separator, no dot segment')
  }
  const child = parent.path.endsWith('/') ? parent.path + name : `${parent.path}/${name}`
  const resolved = resolveUnderRoot(policy, child)
  if (!resolved.ok) return resolved
  if (stat !== undefined && kindOfLstat(stat) === 'link') {
    return refuse(resolved.path, 'refused', 'a link under the root is never followed')
  }
  return resolved
}
