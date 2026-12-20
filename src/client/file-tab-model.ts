/**
 * file-tab-model.ts -- the tab body is a claim, and this file decides it.
 *
 * The host routes a `dsh-resource://file/…` address by ranking registered tab types:
 * a glob narrows the candidates, `canOpen` vetoes, the highest band wins. This plugin
 * declares its own kind (never the built-in `file` one, which it must not shadow), so the
 * built-in viewer keeps every address this file refuses -- that refusal is task_44's
 * fallback, written as a decision instead of a comment.
 *
 * A claim needs a Session the client binding table names AND a path inside that binding's
 * root; both rules already live in `link-model`, so nothing here re-decides them.
 * @module
 */
import {
  canOpenTarget,
  parseFileTarget,
  resolveRemoteTarget,
  type LinkBinding,
  type RemoteFileTarget,
} from './link-model.ts'

/** The identity this package's tab registers under (its body and title seats key on it). */
export const FILE_TAB_ID = '@drscrewdriver/dsh-remote-workspace#file'

/** Its own kind: taking the built-in `file` kind over would hide the local viewer. */
export const FILE_TAB_KIND = 'remote-workspace.file'

/** Only Session-scoped addresses: `absolute/` stays the built-in viewer's. */
export const FILE_TAB_PATTERNS = ['dsh-resource://file/session/**'] as const

/** The band that outranks a built-in viewer for the addresses this file accepts. */
export const FILE_TAB_PRIORITY = 'extension' as const

/** How the page reads its binding table at claim time (a thunk: the table moves). */
export type BindingsOf = () => ReadonlyMap<string, LinkBinding>

/** One binding row as the Host reports it. */
interface BindingRow {
  readonly sessionId?: unknown
  readonly id?: unknown
  readonly host?: unknown
  readonly root?: unknown
}

function nonEmpty(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.trim() !== ''
}

/**
 * Fold the Host's binding rows into the table a link is resolved against.
 * A row naming no session, host or root is dropped: a half-written binding would make a
 * link look claimable and then fail on the way to the file.
 * @param rows - what the bindings op answered.
 * @returns session id to binding, empty when nothing is readable.
 */
export function bindingIndex(rows: unknown): ReadonlyMap<string, LinkBinding> {
  const table = new Map<string, LinkBinding>()
  const list = Array.isArray(rows)
    ? rows
    : Array.isArray((rows as { readonly sessions?: unknown } | null)?.sessions)
      ? (rows as { readonly sessions: unknown[] }).sessions
      : []
  for (const candidate of list as readonly BindingRow[]) {
    if (candidate == null) continue
    const { sessionId, id, host, root } = candidate
    if (!nonEmpty(sessionId) || !nonEmpty(host) || !nonEmpty(root)) continue
    // The Host reports the workspace id empty for a session-scoped claim: the root is then
    // the identity a link is keyed by, and two sessions on one root stay distinct rows.
    table.set(sessionId, { id: nonEmpty(id) ? id : root, host, root })
  }
  return table
}

/**
 * The workspace a link belongs to, or undefined when the page must not claim it.
 * @param address - the address the router handed us.
 * @param bindingsOf - the client binding table, read now.
 */
export function claimOf(address: unknown, bindingsOf: BindingsOf): RemoteFileTarget | undefined {
  return resolveRemoteTarget(parseFileTarget(address), bindingsOf())
}

/**
 * Whether this tab type will open an address -- the router's only question.
 * @param address - a matched address.
 * @param bindingsOf - the client binding table, read now.
 */
export function acceptsAddress(address: string, bindingsOf: BindingsOf): boolean {
  return canOpenTarget(parseFileTarget(address), bindingsOf())
}

/**
 * The chip text for a claimed address: the file's own name, plus the line it named.
 * @param address - the address being opened.
 * @param bindingsOf - the client binding table, read now.
 */
export function tabTitle(address: string, bindingsOf: BindingsOf): string {
  const claim = claimOf(address, bindingsOf)
  if (claim === undefined) return 'remote file'
  const name = claim.path.slice(claim.path.lastIndexOf('/') + 1)
  const label = name === '' ? claim.path : name
  return claim.line === undefined ? label : label + ':' + claim.line
}

/** The static face the host's tab registry takes: recognition, veto, rank, chip. */
export interface FileTabDefinition {
  readonly id: string
  readonly kind: string
  readonly patterns: readonly string[]
  readonly priority: 'extension' | 'builtin' | 'fallback'
  readonly canOpen: (address: string) => boolean
  readonly title: (address: string) => string
}

/**
 * The definition to register, with the binding table injected as a thunk so a binding
 * created after this row still counts.
 * @param bindingsOf - the client binding table, read at each decision.
 */
export function fileTabDefinition(bindingsOf: BindingsOf): FileTabDefinition {
  return {
    id: FILE_TAB_ID,
    kind: FILE_TAB_KIND,
    patterns: FILE_TAB_PATTERNS,
    priority: FILE_TAB_PRIORITY,
    canOpen: (address: string) => acceptsAddress(address, bindingsOf),
    title: (address: string) => tabTitle(address, bindingsOf),
  }
}

/**
 * The table the ROUTER sees.
 *
 * Routing asks one synchronous question per click, and the Host answers binding rows
 * asynchronously; so the page keeps what it has already been told. Every row the panel or
 * the tab learns is folded in here, and the table is never cleared by a narrower answer --
 * a session that is not the one on screen is still a session the page may later route.
 *
 * The direction of the default is the safety property: an empty table claims NOTHING, so a
 * link the page has not seen a binding for falls back to the built-in viewer instead of
 * being claimed and then failing to read. That fallback is task_44, as a decision.
 */
export class BindingCache {
  private rows: unknown[] = []

  /** Fold one answer in; unusable rows simply produce no entries. */
  note(rows: unknown): void {
    const folded = bindingIndex(rows)
    if (folded.size === 0) return
    const merged = new Map(this.table())
    for (const [sessionId, binding] of folded) merged.set(sessionId, binding)
    this.rows = [...merged].map(([sessionId, binding]) => ({
      sessionId,
      id: binding.id,
      host: binding.host,
      root: binding.root,
    }))
  }

  /** The table as it stands, ready for a routing decision. */
  table(): ReadonlyMap<string, LinkBinding> {
    return bindingIndex(this.rows)
  }
}
