/**
 * files.ts -- the read/write face of one bound workspace.
 *
 * Every call answers with a result and never throws: the caller is a tool or a
 * page tab, and a wall is a line of text there, not an exception. The path is
 * resolved under the binding's root through `path-policy`, so containment, `..`
 * folding and the no-follow-link rule are the same ones `browse` uses.
 *
 * A read hands back the stat `version` it saw; a write must name that version
 * back. A mismatch is `conflict`, never a silent overwrite.
 */
import { createRootPolicy, resolveUnderRoot, type RootPolicy } from './path-policy.ts'
import { clampLimit, parseSearchOutput, queryRefusal, type SearchHit } from './ssh-search.ts'
import { gateFailure, openGate } from './remote-gate.ts'

export type FilesCode =
  | 'unknown-host'
  | 'unsupported-host'
  | 'not-bound'
  | 'outside-root'
  | 'refused'
  | 'unavailable'
  | 'cancelled'
  | 'missing'
  | 'not-a-file'
  | 'binary'
  | 'too-large'
  | 'conflict'

/** One megabyte of text is the v0.1 ceiling; the caller may lower it, not raise it blindly. */
export const DEFAULT_MAX_BYTES = 1024 * 1024

export type Eol = 'lf' | 'crlf' | 'mixed'

/** One file as the host described it; only the fields this module trusts are read. */
export interface RawFileView {
  readonly isDir?: unknown
  readonly isSymlink?: unknown
  /** Bytes when the host hands them over raw. */
  readonly bytes?: unknown
  /** Text when the host already decoded. */
  readonly text?: unknown
  /** The stat token a write must echo back. */
  readonly version?: unknown
}

/** The adapter shape the files face needs: one stat-tagged read, one guarded write. */
export interface FilesAdapter {
  readonly read?: (path: string, options?: { readonly signal?: AbortSignal }) => Promise<unknown>
  /** Search one directory on the far side; absent leaves search as a capability wall. */
  readonly search?: (
    path: string,
    query: string,
    options?: { readonly signal?: AbortSignal; readonly limit?: number },
  ) => Promise<unknown>
  readonly write?: (
    path: string,
    bytes: Uint8Array,
    options: { readonly version: string; readonly signal?: AbortSignal },
  ) => Promise<unknown>
}

export interface FileReadOk {
  readonly ok: true
  readonly host: string
  readonly path: string
  readonly text: string
  readonly version: string
  readonly eol: Eol
  readonly bom: boolean
  readonly size: number
}

export interface FileSearchOk {
  readonly ok: true
  readonly host: string
  readonly path: string
  readonly query: string
  readonly hits: readonly SearchHit[]
  readonly truncated: boolean
}

export interface FileWriteOk {
  readonly ok: true
  readonly host: string
  readonly path: string
  readonly version: string
  readonly bytes: number
}

export interface FilesFail {
  readonly ok: false
  readonly host: string
  readonly code: FilesCode
  readonly message: string
  readonly path?: string
}

export type FileReadResult = FileReadOk | FilesFail
export type FileWriteResult = FileWriteOk | FilesFail
export type FileSearchResult = FileSearchOk | FilesFail

export interface ReadRequest {
  readonly host: string
  /** The binding's remote root; a path outside it is `outside-root`. */
  readonly root: string
  readonly path: string
  readonly signal?: AbortSignal
  /** Local patience; a timeout is reported as a local wait ending, never a kill. */
  readonly timeoutMs?: number
  readonly maxBytes?: number
  /** Reuse the binding's policy (one `realpath`) across several calls. */
  readonly policy?: RootPolicy
}

export interface WriteRequest {
  readonly host: string
  readonly root: string
  readonly path: string
  readonly text: string
  /** The `version` the read returned; a write never guesses. */
  readonly version: string
  /** Omitted means "write the text as given" (the EOL is the caller's). */
  readonly eol?: 'lf' | 'crlf'
  readonly bom?: boolean
  readonly signal?: AbortSignal
  /** Local patience; a timeout is reported as a local wait ending, never a kill. */
  readonly timeoutMs?: number
  readonly policy?: RootPolicy
}

const CONTROL = /[\u0000-\u001f\u007f]/
const BOM = '\uFEFF'

function fail(host: string, code: FilesCode, message: string, path?: string): FilesFail {
  return path === undefined ? { ok: false, host, code, message } : { ok: false, host, code, message, path }
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal !== undefined && signal.aborted === true
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message !== '') return error.message
  return typeof error === 'string' && error !== '' ? error : 'the host failed without a message'
}

