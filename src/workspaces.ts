/*
 * workspaces.ts — create / remove / list, the three verbs behind the panel.
 *
 * The order is the contract (plan task_23/24):
 *
 *   1. Validate the host and the root before anything is written. A relative root
 *      or an empty host is an answer, not a partial workspace.
 *   2. Same host+root is the same workspace: create is idempotent, so a double click
 *      cannot mint two ids or two placeholders.
 *   3. Placeholder first, registry second, binding last. If the registry refuses, the
 *      placeholder is removed again, so a failed create leaves no trace.
 *   4. `remove` deletes only what this plugin owns: the binding and the placeholder
 *      directory. Remote files were never local, so no adapter is called.
 */
import { randomUUID } from 'node:crypto'
import { BindingStore, placeholderOf, sameRoot, type Binding } from './bindings.ts'
import { foldPath } from './path-policy.ts'
import { buildMarker, readMarker, removePlaceholder, writePlaceholder, type PlaceholderMarker } from './placeholder.ts'

export type WorkspaceErrorCode =
  | 'workspace/invalid'
  | 'workspace/host'
  | 'workspace/root'
  | 'workspace/registry'
  | 'workspace/placeholder'
  | 'workspace/bindings'

/** A failure that carries its code, so the route can answer instead of throwing. */
export class WorkspaceError extends Error {
  readonly code: WorkspaceErrorCode
  constructor(code: WorkspaceErrorCode, message: string, options?: { cause?: unknown }) {
    super(message)
    this.name = 'WorkspaceError'
    this.code = code
    if (options?.cause !== undefined) (this as { cause?: unknown }).cause = options.cause
  }
}

/** The one registry method this module calls; a host without it still lists workspaces. */
export interface WorkspaceRegistryLike {
  readonly create?: (path: string, title?: string) => unknown
}

export interface WorkspacesOptions {
  readonly dshHome: string
  readonly store?: BindingStore
  readonly registry?: WorkspaceRegistryLike | null
  /** Injected for tests; defaults to `randomUUID`. */
  readonly mintId?: () => string
}

export interface CreateInput {
  readonly host: string
  readonly root: string
  readonly title?: string
}

/**
 * The display title a workspace gets when the caller named none: the last path
 * segment of the REMOTE root (`/data/proj` -> `proj`), which is what the user sees
 * in the sidebar. Never the basename of the local placeholder: that segment is
 * always `root`, so every titleless workspace showed up as "root".
 */
export function defaultTitleOf(root: string): string {
  const trimmed = root.replace(/[\\/]+$/, '')
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return trimmed.slice(cut + 1).trim()
}

export interface CreateOutcome {
  readonly binding: Binding
  /** false when host+root already existed: the second click created nothing. */
  readonly created: boolean
  /** what happened at the registry step; `missing` is a host without one. */
  readonly registry: 'created' | 'missing'
}

export interface RemoveOutcome {
  readonly id: string
  /** false for an unknown id: removal is idempotent, not an error. */
  readonly removed: boolean
  readonly placeholderRemoved: boolean
}

const CONTROL = /[\u0000-\u001f\u007f]/

function text(value: unknown, code: WorkspaceErrorCode, what: string): string {
  if (typeof value !== 'string') throw new WorkspaceError(code, what + ' must be a string')
  return value
}

/** A host is a name from the host list: non-empty, no control characters, no spaces. */
export function normalizeHost(raw: unknown): string {
  const host = text(raw, 'workspace/host', 'host').trim()
  if (host === '') throw new WorkspaceError('workspace/host', 'a workspace needs a host')
  if (CONTROL.test(host)) throw new WorkspaceError('workspace/host', 'a host may not carry control characters')
  return host
}

/** A root is an absolute remote path, folded: `/data/proj/` is `/data/proj`. */
export function normalizeRootPath(raw: unknown): string {
  const root = text(raw, 'workspace/root', 'root')
  const verdict = foldPath(root)
  if (!verdict.ok) throw new WorkspaceError('workspace/root', 'root ' + JSON.stringify(root) + ' is not usable: ' + String(verdict.message))
  return verdict.path
}

