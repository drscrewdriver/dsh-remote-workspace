/**
 * changes-model.ts -- the read-only "Changes" view a bound session's panel can show.
 *
 * The Host answers a git read with a value, and the page must never trust a field it
 * did not check: a row that cannot name a path, or a status pair that is not one, is
 * dropped instead of drawn. Nothing here writes to git, and a diff that the Host cut
 * short says so -- a silently shortened diff would read as a smaller change.
 * @module
 */

/** One changed path as the panel shows it. */
export interface ChangeRow {
  readonly state: string
  readonly path: string
  /** Where a rename or copy came from. */
  readonly original?: string
}

/** What the Changes view carries: the branch facts plus the rows. */
export interface ChangesView {
  readonly branch: string
  readonly ahead: number
  readonly behind: number
  readonly rows: readonly ChangeRow[]
  /** The Host cut the list short at its own ceiling. */
  readonly truncated: boolean
}

/** How many rows the panel draws, so a huge worktree cannot flood it. */
export const ROW_CAP = 200

function countOf(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 0
}

/**
 * Narrow one git-status answer into a view the panel can draw.
 * @param value - what the bridge returned.
 * @returns the view, or null when the answer is not a successful status read.
 */
export function changesOf(value: unknown): ChangesView | null {
  if (value === null || typeof value !== 'object') return null
  const view = value as { ok?: unknown; entries?: unknown; branch?: unknown; ahead?: unknown; behind?: unknown; truncated?: unknown }
  if (view.ok !== true || !Array.isArray(view.entries)) return null
  const rows: ChangeRow[] = []
  for (const raw of view.entries) {
    if (rows.length >= ROW_CAP) break
    if (raw === null || typeof raw !== 'object') continue
    const entry = raw as { status?: unknown; path?: unknown; original?: unknown }
    if (typeof entry.status !== 'string' || entry.status.length < 1 || entry.status.length > 2) continue
    if (typeof entry.path !== 'string' || entry.path.trim() === '') continue
    rows.push({
      state: entry.status,
      path: entry.path,
      ...(typeof entry.original === 'string' && entry.original !== '' ? { original: entry.original } : {}),
    })
  }
  const truncated = view.truncated === true || rows.length < view.entries.length
  return {
    branch: typeof view.branch === 'string' ? view.branch : '',
    ahead: countOf(view.ahead),
    behind: countOf(view.behind),
    rows,
    truncated,
  }
}

/**
 * Narrow one git-diff answer; a refusal is null, and the Host's own truncation survives.
 * @param value - what the bridge returned.
 * @returns the text and whether it was cut, or null.
 */
export function diffOf(value: unknown): { readonly text: string; readonly truncated: boolean } | null {
  if (value === null || typeof value !== 'object') return null
  const view = value as { ok?: unknown; text?: unknown; truncated?: unknown }
  if (view.ok !== true || typeof view.text !== 'string') return null
  return { text: view.text, truncated: view.truncated === true }
}
