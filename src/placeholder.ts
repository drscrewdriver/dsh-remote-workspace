/*
 * placeholder.ts — the empty local leg a remote workspace stands on.
 *
 * A remote workspace still needs a local directory, because the host's registry
 * only takes a path; but that directory must never look like a copy of the remote
 * tree. It carries exactly one file, '.dsh-remote-workspace.json', and nothing
 * else. The marker is the placeholder's identity (id/host/root), written tmp+rename
 * so a reader sees a whole marker or none, and removed with the workspace.
 */
import { chmod, mkdir, open, readFile, readdir, rename, rm, stat, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** The only file a placeholder may contain. */
export const MARKER_NAME = '.dsh-remote-workspace.json'
export const MARKER_VERSION = 1

export const MARKER_FIELDS = ['version', 'id', 'host', 'root', 'createdAt'] as const

export type PlaceholderErrorCode = 'placeholder/schema' | 'placeholder/io'

export class PlaceholderError extends Error {
  readonly code: PlaceholderErrorCode
  readonly path: string | undefined
  constructor(code: PlaceholderErrorCode, message: string, path?: string) {
    super(message)
    this.name = 'PlaceholderError'
    this.code = code
    this.path = path
  }
}

export interface PlaceholderMarker {
  readonly version: 1
  readonly id: string
  readonly host: string
  readonly root: string
  readonly createdAt: string
}

/** '$DSH_HOME/remote-workspaces/<id>', the directory a workspace id owns. */
export function placeholderDirOf(dshHome: string, id: string): string {
  return join(dshHome, 'remote-workspaces', id)
}

/** The marker inside a placeholder root. */
export function markerPath(root: string): string {
  return join(root, MARKER_NAME)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function schemaError(message: string, path?: string): PlaceholderError {
  return new PlaceholderError('placeholder/schema', message, path)
}

function nonEmpty(value: unknown, what: string, path?: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw schemaError(what + ' must be a non-empty string', path)
  return value
}

/** Validate a parsed marker. Unknown fields are errors, never carried forward. */
export function validateMarker(raw: unknown, path?: string): PlaceholderMarker {
  if (!isRecord(raw)) throw schemaError('the placeholder marker is not an object', path)
  for (const key of Object.keys(raw)) {
    if (!(MARKER_FIELDS as readonly string[]).includes(key)) throw schemaError('the placeholder marker has unknown field ' + JSON.stringify(key), path)
  }
  if (raw.version !== MARKER_VERSION) throw schemaError('marker version must be ' + String(MARKER_VERSION), path)
  return {
    version: 1,
    id: nonEmpty(raw.id, 'marker field id', path),
    host: nonEmpty(raw.host, 'marker field host', path),
    root: nonEmpty(raw.root, 'marker field root', path),
    createdAt: nonEmpty(raw.createdAt, 'marker field createdAt', path),
  }
}

export function buildMarker(input: { id: string; host: string; root: string; createdAt?: string }): PlaceholderMarker {
  return {
    version: 1,
    id: nonEmpty(input?.id, 'id'),
    host: nonEmpty(input?.host, 'host'),
    root: nonEmpty(input?.root, 'root'),
    createdAt: typeof input.createdAt === 'string' && input.createdAt.trim() !== '' ? input.createdAt : new Date().toISOString(),
  }
}

/**
 * Create the placeholder: the root directory (0700) and its marker (0600), tmp+rename.
 * Nothing else is written, and an existing unrelated file is left alone.
 */
export async function writePlaceholder(root: string, marker: PlaceholderMarker): Promise<string> {
  const clean = validateMarker(marker, root)
  await mkdir(root, { recursive: true, mode: 0o700 })
  await chmod(root, 0o700).catch(() => undefined)
  const file = markerPath(root)
  const tmp = join(dirname(file), '.tmp-marker-' + process.pid + '-' + Date.now())
  const handle = await open(tmp, 'wx', 0o600)
  try {
    await handle.writeFile(JSON.stringify(clean, null, 2) + '\n', 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    await rename(tmp, file)
  } catch (error) {
    await unlink(tmp).catch(() => undefined)
    throw new PlaceholderError('placeholder/io', 'cannot write ' + file + ': ' + (error as Error).message, file)
  }
  await chmod(file, 0o600).catch(() => undefined)
  return root
}

/** Read the marker; a directory without one is not a placeholder (null, not an error). */
export async function readMarker(root: string): Promise<PlaceholderMarker | null> {
  const file = markerPath(root)
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new PlaceholderError('placeholder/io', 'cannot read ' + file + ': ' + (error as Error).message, file)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw schemaError('the placeholder marker is not valid JSON (' + (error as Error).message + ')', file)
  }
  return validateMarker(parsed, file)
}

/** What a placeholder directory actually holds, sorted for a stable assertion. */
export async function listPlaceholderEntries(root: string): Promise<string[]> {
  return (await readdir(root)).slice().sort()
}

/**
 * Remove the whole placeholder directory for one id. Remote files were never here,
 * so nothing remote is touched. Returns false when there was nothing to remove.
 */
export async function removePlaceholder(dshHome: string, id: string): Promise<boolean> {
  const dir = placeholderDirOf(dshHome, id)
  const existed = await stat(dir).then(
    () => true,
    () => false,
  )
  await rm(dir, { recursive: true, force: true })
  return existed
}
