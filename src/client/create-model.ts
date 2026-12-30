/**
 * client/create-model.ts -- the commit that creates a workspace, as values.
 *
 * The page's last step hands a host and a root to the Host, which validates the path,
 * lays down a placeholder and registers a workspace. That hand-off is the only write the
 * page ever makes, so it carries four rules worth naming:
 *
 *   1. A double click sends one create. `begin` refuses while a create is in flight, and
 *      the refusal is a value (null), not a thrown error -- a button that fires twice only
 *      calls the Host once.
 *   2. One create at a time. A second pair is refused while the first is still out; two
 *      simultaneous creates would race the same bindings document.
 *   3. A failure keeps the pair. `host`/`root` survive the failure, so a retry needs no
 *      re-picking, and there is no cooldown: the next `begin` is allowed immediately.
 *   4. One workspace per host+root, for the life of the page. A pair that already
 *      succeeded is refused, so the same directory cannot be registered twice; the key is
 *      the normalized root, which is why `C:/data/proj` and `c:\DATA\proj` are one pair.
 */
import { normalizeRemotePath } from './dir-model.ts'

/**
 * The local path the owner's directory flow adopts after a create: the placeholder
 * this Host registered as a Workspace. The remote root is never that path — on a
 * Windows Host a POSIX root such as `/data/proj` is not fully qualified, and the
 * owner's `workspace.create({ path })` would refuse it (`workspace/invalid-path`).
 * @param raw - the Host's create reply.
 * @returns the placeholder path, or null when the reply carries none.
 */
export function placeholderPathOf(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null) return null
  const placeholder = (raw as { placeholder?: unknown }).placeholder
  return typeof placeholder === 'string' && placeholder.length > 0 ? placeholder : null
}

/** What the last create attempt is doing. `idle` renders no commit status at all. */
export type CommitPhase = 'idle' | 'sending' | 'failed' | 'created'

/** The commit state: the pair being created, and one message when it failed. */
export interface CommitView {
  readonly phase: CommitPhase
  /** The host of the attempt; the empty string while idle. */
  readonly host: string
  /** The normalized root of the attempt; the empty string while idle. */
  readonly root: string
  /** Why the attempt failed; null unless `phase: 'failed'`. */
  readonly message: string | null
  /** The workspace id the Host returned; null unless `phase: 'created'`. */
  readonly id: string | null
}

/** Nothing attempted yet. */
export const COMMIT_IDLE: CommitView = { phase: 'idle', host: '', root: '', message: null, id: null }

/** A create that `begin` allowed: the per-attempt token and the state to show. */
export interface CommitStart {
  readonly key: string
  readonly view: CommitView
}

/** What the Host answered. `id` is only read when `ok`. */
export interface CommitResult {
  readonly ok: boolean
  readonly id?: string
  readonly message?: string
}

/** The state after a reply, whether it applied, and whether to refresh the list. */
export interface CommitSettlement {
  readonly view: CommitView
  /** False for a reply that arrived after its attempt stopped being the one in flight. */
  readonly applied: boolean
  /** True only on a success: the workspace list the owner renders is now stale. */
  readonly refresh: boolean
}

/**
 * The key a host+root pair is deduplicated by, or null when it cannot name a workspace.
 * The host must be non-empty; the root must be an absolute remote path (a relative one is
 * refused rather than resolved against the Host's cwd); Windows drive and UNC roots fold
 * case and separator, because there is one directory behind those spellings.
 * @param host - host handle from the offered list.
 * @param root - the directory the operator picked.
 * @returns the key, or null.
 */
export function workspaceKey(host: string, root: string): string | null {
  const id = typeof host === 'string' ? host.trim() : ''
  if (id.length === 0) return null
  const path = normalizeRemotePath(root)
  if (path === null || path === '/') return null
  return id + '|' + foldRoot(path)
}

/**
 * Windows spells one root many ways; POSIX does not. Lower-case only a drive or UNC root,
 * so `/srv/Proj` and `/srv/proj` stay two different directories.
 * @param path - a normalized absolute remote path.
 * @returns the comparison form.
 */
function foldRoot(path: string): string {
  return /^[A-Za-z]:$|^[A-Za-z]:\//.test(path) || path.startsWith('//') ? path.toLowerCase() : path
}

/**
 * The commit ledger for one page. Held in a ref by the component: it outlives renders,
 * and it is the only place that knows which pair is already a workspace.
 */
export class WorkspaceCommits {
  private state: CommitView = COMMIT_IDLE
  private inFlight: string | null = null
  private attempts = 0
  private pair: string | null = null
  private readonly created = new Set<string>()

  /** What to render now. */
  view(): CommitView { return this.state }

  /**
   * Ask to create `host` + `root`. Refused (null) for an empty pair, a pair already being
   * created, a pair that already exists, or any second pair while one is out.
   * @param host - host handle.
   * @param root - picked directory.
   * @returns the key and state to render, or null.
   */
  begin(host: string, root: string): CommitStart | null {
    const key = workspaceKey(host, root)
    if (key === null) return null
    if (this.inFlight !== null) return null
    if (this.created.has(key)) return null
    const path = normalizeRemotePath(root)
    const token = key + '#' + String(++this.attempts)
    this.inFlight = token
    this.pair = key
    this.state = { phase: 'sending', host: host.trim(), root: path ?? root, message: null, id: null }
    return { key: token, view: this.state }
  }

  /**
   * Record the reply to `key`. A reply for a key that is no longer in flight is ignored
   * (`applied: false`), which is what keeps a late failure from painting over a retry.
   * @param key - the key `begin` returned.
   * @param result - the Host's answer.
   * @returns the new state, whether it applied, and whether the list needs a refresh.
   */
  settle(key: string, result: CommitResult): CommitSettlement {
    if (this.inFlight !== key) return { view: this.state, applied: false, refresh: false }
    this.inFlight = null
    const { host, root } = this.state
    if (result.ok) {
      if (this.pair !== null) this.created.add(this.pair)
      this.state = { phase: 'created', host, root, message: null, id: typeof result.id === 'string' && result.id.length > 0 ? result.id : null }
      return { view: this.state, applied: true, refresh: true }
    }
    const message = typeof result.message === 'string' && result.message.length > 0 ? result.message : 'create failed'
    this.state = { phase: 'failed', host, root, message, id: null }
    return { view: this.state, applied: true, refresh: false }
  }

  /**
   * Forget the attempt in flight (the page is closing). The created set survives: a page
   * reopened on the same directory must still refuse to register it twice.
   */
  reset(): void {
    this.inFlight = null
    this.state = COMMIT_IDLE
  }
}
