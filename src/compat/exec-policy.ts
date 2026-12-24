/**
 * Structural view of the alpha.1 `execHostPolicy` service.
 *
 * Old hosts expose the selection through `toolExecHosts.selectionOf/set`; alpha.1
 * splits that into an execution-host registry (`execHosts.list()`) plus this policy
 * service (`currentHost`, `setAllowedHosts`, `setCurrentHost`). Everything here is
 * capability-probed, never selected by a host version string.
 */

/** The two machine shapes the Host policy stores. */
export type AllowedHost =
  | { readonly kind: 'local' }
  | { readonly kind: 'exec-host'; readonly id: string; readonly cwd: string }

/** The methods the compatibility branch needs; all three must be functions. */
export interface PolicyServiceLike {
  currentHost(session: unknown): unknown
  setAllowedHosts(session: unknown, hosts: readonly AllowedHost[]): unknown
  setCurrentHost(agent: unknown, host: AllowedHost, signal?: AbortSignal): unknown
}

/** True only for an object that exposes the complete exec-host policy surface. */
export function isPolicyService(value: unknown): value is PolicyServiceLike {
  if (value === null || typeof value !== 'object') return false
  const candidate = value as Partial<PolicyServiceLike>
  return typeof candidate.currentHost === 'function'
    && typeof candidate.setAllowedHosts === 'function'
    && typeof candidate.setCurrentHost === 'function'
}

/** The selection shape shared by the admission and the remote bridge. */
export interface CurrentHostSelection {
  readonly host: string
  readonly cwd: string
}

/**
 * Normalise what `currentHost()` returned: an execution host becomes
 * `{host: id, cwd}`, while the local machine (and anything malformed) has no
 * remote claim.
 */
export function normalizeCurrentHost(raw: unknown): CurrentHostSelection | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const value = raw as { kind?: unknown; id?: unknown; cwd?: unknown }
  if (value.kind !== 'exec-host') return undefined
  if (typeof value.id !== 'string' || value.id.trim() === '') return undefined
  if (typeof value.cwd !== 'string' || value.cwd.trim() === '') return undefined
  return { host: value.id, cwd: value.cwd }
}