/** Map a host error to a code; an unknown shape is `unavailable`, never a guess. */
function codeOf(error: unknown): FilesCode {
  const raw = error as { code?: unknown; name?: unknown } | null
  const code = raw !== null && typeof raw === 'object' && typeof raw.code === 'string' ? raw.code : ''
  if (code === 'ENOENT') return 'missing'
  if (code === 'EACCES' || code === 'EPERM') return 'refused'
  if (code === 'EISDIR' || code === 'ENOTDIR') return 'not-a-file'
  if (raw !== null && typeof raw === 'object' && raw.name === 'AbortError') return 'cancelled'
  return 'unavailable'
}

/** Resolve a request path under its workspace root, or name why not. */
function resolvePath(
  host: string,
  root: string,
  path: string,
  policy: RootPolicy | undefined,
): { readonly ok: true; readonly path: string; readonly policy: RootPolicy } | FilesFail {
  if (typeof root !== 'string' || root.trim() === '') {
    return fail(host, 'not-bound', 'this call was not given a workspace root')
  }
  let built: RootPolicy
  try {
    built = policy ?? createRootPolicy(root)
  } catch (error) {
    return fail(host, 'refused', messageOf(error))
  }
  const verdict = resolveUnderRoot(built, path)
  if (!verdict.ok) {
    const code: FilesCode = verdict.code === 'outside-root' ? 'outside-root' : 'refused'
    return fail(host, code, verdict.message ?? 'the path is not usable', verdict.path)
  }
  return { ok: true, path: verdict.path, policy: built }
}

/** The bytes a host returned, or `null` when the answer carries none. */
export function bytesOf(raw: RawFileView): Uint8Array | null {
  if (raw.bytes instanceof Uint8Array) return raw.bytes
  if (Array.isArray(raw.bytes) && raw.bytes.every((byte) => typeof byte === 'number')) {
    return Uint8Array.from(raw.bytes as number[])
  }
  if (typeof raw.text === 'string') return new TextEncoder().encode(raw.text)
  return null
}

/** A NUL in the first 8 KiB is the binary signal v0.1 uses; text is never guessed at. */
export function isBinaryBytes(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, 8000)
  for (let index = 0; index < end; index += 1) {
    if (bytes[index] === 0) return true
  }
  return false
}

/** Which line ending a text uses; a file mixing both says so instead of picking one. */
export function detectEol(text: string): Eol {
  const crlf = text.includes('\r\n')
  const lf = text.replace(/\r\n/g, '').includes('\n')
  if (crlf && lf) return 'mixed'
  return crlf ? 'crlf' : 'lf'
}

/** Strip one leading BOM; the flag travels beside the text so a save can put it back. */
function splitBom(text: string): { readonly text: string; readonly bom: boolean } {
  return text.startsWith(BOM) ? { text: text.slice(1), bom: true } : { text, bom: false }
}

/** Turn text into the bytes a save writes, honouring the requested line ending. */
export function encodeForWrite(text: string, eol: 'lf' | 'crlf' | undefined, bom: boolean): Uint8Array {
  let body = text
  if (eol === 'crlf') body = body.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n')
  if (eol === 'lf') body = body.replace(/\r\n/g, '\n')
  return new TextEncoder().encode(bom ? BOM + body : body)
}

/**
 * Read one file. Order is: host, root, path, cancel, one host call, then shape.
 * Nothing here writes, and nothing retries: one slow host stays one slow host.
 */
export async function readFile(adapter: FilesAdapter, request: ReadRequest): Promise<FileReadResult> {
  const timeoutMs = request.timeoutMs
  if (timeoutMs === undefined) return readFileCore(adapter, request)
  // A cancelled caller is answered before the host is asked anything at all.
  if (request.signal?.aborted === true) return readFileCore(adapter, request)
  const gate = openGate({ signal: request.signal, timeoutMs })
  try {
    const result = await readFileCore(adapter, { ...request, signal: gate.signal })
    if (result.ok === false && result.code === 'cancelled') {
      const failure = gateFailure(gate.end(), 'read', timeoutMs)
      return { ...result, code: failure.code, message: failure.message }
    }
    return result
  } finally {
    gate.dispose()
  }
}

