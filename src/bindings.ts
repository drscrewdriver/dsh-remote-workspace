/*
 * bindings.ts — the one document that says which remote workspaces exist.
 *
 * `$DSH_HOME/state/remote-workspaces/bindings.json` is the only source of truth
 * (spec §数据模型). This module owns it so the rest of the plugin never touches the
 * file:
 *
 *   1. A binding is six fields, exactly. Anything else -- a password, a token, an
 *      `active` marker -- is a schema error instead of a field that quietly travels
 *      into the next version.
 *   2. A missing file is the first run. A file that does not parse, does not
 *      validate, or was truncated is an error naming the path: a damaged store must
 *      never look like "no workspaces", because silently empty is how bindings are
 *      lost.
 *   3. Writes are `tmp` + `rename` with 0600/0700, so a reader sees the old document
 *      or the new one and never half of either.
 *   4. Every mutation runs through one queue per store, so two concurrent upserts
 *      cannot both mint an id for the same host+root.
 */
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** The six fields a binding carries. The list is the schema, and the assertion. */
export const BINDING_FIELDS = ['id', 'host', 'root', 'title', 'placeholder', 'createdAt'] as const
export type BindingField = (typeof BINDING_FIELDS)[number]

export interface Binding {
  readonly id: string
  readonly host: string
  readonly root: string
  readonly title: string
  readonly placeholder: string
  readonly createdAt: string
}

export interface BindingDocument {
  readonly version: 1
  readonly workspaces: Readonly<Record<string, Binding>>
}

export type BindingsErrorCode = 'bindings/schema' | 'bindings/corrupt' | 'bindings/io'

/** A failure that carries its code and the path it was about (never a bare throw). */
export class BindingsError extends Error {
  readonly code: BindingsErrorCode
  readonly path: string | undefined
  /** Where a damaged document was moved; absent when nothing was moved. */
  readonly quarantined: string | undefined
  constructor(code: BindingsErrorCode, message: string, path?: string, quarantined?: string) {
    super(message)
    this.name = 'BindingsError'
    this.code = code
    this.path = path
    this.quarantined = quarantined
  }
}

export interface UpsertInput {
  readonly id?: string
  readonly host: string
  readonly root: string
  readonly title?: string
}

const DOCUMENT_FIELDS = ['version', 'workspaces'] as const
const EMPTY: BindingDocument = { version: 1, workspaces: {} }
let tmpCounter = 0

/** `$DSH_HOME/state/remote-workspaces/bindings.json`, the store's only file. */
export function bindingsPath(dshHome: string): string {
  return join(dshHome, 'state', 'remote-workspaces', 'bindings.json')
}

/** The placeholder directory a workspace id owns: `$DSH_HOME/remote-workspaces/<id>/root`. */
export function placeholderOf(dshHome: string, id: string): string {
  return join(dshHome, 'remote-workspaces', id, 'root')
}

/** Add the token task_19 asks for to the last path segment, never to a directory. */
function stampSuffix(attempt: number): string {
  const iso = new Date().toISOString().replace(/[:.]/g, '-')
  return `corrupt-${iso}` + (attempt === 0 ? '' : `-${attempt}`)
}

/** `<file>.corrupt-<ts>`, the path a damaged document is moved to. */
export function corruptPath(file: string, attempt = 0): string {
  return `${file}.${stampSuffix(attempt)}`
}

/** What a startup rebuild found: the bindings, what is missing on disk, what was damaged. */
export interface BindingIndex {
  readonly bindings: readonly Binding[]
  readonly missingPlaceholders: readonly string[]
  /** The quarantine path when the document was damaged; `null` when it was read. */
  readonly corrupt: string | null
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function schemaError(message: string, path?: string): BindingsError {
  return new BindingsError('bindings/schema', message, path)
}

function nonEmpty(value: unknown, what: string, path?: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw schemaError(`${what} must be a non-empty string`, path)
  return value
}

function knownFields(value: Record<string, unknown>, allowed: readonly string[], what: string, path?: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw schemaError(`${what} has unknown field "${key}"`, path)
  }
}

