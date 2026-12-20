/**
 * panel-model.ts -- what the Session panel gains for a bound session, and nothing more.
 *
 * The host exposes `conversation.session.panel.section` (a list slot, session scope), so a
 * plugin can add a section the panel draws beside the built-in Environment rows. The rule
 * stays the same as the explorer's: a LOCAL session has no claim, so `sectionOf` returns
 * null and the panel renders exactly what it rendered before this plugin was installed.
 * A half-written binding (blank host or root) is also null -- a section with an empty row
 * would read as a workspace that exists.
 *
 * Everything here is a decision over values, so the rule is asserted without a renderer.
 * @module
 */

/** One session's binding, as the host reports it. */
export interface PanelRow {
  readonly sessionId?: unknown
  readonly id?: unknown
  readonly host?: unknown
  readonly root?: unknown
}

/** The section the panel draws for a bound session. */
export interface PanelSection {
  readonly id: 'remote-workspace'
  /** Sorts after the built-in Environment rows, which the panel always shows first. */
  readonly order: 60
  readonly label: string
  readonly rows: readonly { readonly title: string; readonly detail: string }[]
}

/** The label this package draws when the caller has no dictionary to hand. */
export const DEFAULT_LABEL = 'Remote workspace'

function nonEmpty(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.trim() !== ''
}

/**
 * The section for one session, or null when the session is local or its binding is unreadable.
 * @param sessionId - the session the panel was opened for.
 * @param rows - the client's binding table, never a process-global route.
 * @param label - the section title in the page language; a blank one falls back to English.
 * @returns the section, or null: null means 'the built-in panel is untouched'.
 */
export function sectionOf(sessionId: unknown, rows: unknown, label?: unknown): PanelSection | null {
  if (!nonEmpty(sessionId)) return null
  if (!Array.isArray(rows)) return null
  for (const candidate of rows as readonly PanelRow[]) {
    if (candidate == null || candidate.sessionId !== sessionId) continue
    if (!nonEmpty(candidate.host) || !nonEmpty(candidate.root)) return null
    const title = label === undefined ? DEFAULT_LABEL : nonEmpty(label) ? label : DEFAULT_LABEL
    return { id: 'remote-workspace', order: 60, label: title, rows: [{ title: candidate.root, detail: candidate.host }] }
  }
  return null
}
/** One entry the section lists: a name the host gave, and what it is. */
export interface PanelEntry {
  readonly name: string
  readonly kind: 'directory' | 'file' | 'link'
}

/** How many entries one section lists, so a huge directory cannot flood the panel. */
export const ENTRY_CAP = 200

function nameOf(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const name = raw.trim()
  if (name === '' || name === '.' || name === '..') return null
  // A host that hands back a path (or a separator inside a name) is not naming one entry.
  if (/[\u0000-\u001f/\\]/.test(name)) return null
  return name
}

function kindOf(raw: { isDir?: unknown; isSymlink?: unknown }): PanelEntry['kind'] {
  if (raw.isSymlink === true) return 'link'
  return raw.isDir === true ? 'directory' : 'file'
}

/**
 * The entries one `browse` answer lists, or null when it listed none.
 *
 * Null is "the section shows no rows and its own sentence", never an empty list that
 * would read as an empty directory. Directories sort first, then names case-insensitively,
 * so the panel's order does not depend on the host's.
 * @param value - the bridge's answer, either the envelope or its `value`.
 * @param cap - the most rows to list; defaults to {@link ENTRY_CAP}.
 * @returns the entries, or null when the answer was a refusal or garbage.
 */
export function entriesOf(value: unknown, cap: number = ENTRY_CAP): readonly PanelEntry[] | null {
  if (value === null || typeof value !== 'object') return null
  const answer = value as { ok?: unknown; entries?: unknown }
  if (answer.ok === false) return null
  const listed = answer.entries
  if (!Array.isArray(listed)) return null
  const limit = Number.isFinite(cap) && cap > 0 ? Math.floor(cap) : ENTRY_CAP
  const rows: PanelEntry[] = []
  for (const raw of listed) {
    if (raw === null || typeof raw !== 'object') continue
    const name = nameOf((raw as { name?: unknown }).name)
    if (name === null) continue
    rows.push({ name, kind: kindOf(raw as { isDir?: unknown; isSymlink?: unknown }) })
  }
  rows.sort((a, b) => {
    if (a.kind === b.kind) return a.name.localeCompare(b.name)
    return a.kind === 'directory' ? -1 : b.kind === 'directory' ? 1 : 0
  })
  return rows.slice(0, limit)
}

/**
 * The rows the section draws for a listing: the name, and what it is.
 * @param entries - what {@link entriesOf} kept.
 * @returns one row per entry; an absent list is no rows at all.
 */
export function entryRowsOf(entries: readonly PanelEntry[] | null): readonly { readonly title: string; readonly detail: string }[] {
  if (entries === null || !Array.isArray(entries)) return []
  return entries.map((entry) => ({ title: entry.name, detail: entry.kind }))
}