async function readFileCore(adapter: FilesAdapter, request: ReadRequest): Promise<FileReadResult> {
  const host = request.host
  if (typeof host !== 'string' || host.trim() === '') {
    return fail(String(host), 'unknown-host', 'a host name is required')
  }
  if (adapter == null || typeof adapter.read !== 'function') {
    return fail(host, 'unknown-host', `the host ${host} is not configured on this side`)
  }
  const resolved = resolvePath(host, request.root, request.path, request.policy)
  if (resolved.ok !== true) return resolved
  const path = resolved.path
  if (isAborted(request.signal)) {
    return fail(host, 'cancelled', 'the read was cancelled before it started', path)
  }

  let raw: unknown
  try {
    raw = await adapter.read(path, request.signal === undefined ? undefined : { signal: request.signal })
  } catch (error) {
    return fail(host, codeOf(error), messageOf(error), path)
  }
  if (isAborted(request.signal)) {
    return fail(host, 'cancelled', 'the read was cancelled while the host was answering', path)
  }
  if (raw === null || typeof raw !== 'object') {
    return fail(host, 'unavailable', 'the host returned no file', path)
  }
  const view = raw as RawFileView
  if (view.isSymlink === true) {
    return fail(host, 'refused', 'the file is a symbolic link and is never followed', path)
  }
  if (view.isDir === true) {
    return fail(host, 'not-a-file', 'the path is a directory, not a file', path)
  }
  const version = view.version
  if (typeof version !== 'string' || version === '') {
    return fail(host, 'unavailable', 'the host returned no stat version, so a save could not be guarded', path)
  }
  const bytes = bytesOf(view)
  if (bytes === null) {
    return fail(host, 'unavailable', 'the host returned neither text nor bytes', path)
  }
  const limit = request.maxBytes ?? DEFAULT_MAX_BYTES
  if (bytes.length > limit) {
    return fail(host, 'too-large', `the file is ${bytes.length} bytes, above the ${limit} byte ceiling`, path)
  }
  if (isBinaryBytes(bytes)) {
    return fail(host, 'binary', 'the file is binary; it is not pushed through the text channel', path)
  }

  // keepBom: the flag must be reported, not silently dropped by the decoder.
  const decoded = splitBom(new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes))
  return {
    ok: true,
    host,
    path,
    text: decoded.text,
    version,
    eol: detectEol(decoded.text),
    bom: decoded.bom,
    size: bytes.length,
  }
}

/**
 * Save one file. The version must name the state the caller read; the host
 * compares it and this module turns any mismatch into `conflict`. The write
 * itself is atomic on the host side (tmp + rename); nothing here can make a
 * torn file, and nothing here overwrites without a matching version.
 */
export async function writeFile(adapter: FilesAdapter, request: WriteRequest): Promise<FileWriteResult> {
  const timeoutMs = request.timeoutMs
  if (timeoutMs === undefined) return writeFileCore(adapter, request)
  // A cancelled caller is answered before the host is asked anything at all.
  if (request.signal?.aborted === true) return writeFileCore(adapter, request)
  const gate = openGate({ signal: request.signal, timeoutMs })
  try {
    const result = await writeFileCore(adapter, { ...request, signal: gate.signal })
    if (result.ok === false && result.code === 'cancelled') {
      const failure = gateFailure(gate.end(), 'save', timeoutMs)
      return { ...result, code: failure.code, message: failure.message }
    }
    return result
  } finally {
    gate.dispose()
  }
}

async function writeFileCore(adapter: FilesAdapter, request: WriteRequest): Promise<FileWriteResult> {
  const host = request.host
  if (typeof host !== 'string' || host.trim() === '') {
    return fail(String(host), 'unknown-host', 'a host name is required')
  }
  if (adapter == null || typeof adapter.write !== 'function') {
    return fail(host, 'unsupported-host', `the host ${host} has no writable files service here`)
  }
  if (typeof request.text !== 'string') {
    return fail(host, 'refused', 'a save needs text')
  }
  const resolved = resolvePath(host, request.root, request.path, request.policy)
  if (resolved.ok !== true) return resolved
  const path = resolved.path
  if (isAborted(request.signal)) {
    return fail(host, 'cancelled', 'the save was cancelled before it started', path)
  }
  const expected = request.version
  if (typeof expected !== 'string' || expected === '') {
    return fail(host, 'conflict', 'a save must name the version it read; this one names none', path)
  }
  const bytes = encodeForWrite(request.text, request.eol, request.bom === true)

  let raw: unknown
  try {
    raw = await adapter.write(path, bytes, {
      version: expected,
      signal: request.signal,
    })
  } catch (error) {
    const code = codeOf(error)
    return fail(host, code === 'unavailable' && /conflict/i.test(messageOf(error)) ? 'conflict' : code, messageOf(error), path)
  }
  if (isAborted(request.signal)) {
    return fail(host, 'cancelled', 'the save was cancelled while the host was answering', path)
  }
  if (raw === null || typeof raw !== 'object') {
    return fail(host, 'unavailable', 'the host returned no answer to the save', path)
  }
  const view = raw as { readonly conflict?: unknown; readonly version?: unknown }
  if (view.conflict === true) {
    return fail(host, 'conflict', 'the file changed after it was read; nothing was overwritten', path)
  }
  const version = view.version
  if (typeof version !== 'string' || version === '') {
    return fail(host, 'unavailable', 'the host saved the bytes but returned no new version', path)
  }
  return { ok: true, host, path, version, bytes: bytes.length }
}