function readBinding(id: string, raw: unknown, path?: string): Binding {
  if (!isRecord(raw)) throw schemaError(`workspace "${id}" is not an object`, path)
  knownFields(raw, BINDING_FIELDS, `workspace "${id}"`, path)
  const binding: Binding = {
    id: nonEmpty(raw.id, `workspace "${id}" field "id"`, path),
    host: nonEmpty(raw.host, `workspace "${id}" field "host"`, path),
    root: nonEmpty(raw.root, `workspace "${id}" field "root"`, path),
    title: typeof raw.title === 'string' ? raw.title : '',
    placeholder: nonEmpty(raw.placeholder, `workspace "${id}" field "placeholder"`, path),
    createdAt: nonEmpty(raw.createdAt, `workspace "${id}" field "createdAt"`, path),
  }
  if (binding.id !== id) throw schemaError(`workspace "${id}" carries id "${binding.id}"`, path)
  return binding
}

/** Validate a parsed document. Throws `bindings/schema` naming the offending key. */
export function validateDocument(raw: unknown, path?: string): BindingDocument {
  if (!isRecord(raw)) throw schemaError('the bindings document is not an object', path)
  knownFields(raw, DOCUMENT_FIELDS, 'the bindings document', path)
  if (raw.version !== 1) throw schemaError(`version must be 1, got ${String(raw.version)}`, path)
  if (!isRecord(raw.workspaces)) throw schemaError('workspaces must be an object', path)
  const workspaces: Record<string, Binding> = {}
  for (const [id, entry] of Object.entries(raw.workspaces)) {
    if (id.trim() === '') throw schemaError('a workspace id must be non-empty', path)
    workspaces[id] = readBinding(id, entry, path)
  }
  return { version: 1, workspaces }
}

/** One binding per id, with `/`-folded roots so `/data/proj` and `/data/proj/` agree. */
export function sameRoot(a: string, b: string): boolean {
  return normalizeRoot(a) === normalizeRoot(b)
}

export function normalizeRoot(root: string): string {
  let folded = root.replace(/\\/g, '/')
  while (folded.length > 1 && folded.endsWith('/')) folded = folded.slice(0, -1)
  return folded
}

function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/** The store: reads validate, writes serialise, and the file is the only state. */
export class BindingStore {
  readonly dshHome: string
  private queue: Promise<unknown> = Promise.resolve()

  constructor(options: { dshHome: string }) {
    const home = options?.dshHome
    if (typeof home !== 'string' || home.trim() === '') throw new TypeError('BindingStore needs a dshHome')
    this.dshHome = home
  }

  get path(): string {
    return bindingsPath(this.dshHome)
  }

