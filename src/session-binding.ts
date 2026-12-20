/**
 * session-binding.ts -- which binding a session's working directory belongs to.
 *
 * Phase 4: a session runs remotely only when its cwd sits UNDER a binding's placeholder.
 * Four rules keep the answer honest:
 *
 *   1. Containment is by path COMPONENT, never by string prefix. `/x/root` does not
 *      own `/x/root2`; a sibling directory is another workspace or none at all.
 *   2. Both sides are folded the same way (separators, trailing slashes, and case on
 *      Windows), so a mixed-separator cwd still finds its binding.
 *   3. The realpath hook runs ONCE per question and only on the cwd: the binding side
 *      is a value written when the workspace was created, not a live filesystem read.
 *   4. A cwd with no binding is PASS-THROUGH -- it runs locally. Deciding to bind is
 *      a separate, explicit answer (`decideBind`), so a same-selection session is a
 *      skip rather than a re-select and a missed binding can never bind by accident.
 */

/** The fields a binding index needs; a full `Binding` satisfies this structurally. */
export interface SessionBindingTarget {
  readonly id: string
  readonly host: string
  readonly placeholder: string
  /** The remote directory the workspace opens at; `select` forwards it as the cwd. */
  readonly root?: string
}

export interface SessionBindingOptions {
  /** Resolve symlinks/junctions for the cwd once per question. Absent: compare as written. */
  readonly realpath?: (path: string) => string
  /** Fold case like Windows. Defaults to the running platform. */
  readonly win32?: boolean
}

export interface SessionBindingIndex {
  readonly size: number
  /** The workspace ids this snapshot knows; a selection outside it names a removed host. */
  workspaceIds(): readonly string[]
  /** The binding whose placeholder contains `cwd`, or null when it runs locally. */
  match(cwd: unknown, options?: SessionBindingOptions): SessionBindingTarget | null
}

export type BindAction = 'bind' | 'skip' | 'none' | 'reject'

/** `workspace-gone` is the one rejection the decision itself can name. */
export type BindRejectCode = 'workspace-gone'

export interface BindDecision {
  readonly action: BindAction
  readonly bindingId: string | null
  readonly reason: string
  /** Set only when the action is `reject`. */
  readonly code?: BindRejectCode
}

/**
 * Fold one path for comparison: back slashes to forward, separator runs to one, no
 * trailing separator, and (on Windows) lower case. Absolute and UNC paths survive.
 * @param raw - a path from the Host or from a binding document.
 * @param win32 - fold case, for both sides of a comparison.
 * @returns the folded path, or null when the value cannot name a directory.
 */
function foldShape(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  let text = raw.trim()
  if (text === '' || text.includes(String.fromCharCode(0))) return null
  text = text.replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  if (text.length > 1) text = text.replace(/\/+$/, '')
  return text
}

/**
 * Fold one path for comparison: shape first, then case when the Host folds it.
 * @param raw - a path from the Host or from a binding document.
 * @param win32 - compare case-insensitively.
 * @returns the comparison key, or null when the value cannot name a directory.
 */
function compareKey(raw: unknown, win32: boolean): string | null {
  const shape = foldShape(raw)
  if (shape === null) return null
  return win32 ? shape.toLowerCase() : shape
}

/**
 * Normalize a cwd for display or hashing: folded separators, no trailing slash.
 * @param raw - the session's working directory.
 * @param options - realpath hook and platform case folding.
 * @returns the folded path, or null when it is not a path.
 */
export function normalizeRemoteCwd(raw: unknown, options: SessionBindingOptions = {}): string | null {
  let text = typeof raw === 'string' ? raw : null
  if (text === null) return null
  if (options.realpath !== undefined) {
    try {
      text = options.realpath(text)
    } catch {
      // A cwd that cannot be resolved matches nothing: the session stays local.
      return null
    }
  }
  return foldShape(text)
}

/** True when `cwd` is `candidate` itself or a descendant of it, by component. */
function underPath(cwd: string, candidate: string): boolean {
  if (cwd === candidate) return true
  const base = candidate.endsWith('/') ? candidate : `${candidate}/`
  return cwd.startsWith(base)
}

