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