  async read(): Promise<BindingDocument> {
    const path = this.path
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return copy(EMPTY)
      throw new BindingsError('bindings/io', `cannot read ${path}: ${(error as Error).message}`, path)
    }
    if (text.trim() === '') {
      throw await this.damaged(path, 'the bindings file is empty, which only a truncated write leaves')
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      throw await this.damaged(path, `the bindings file is not valid JSON (${(error as Error).message})`)
    }
    try {
      return validateDocument(parsed, path)
    } catch (error) {
      // A document on disk that fails the schema is damage, not a caller's mistake:
      // the write path validates before it persists, so nothing valid was ever here.
      if (error instanceof BindingsError && error.code === 'bindings/schema') {
        throw await this.damaged(path, error.message)
      }
      throw error
    }
  }

  async list(): Promise<Binding[]> {
    return Object.values((await this.read()).workspaces)
  }

  async bindingOf(id: string): Promise<Binding | null> {
    return (await this.read()).workspaces[id] ?? null
  }

  async write(document: BindingDocument): Promise<void> {
    const clean = validateDocument(document, this.path)
    await this.serialized(() => this.persist(clean))
  }

  /** Idempotent on host+root: the same pair is the same workspace, minted once. */
  async upsert(input: UpsertInput): Promise<Binding> {
    const host = nonEmpty(input?.host, 'host')
    const root = nonEmpty(input?.root, 'root')
    return this.serialized(async () => {
      const document = await this.read()
      const existing = Object.values(document.workspaces).find((b) => b.host === host && sameRoot(b.root, root))
      if (existing) {
        const title = typeof input.title === 'string' ? input.title : existing.title
        if (title === existing.title) return existing
        const renamed: Binding = { ...existing, title }
        await this.persist({ version: 1, workspaces: { ...document.workspaces, [existing.id]: renamed } })
        return renamed
      }
      const id = typeof input.id === 'string' && input.id.trim() !== '' ? input.id : `ws-${randomUUID()}`
      if (document.workspaces[id] !== undefined) {
        throw schemaError(`workspace id "${id}" already belongs to another root`)
      }
      const created: Binding = {
        id,
        host,
        root,
        title: typeof input.title === 'string' ? input.title : '',
        placeholder: placeholderOf(this.dshHome, id),
        createdAt: new Date().toISOString(),
      }
      await this.persist({ version: 1, workspaces: { ...document.workspaces, [id]: created } })
      return created
    })
  }

  /** Drop one binding. Returns false when it was not there (not an error). */
  async remove(id: string): Promise<boolean> {
    return this.serialized(async () => {
      const document = await this.read()
      if (document.workspaces[id] === undefined) return false
      const next: Record<string, Binding> = { ...document.workspaces }
      delete next[id]
      await this.persist({ version: 1, workspaces: next })
      return true
    })
  }

  /**
   * Move a damaged document aside, then report it. Nothing is cleared in place,
   * and an existing quarantine is never overwritten by a second one.
   */
  private async damaged(file: string, message: string): Promise<BindingsError> {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const candidate = corruptPath(file, attempt)
      try {
        await stat(candidate)
        continue
      } catch {
        try {
          await rename(file, candidate)
          return new BindingsError('bindings/corrupt', `${message} (moved aside to ${candidate})`, file, candidate)
        } catch (error) {
          return new BindingsError('bindings/corrupt', `${message} (could not move it aside: ${(error as Error).message})`, file)
        }
      }
    }
    return new BindingsError('bindings/corrupt', message, file)
  }

  /**
   * Read the document for startup: what exists, what is missing, what was damaged.
   * A read never writes the store (the document is not repaired, not re-created),
   * and a damaged document is quarantined rather than replaced by an empty one.
   */
  async rebuildIndex(): Promise<BindingIndex> {
    let document: BindingDocument
    try {
      document = await this.read()
    } catch (error) {
      if (error instanceof BindingsError && error.code === 'bindings/corrupt') {
        return { bindings: [], missingPlaceholders: [], corrupt: error.quarantined ?? null }
      }
      throw error
    }
    const bindings = Object.values(document.workspaces)
    const missingPlaceholders: string[] = []
    for (const binding of bindings) {
      if (!(await isDirectory(binding.placeholder))) missingPlaceholders.push(binding.placeholder)
    }
    return { bindings, missingPlaceholders, corrupt: null }
  }

  /** One mutation at a time per store: the id mint cannot race itself. */
  private serialized<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task)
    this.queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  private async persist(document: BindingDocument): Promise<void> {
    const file = this.path
    const directory = dirname(file)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const tmp = join(directory, `.tmp-${process.pid}-${++tmpCounter}-${Date.now()}`)
    const body = `${JSON.stringify(document, null, 2)}\n`
    const handle = await open(tmp, 'wx', 0o600)
    try {
      await handle.writeFile(body, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    try {
      await rename(tmp, file)
    } catch (error) {
      await unlink(tmp).catch(() => undefined)
      throw new BindingsError('bindings/io', `cannot replace ${file}: ${(error as Error).message}`, file)
    }
    await chmod(file, 0o600).catch(() => undefined)
  }
}
