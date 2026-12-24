/*
 * hosts.ts — the host list, which is never a selection.
 *
 * The host gives us hosts; it does not give us an active one. So this module emits
 * entries with exactly one field (`name`), preserves the source order (a picker that
 * reorders itself is a race the user sees), drops the local pseudo-host, and treats a
 * missing or throwing host service as an empty list with an optional reason. Phase 3
 * creates a selection from a click; nothing here preselects anything.
 */

import type { Family } from './compat/family.ts'

/** One offerable host. `name` is the only field: no `active`, no `selected`, no ssh jump. */
export interface HostEntry {
  readonly name: string
}

/** One host the Host's execution-host service offers: its HANDLE and how it is displayed. */
export interface ExecHostOffer {
  readonly handle?: unknown
  readonly displayName?: unknown
}

/**
 * The HANDLE the Host's old `toolExecHosts.set(session, target)` / alpha.1
 * `execHostPolicy.setCurrentHost(agent, host)` accepts for one ssh alias.
 *
 * `toolExecHosts.hosts()` lists execution hosts by handle; the ssh family registers each
 * host as `ssh-<alias>` (dsh-exec-host-ssh `handle`). A binding stores the bare ssh ALIAS
 * because that is what `ssh` resolves. Handing the alias to `set()` throws `unknown host`,
 * the admission answers ok:false, and the pre-step hook rejects the turn: the session ends
 * `blocked` in about 40 ms and `bash pwd` never runs (findings 24). This maps one to the
 * other from the Host's own list; a handle equal to the alias is taken as-is.
 * @param offers - the value `hosts()` returned (array of offers), or anything else.
 * @param alias - the ssh alias a binding names.
 * @returns the handle to pass to `set`, or null when this Host offers no such host.
 */
export function execHostHandleOf(offers: unknown, alias: string): string | null {
  if (!Array.isArray(offers) || typeof alias !== 'string' || alias.trim() === '') return null
  const names = new Set<string>()
  for (const offer of offers as readonly ExecHostOffer[]) {
    if (offer === null || typeof offer !== 'object') continue
    if (typeof offer.handle === 'string' && offer.handle.trim() !== '') names.add(offer.handle)
  }
  if (names.has(alias)) return alias
  const sshHandle = 'ssh-' + alias
  if (names.has(sshHandle)) return sshHandle
  return null
}

/** Where the hosts came from; `none` means the service was absent or unreadable. */
export type HostSource = 'exec-host' | 'ssh-config' | 'none'

export interface HostsResult {
  readonly hosts: readonly HostEntry[]
  readonly source: HostSource
  /** The service's own failure message, when a source was configured but unreadable. */
  readonly error?: string
}

/** The one method this module reads; the service's remaining surface stays untouched. */
export interface HostServiceLike {
  readonly listHosts?: () => unknown
  /** alpha.1 `execHosts.list()`: ExecHostInfo rows (`handle`, `displayName`). */
  readonly list?: () => unknown
}

/**
 * What may answer when the Host offers no host service at all.
 *
 * A stock 0.3 web cell registers `webServer` and `sessions` but nothing that lists hosts,
 * so without a fallback the picker is an honest dead end (findings 14). The fallback is the
 * user's OWN ssh config: aliases only, never a guess, and never consulted while the Host
 * itself can answer.
 */
export interface HostFallback {
  /** The user's ssh aliases; absent means this deployment has no fallback source. */
  readonly sshConfig?: () => { readonly hosts: readonly string[]; readonly error?: string }
}

/** Aliases as entries: the same one-field shape the service path produces. */
function namesToEntries(names: readonly string[]): HostEntry[] {
  const seen = new Set<string>()
  const hosts: HostEntry[] = []
  for (const raw of names) {
    if (typeof raw !== 'string') continue
    const name = raw.trim()
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    hosts.push({ name })
  }
  return hosts
}

function nameOf(raw: unknown): string | null {
  if (raw === null || typeof raw !== 'object') return null
  const candidate = raw as { name?: unknown; displayName?: unknown; handle?: unknown }
  for (const value of [candidate.name, candidate.displayName, candidate.handle]) {
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    if (trimmed !== '') return trimmed
  }
  return null
}

function isLocal(raw: unknown): boolean {
  return raw !== null && typeof raw === 'object' && (raw as { local?: unknown }).local === true
}

/**
 * Normalise whatever the host returned into offerable entries. Junk is skipped rather
 * than reported: the caller is rendering a picker, not validating a document.
 */
export function normalizeHosts(raw: unknown): HostEntry[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const hosts: HostEntry[] = []
  for (const item of raw) {
    if (isLocal(item)) continue
    const name = nameOf(item)
    if (name === null || seen.has(name)) continue
    seen.add(name)
    hosts.push({ name })
  }
  return hosts
}

/**
 * Read the host list. The family names the source (`exec-host` for 0.3, `ssh-config`
 * for 0.2), and nothing else is consulted: no env var, no config key, no cache that
 * could outlive the host it described.
 */
export function listHosts(
  service: HostServiceLike | null | undefined,
  family: Family,
  fallback?: HostFallback,
): HostsResult {
  const source: HostSource = family === 'modern' ? 'exec-host' : family === 'compat-0.2' ? 'ssh-config' : 'none'
  // An unsupported family means the HOST mounts nothing we can drive -- but the picker
  // reads the USER's own `~/.ssh/config`, which is the user's data and not the Host's
  // feature. So the fallback is still offered; `source` says which file answered.
  if (source === 'none' && typeof fallback?.sshConfig !== 'function') return { hosts: [], source }
  const readService = typeof service?.listHosts === 'function'
    ? service.listHosts
    : typeof service?.list === 'function'
      ? service.list
      : undefined
  const asked = typeof readService === 'function'
  let answered: HostEntry[] = []
  if (asked) {
    try {
      answered = normalizeHosts(readService.call(service))
    } catch (error) {
      // An unreadable host service is a fact the picker must survive: an empty list beats
      // a crash, and the message rides along for the log line. A wall is never papered
      // over by the fallback -- that would hide the real failure.
      return {
        hosts: [],
        source: 'none',
        error: error instanceof Error ? error.message : String(error),
      }
    }
    // A service that NAMES hosts is never overridden. An empty answer names none, so the
    // user's own ssh config may still answer: a service existing is not the same as a
    // service having hosts (a 0.3 cell's exec-host store starts empty -- findings 15).
    if (answered.length > 0) return { hosts: answered, source }
  }
  if (typeof fallback?.sshConfig !== 'function') {
    // Nothing answered and nothing may: no service at all reads as `none`, an empty
    // service keeps the family's own name so the caller can tell the two apart.
    return asked ? { hosts: answered, source } : { hosts: [], source: 'none' }
  }
  try {
    const read = fallback.sshConfig()
    return {
      hosts: namesToEntries(read.hosts),
      source: 'ssh-config',
      ...(typeof read.error === 'string' ? { error: read.error } : {}),
    }
  } catch (error) {
    return {
      hosts: [],
      source: 'none',
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