/**
 * Build a lookup over the current bindings. The snapshot is immutable: adding a
 * workspace later must rebuild the index rather than mutate a live one.
 * @param bindings - the binding rows, in any order.
 * @param options - platform folding applied to the binding side as well.
 * @returns the index.
 */
export function createSessionBindingIndex(
  bindings: readonly SessionBindingTarget[],
  options: SessionBindingOptions = {},
): SessionBindingIndex {
  const win32 = options.win32 ?? process.platform === 'win32'
  const rows: { id: string; host: string; placeholder: string; root?: string; key: string }[] = []
  for (const row of bindings) {
    const key = compareKey(row.placeholder, win32)
    if (key === null) continue
    rows.push({ id: row.id, host: row.host, placeholder: row.placeholder, root: row.root, key })
  }
  return {
    size: rows.length,
    workspaceIds(): readonly string[] {
      return rows.map((row) => row.id)
    },
    match(cwd: unknown, perQuestion: SessionBindingOptions = {}): SessionBindingTarget | null {
      const folded = normalizeRemoteCwd(cwd, {
        realpath: perQuestion.realpath ?? options.realpath,
        win32: perQuestion.win32 ?? win32,
      })
      if (folded === null) return null
      const foldedKey = win32 ? folded.toLowerCase() : folded
      let best: (typeof rows)[number] | undefined
      for (const row of rows) {
        if (!underPath(foldedKey, row.key)) continue
        // The deepest placeholder wins when two bindings nest.
        if (best === undefined || row.key.length > best.key.length) best = row
      }
      if (best === undefined) return null
      return { id: best.id, host: best.host, placeholder: best.placeholder, root: best.root }
    },
  }
}

/**
 * Read the workspace id a session selection carries.
 * @param selection - a string id, or an object naming `workspaceId` / `id`.
 * @returns the trimmed id, or null.
 */
export function selectionWorkspaceId(selection: unknown): string | null {
  if (typeof selection === 'string') {
    const id = selection.trim()
    return id === '' ? null : id
  }
  if (typeof selection !== 'object' || selection === null) return null
  const record = selection as { readonly workspaceId?: unknown; readonly id?: unknown }
  for (const candidate of [record.workspaceId, record.id]) {
    if (typeof candidate !== 'string') continue
    const id = candidate.trim()
    if (id !== '') return id
  }
  return null
}

/**
 * Decide what a session's pre-step should do about its cwd.
 * @param input - the matched binding (or null) and the session's current selection.
 * @returns the action, the binding it concerns, and a sentence for the receipt.
 */
export function decideBind(input: {
  readonly binding?: SessionBindingTarget | null
  readonly selection?: unknown
  /** The workspace ids that still exist. Absent: the older, narrower answer (rebind). */
  readonly knownIds?: readonly string[] | ReadonlySet<string>
}): BindDecision {
  const binding = input.binding ?? null
  if (binding === null) {
    return { action: 'none', bindingId: null, reason: 'the cwd is outside every binding: the session runs locally' }
  }
  const held = selectionWorkspaceId(input.selection)
  if (held === binding.id) {
    return { action: 'skip', bindingId: binding.id, reason: 'the session already holds this workspace' }
  }
  if (held !== null && holdsKnown(input.knownIds, held) === false) {
    // The session points at a workspace whose host is gone. Rebinding it to the cwd's
    // workspace would move a resumed session onto another host: refuse instead.
    return {
      action: 'reject',
      bindingId: held,
      code: 'workspace-gone',
      reason:
        `the session holds workspace \`${held}\`, which no longer exists (its host was removed)`
        + ' -- re-add that host, or start a new session in the workspace you want; no rebind is attempted',
    }
  }
  const why = held === null ? 'the session holds no workspace' : `the session holds \`${held}\``
  return { action: 'bind', bindingId: binding.id, reason: `the cwd is under this workspace and ${why}` }
}

/**
 * Whether the id set still carries a workspace id.
 * @param known - the live ids, or undefined when the caller does not have them.
 * @param id - the id the session's selection names.
 * @returns true / false, or null when there is no set to consult (counts as unknown).
 */
function holdsKnown(known: readonly string[] | ReadonlySet<string> | undefined, id: string): boolean | null {
  if (known === undefined) return null
  if (Array.isArray(known)) return known.includes(id)
  return (known as ReadonlySet<string>).has(id)
}