/** The service the host half exposes as `remoteWorkspace`. */
export class Workspaces {
  readonly dshHome: string
  readonly store: BindingStore
  private readonly registry: WorkspaceRegistryLike | null
  private readonly mintId: () => string
  private queue: Promise<unknown> = Promise.resolve()

  constructor(options: WorkspacesOptions) {
    if (typeof options?.dshHome !== 'string' || options.dshHome.trim() === '') {
      throw new TypeError('Workspaces needs a dshHome')
    }
    this.dshHome = options.dshHome
    this.store = options.store ?? new BindingStore({ dshHome: options.dshHome })
    this.registry = options.registry ?? null
    this.mintId = options.mintId ?? (() => 'ws-' + randomUUID())
  }

  async listBindings(): Promise<Binding[]> {
    return this.store.list()
  }

  /** One binding by id; a session id is resolved to its workspace id before this. */
  async bindingOf(id: unknown): Promise<Binding | null> {
    const key = text(id, 'workspace/invalid', 'id')
    return this.store.bindingOf(key)
  }

  /** The placeholder marker, for diagnostics; null when the directory is gone. */
  async markerOf(id: unknown): Promise<PlaceholderMarker | null> {
    const key = text(id, 'workspace/invalid', 'id')
    return readMarker(placeholderOf(this.dshHome, key))
  }

  /**
   * Create (or find) one workspace. Idempotent on host+root, and serialised so two
   * concurrent clicks cannot both pass the lookup and mint two ids.
   */
  async create(input: CreateInput): Promise<CreateOutcome> {
    const host = normalizeHost(input?.host)
    const root = normalizeRootPath(input?.root)
    const asked = typeof input?.title === 'string' ? input.title.trim() : ''
    const title = asked === '' ? defaultTitleOf(root) : asked
    return this.serialized(() => this.createLocked(host, root, title))
  }

  private async createLocked(host: string, root: string, title: string): Promise<CreateOutcome> {
    const existing = (await this.store.list()).find((b) => b.host === host && sameRoot(b.root, root))
    if (existing) return { binding: existing, created: false, registry: 'missing' }
    const id = this.mintId()
    const placeholderRoot = placeholderOf(this.dshHome, id)
    try {
      await writePlaceholder(placeholderRoot, buildMarker({ id, host, root }))
    } catch (error) {
      throw new WorkspaceError('workspace/placeholder', 'cannot create the placeholder: ' + (error as Error).message, { cause: error })
    }
    const registry = await this.mountInRegistry(id, placeholderRoot, title)
    let binding: Binding
    try {
      binding =
        (await this.store.list()).find((b) => b.id === id) ??
        (await this.store.upsert({ id, host, root, title: title === '' ? undefined : title }))
    } catch (error) {
      // Roll back the placeholder: a binding that never landed must not leave a directory.
      await removePlaceholder(this.dshHome, id).catch(() => undefined)
      throw new WorkspaceError('workspace/bindings', 'cannot record the workspace: ' + (error as Error).message, { cause: error })
    }
    return { binding, created: true, registry }
  }

  /** Call the registry once; a refusal tears the placeholder down again. */
  private async mountInRegistry(id: string, root: string, title: string): Promise<'created' | 'missing'> {
    const create = this.registry?.create
    if (typeof create !== 'function') return 'missing'
    try {
      // The Host declares `create(path: string, title?: string)`; an options bag draws
      // 'The "path" argument must be of type string' from its realpathNormalize call.
      await create.call(this.registry, root, title === '' ? undefined : title)
      return 'created'
    } catch (error) {
      await removePlaceholder(this.dshHome, id).catch(() => undefined)
      throw new WorkspaceError('workspace/registry', 'the workspace registry refused: ' + (error as Error).message, { cause: error })
    }
  }

  /** Remove the binding and the placeholder. An unknown id is a no-op, not an error. */
  async remove(id: unknown): Promise<RemoveOutcome> {
    const key = text(id, 'workspace/invalid', 'id')
    return this.serialized(async () => {
      const removed = await this.store.remove(key)
      const placeholderRemoved = await removePlaceholder(this.dshHome, key)
      return { id: key, removed, placeholderRemoved }
    })
  }

  private serialized<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task)
    this.queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }
}

export function createWorkspaces(options: WorkspacesOptions): Workspaces {
  return new Workspaces(options)
}