/** A path a caller may echo in a message: one component, no control characters. */
export function isSafeDisplayName(raw: unknown): raw is string {
  return typeof raw === 'string' && raw !== '' && !CONTROL.test(raw) && !raw.includes('/') && !raw.includes('\\')
}
/** One search request: the binding's root, the directory to search under, and the query. */
export interface SearchRequest {
  readonly host: string
  readonly root: string
  readonly path: string
  readonly query: string
  readonly limit?: number
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
  readonly policy?: RootPolicy
}

/**
 * Search one bound directory. Same order as a read: host, capability, query, containment,
 * cancel, one host call, then shape. Nothing here retries and nothing here reads a whole
 * tree: the far side runs rg with its own ceiling, and this side caps the answer again.
 */
export async function searchFiles(adapter: FilesAdapter, request: SearchRequest): Promise<FileSearchResult> {
  const timeoutMs = request.timeoutMs
  if (timeoutMs === undefined) return searchFilesCore(adapter, request)
  if (request.signal?.aborted === true) return searchFilesCore(adapter, request)
  const gate = openGate({ signal: request.signal, timeoutMs })
  try {
    const result = await searchFilesCore(adapter, { ...request, signal: gate.signal })
    if (result.ok === false && result.code === 'cancelled') {
      const failure = gateFailure(gate.end(), 'search', timeoutMs)
      return { ...result, code: failure.code, message: failure.message }
    }
    return result
  } finally {
    gate.dispose()
  }
}

/** A hit as this face trusts it: one relative path, one line number, one short line. */
function hitOf(item: unknown): SearchHit | null {
  if (item === null || typeof item !== 'object') return null
  const view = item as { readonly path?: unknown; readonly line?: unknown; readonly text?: unknown }
  const path = view.path
  if (typeof path !== 'string' || path === '' || path.startsWith('/') || CONTROL.test(path)) return null
  const line = view.line
  if (typeof line !== 'number' || !Number.isInteger(line) || line < 1) return null
  const text = view.text
  if (typeof text !== 'string') return null
  return { path, line, text: text.slice(0, 400) }
}

async function searchFilesCore(adapter: FilesAdapter, request: SearchRequest): Promise<FileSearchResult> {
  const host = request.host
  if (typeof host !== 'string' || host.trim() === '') {
    return fail(String(host), 'unknown-host', 'a host name is required')
  }
  if (adapter == null || typeof adapter.search !== 'function') {
    return fail(host, 'unsupported-host', `the host ${host} has no search service here`)
  }
  const refusal = queryRefusal(request.query)
  if (refusal !== null) return fail(host, 'refused', `the query cannot be sent: ${refusal}`, request.path)
  const resolved = resolvePath(host, request.root, request.path, request.policy)
  if (resolved.ok !== true) return resolved
  const path = resolved.path
  if (isAborted(request.signal)) {
    return fail(host, 'cancelled', 'the search was cancelled before it started', path)
  }
  const limit = clampLimit(request.limit)

  let raw: unknown
  try {
    raw = await adapter.search(path, request.query.trim(), {
      limit,
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    })
  } catch (error) {
    return fail(host, codeOf(error), messageOf(error), path)
  }
  if (isAborted(request.signal)) {
    return fail(host, 'cancelled', 'the search was cancelled while the host was answering', path)
  }
  if (raw === null || typeof raw !== 'object') {
    return fail(host, 'unavailable', 'the host returned no search answer', path)
  }
  const view = raw as { readonly hits?: unknown; readonly truncated?: unknown }
  if (!Array.isArray(view.hits)) {
    return fail(host, 'unavailable', 'the host returned no hit list', path)
  }
  const hits: SearchHit[] = []
  for (const item of view.hits) {
    if (hits.length >= limit) break
    const hit = hitOf(item)
    if (hit !== null) hits.push(hit)
  }
  return { ok: true, host, path, query: request.query.trim(), hits, truncated: view.truncated === true }
}
