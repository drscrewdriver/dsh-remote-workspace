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
}

function nameOf(raw: unknown): string | null {
  if (raw === null || typeof raw !== 'object') return null
  const name = (raw as { name?: unknown }).name
  if (typeof name !== 'string') return null
  const trimmed = name.trim()
  return trimmed === '' ? null : trimmed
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
export function listHosts(service: HostServiceLike | null | undefined, family: Family): HostsResult {
  const source: HostSource = family === 'modern' ? 'exec-host' : family === 'compat-0.2' ? 'ssh-config' : 'none'
  if (source === 'none') return { hosts: [], source }
  if (typeof service?.listHosts !== 'function') return { hosts: [], source: 'none' }
  try {
    return { hosts: normalizeHosts(service.listHosts()), source }
  } catch (error) {
    // An unreadable ssh config is a fact the picker must survive: an empty list beats
    // a crash, and the message rides along for the log line.
    return {
      hosts: [],
      source: 'none',
      error: error instanceof Error ? error.message : String(error),
    }
  }
}