/**
 * client/flow-model.ts -- the host page's whole decision making, as values.
 *
 * The directory-flow holes hand the occupant a conversation (open/busy/onPicked/
 * onCancel/onError); everything the page decides about that conversation lives here so
 * it can be asserted without a DOM: which phase is showing, which hosts are offered,
 * and which one (if any) the operator picked. Three rules are worth naming:
 *
 *   1. No host is ever preselected. A page that opens with a host already chosen turns
 *      a deliberate choice into an accident, so `chosen` starts null and is only ever
 *      set by an id that is in the offered list.
 *   2. An unknown id selects nothing. `chooseHost` refuses an id the list does not
 *      contain instead of remembering it, so a stale row can never become a binding.
 *   3. Empty and error are different facts. Zero hosts is a ready page with nothing to
 *      offer; a failed load is an error with a message and no rows. Neither is an empty
 *      success.
 */

/** Slot id this package occupies (the plan pins it to the package short name). */
export const SLOT_ID = 'dsh-remote-workspace'

/** Rank inside the hole: the flow is an entry surface, so it renders behind owners. */
export const FLOW_PRIORITY = -100

/**
 * The two directory-flow holes the plan names. `conversation.hero` is not occupied: the
 * hero picker already offers a local directory, and a second host picker there would
 * present two different meanings of "Add workspace" side by side.
 */
export const FLOW_SLOTS = ['sidebar.workspaces.directoryFlow', 'workspace.picker.directoryFlow'] as const

/** One occupied hole. */
export type FlowSlot = (typeof FLOW_SLOTS)[number]

/** One host the Host offered, already reduced to what a row shows. */
export interface HostRow {
  /** Host handle: the only field that is ever selected or sent back. */
  readonly id: string
  /** What the row prints; the id when the Host named none. */
  readonly label: string
}

/** What the page is doing right now. `closed` renders nothing. */
export type FlowPhase = 'closed' | 'loading' | 'ready' | 'empty' | 'error'

/** The whole page state: no React, no requests, just these five fields. */
export interface FlowView {
  readonly phase: FlowPhase
  readonly hosts: readonly HostRow[]
  /** The picked host id, or null. Never pre-filled. */
  readonly chosen: string | null
  /** The error message for `phase: 'error'`; null otherwise. */
  readonly message: string | null
}

/** The page before anything happened. */
export const CLOSED: FlowView = { phase: 'closed', hosts: [], chosen: null, message: null }

/** A closed conversation renders nothing, whatever it held before. */
export function openView(open: boolean, previous: FlowView): FlowView {
  if (!open) return CLOSED
  if (previous.phase !== 'closed') return previous
  return { phase: 'loading', hosts: [], chosen: null, message: null }
}

/**
 * A refresh keeps the rows already on screen (no flicker) but drops any selection that
 * the refresh cannot vouch for; the reply re-decides both.
 */
export function loadingView(previous: FlowView): FlowView {
  const hosts = previous.phase === 'ready' ? previous.hosts : []
  return { phase: 'loading', hosts, chosen: previous.chosen, message: null }
}

/**
 * Reduce whatever the Host replied to the rows the page can print. Strings and objects
 * are both accepted (the Host half offers `{id, name}`), unknown shapes are dropped, and
 * duplicates keep their first place: a host listed twice is still one host.
 */
export function normalizeHosts(raw: unknown): HostRow[] {
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as { hosts?: unknown })?.hosts) ? (raw as { hosts: unknown[] }).hosts : []
  const rows: HostRow[] = []
  const seen = new Set<string>()
  for (const item of list) {
    const id = typeof item === 'string' ? item : typeof item === 'object' && item !== null ? firstString(item, ['id', 'name', 'host']) : ''
    if (id.length === 0 || seen.has(id)) continue
    seen.add(id)
    const label = typeof item === 'object' && item !== null ? firstString(item, ['label', 'title', 'name']) : ''
    rows.push({ id, label: label.length > 0 ? label : id })
  }
  return rows
}

/** The reply a ready page shows: rows, or the empty fact when there are none. */
export function hostsView(raw: unknown, previous?: FlowView): FlowView {
  const hosts = normalizeHosts(raw)
  if (hosts.length === 0) return { phase: 'empty', hosts, chosen: null, message: null }
  const kept = previous?.chosen != null && hosts.some(row => row.id === previous.chosen) ? previous.chosen : null
  return { phase: 'ready', hosts, chosen: kept, message: null }
}

/** A failed load: no rows, one message, and no selection to carry forward. */
export function errorView(message: string): FlowView {
  return { phase: 'error', hosts: [], chosen: null, message: message.length > 0 ? message : 'host listing failed' }
}

/**
 * Pick a host. An id the list does not offer changes nothing -- refusing to remember an
 * unknown row is what keeps a stale click from becoming a binding.
 */
export function chooseHost(view: FlowView, id: string): FlowView {
  if (view.phase !== 'ready') return view
  if (!view.hosts.some(row => row.id === id)) return view
  if (view.chosen === id) return view
  return { ...view, chosen: id }
}

/** Whether the page may hand anything forward: a ready list with a live selection. */
export function isCommitAllowed(view: FlowView): boolean {
  return view.phase === 'ready' && view.chosen !== null && view.hosts.some(row => row.id === view.chosen)
}

/** The occupied cells this package registers, in the order apply() installs them. */
export function registrationPlan(): readonly { readonly name: FlowSlot; readonly priority: number }[] {
  return FLOW_SLOTS.map(name => ({ name, priority: FLOW_PRIORITY }))
}

/** First non-empty string among `keys`; the empty string when none is. */
function firstString(item: object, keys: readonly string[]): string {
  for (const key of keys) {
    const value = (item as Record<string, unknown>)[key]
    if (typeof value === 'string' && value.length > 0) return value
  }
  return ''
}
