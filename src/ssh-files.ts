/**
 * ssh-files.ts — the files adapter Phase 5 was waiting for, built on the user's own ssh.
 *
 * The Host has no file face (findings §6), so this side owns one: the same ssh the user
 * already trusts for the terminal, driven by two CONSTANT scripts. `ls -F` is not used
 * because its classifier is a display convention; `test -L` / `test -d` is the fact the
 * picker needs, and a link is reported AS a link instead of being followed.
 *
 * Every wall is a value: the exit code says which one, so browse keeps its own codes
 * (refused for a link, not-a-directory for a file, cancelled for a caller that left).
 */
import { Buffer } from 'node:buffer'
import type { BrowseAdapter, RawEntry } from './browse.ts'
import { clampLimit, parseSearchOutput, queryRefusal, SEARCH_SCRIPT, EXIT_SEARCH_CD, EXIT_SEARCH_NO_RG } from './ssh-search.ts'
import { createSshRunner, type RemoteRunner, type RunResult } from './transport.ts'

/** Listing one directory: type<TAB>name per child, and a typed exit for the wall. */
export const LIST_SCRIPT = [
  'p=$1',
  'if [ -L "$p" ]; then exit 4; fi',
  'if [ ! -d "$p" ]; then exit 5; fi',
  'cd -- "$p" || exit 3',
  'for n in * .*; do',
  '  case "$n" in .|..) continue;; esac',
  '  if [ -L "$n" ]; then t=l; elif [ -d "$n" ]; then t=d; else t=f; fi',
  '  if [ -e "$n" ] || [ -L "$n" ]; then printf "%s\t%s\n" "$t" "$n"; fi',
  'done',
  'exit 0',
].join(String.fromCharCode(10))

/** The remote home: whatever the far side resolves HOME to, verbatim. */
export const HOME_SCRIPT = 'printf "%s" "${HOME:-}"'

/** The version a save must name back: mtime and size, one line, then the bytes in base64. */
const STAT = 'stat -c "%.9Y:%s" -- "$p" 2>/dev/null || stat -f "%m:%z" "$p" 2>/dev/null'

/** Reading one file: the facts a read needs, and no shell on this side. */
export const READ_SCRIPT = [
  'p=$1',
  'if [ -L "$p" ]; then exit 4; fi',
  'if [ ! -f "$p" ]; then exit 6; fi',
  'ver=$(' + STAT + ') || exit 11',
  'printf "%s\n" "$ver"',
  'base64 < "$p" || exit 8',
  'exit 0',
].join(String.fromCharCode(10))

/** Saving one file: the read version is the fence, and the swap is one rename. */
export const WRITE_SCRIPT = [
  'p=$1',
  'want=$2',
  'if [ -L "$p" ]; then exit 4; fi',
  'if [ ! -f "$p" ]; then exit 6; fi',
  'cur=$(' + STAT + ') || exit 11',
  'if [ "$cur" != "$want" ]; then exit 9; fi',
  'in=$(mktemp) || exit 12',
  'cat > "$in" || { rm -f "$in"; exit 8; }',
  'out="${p}.rw-$$"',
  'if ! base64 -d < "$in" > "$out" 2>/dev/null; then',
  '  if ! base64 -D < "$in" > "$out" 2>/dev/null; then rm -f "$in" "$out"; exit 8; fi',
  'fi',
  'rm -f "$in"',
  'mv -f "$out" "$p" || { rm -f "$out"; exit 10; }',
  STAT + ' || exit 11',
].join(String.fromCharCode(10))

/** Exit codes the script owns; anything else is an unknown wall. */
const EXIT_CD_FAILED = 3
const EXIT_SYMLINK = 4
const EXIT_NOT_DIR = 5
const EXIT_NOT_FILE = 6
const EXIT_DECODE = 8
const EXIT_CONFLICT = 9
const EXIT_MOVE = 10
const EXIT_STAT = 11
const EXIT_TEMP = 12

function wall(code: string, message: string): Error {
  const error = new Error(message) as Error & { code?: string }
  error.code = code
  return error
}

/** The first non-empty stderr line is the wall a user reads; never the whole dump. */
export function firstLine(text: string): string {
  for (const line of text.split(String.fromCharCode(10))) {
    const trimmed = line.trim()
    if (trimmed !== '') return trimmed.slice(0, 300)
  }
  return ''
}

/**
 * Parse type<TAB>name lines into entries. A malformed line is skipped rather than
 * failing the directory: browse filters names again, so nothing here escapes the root.
 * @param text - stdout of LIST_SCRIPT.
 * @returns entries in the order the remote shell listed them.
 */
export function parseListing(text: string): RawEntry[] {
  const entries: RawEntry[] = []
  for (const line of text.split(String.fromCharCode(10))) {
    if (line === '') continue
    const tab = line.indexOf(String.fromCharCode(9))
    if (tab <= 0) continue
    const type = line.slice(0, tab)
    const name = line.slice(tab + 1)
    if (name === '') continue
    const isSymlink = type === 'l'
    entries.push({ name, isDir: type === 'd' && !isSymlink, isSymlink })
  }
  return entries
}

export interface SshFilesOptions {
  readonly runner?: RemoteRunner
  readonly timeoutMs?: number
}

function cancelledOf(result: RunResult): boolean {
  return result.cancelled === true || result.code === 130
}

/**
 * The browse-shaped adapter for one host.
 * @param host - the host name, already offered by the host list.
 * @param options - runner and patience, both injectable.
 * @returns an adapter whose two calls answer a host fact as a value.
 */
/** The full face: the picker's listing plus the editor's stat-tagged read and save. */
export type SshFilesAdapter = BrowseAdapter & {
  readonly read: (path: string, options?: { readonly signal?: AbortSignal }) => Promise<unknown>
  readonly write: (
    path: string,
    bytes: Uint8Array,
    options: { readonly version: string; readonly signal?: AbortSignal },
  ) => Promise<unknown>
  /** Search under one directory: the same rg semantics a local search shows. */
  readonly search: (
    path: string,
    query: string,
    options?: { readonly signal?: AbortSignal; readonly limit?: number },
  ) => Promise<unknown>
}

export function createSshFilesAdapter(host: string, options: SshFilesOptions = {}): SshFilesAdapter {
  const runner = options.runner ?? createSshRunner()
  const timeoutMs = options.timeoutMs
  return {
    home: async (): Promise<string> => {
      const result = await runner({ host, script: HOME_SCRIPT, timeoutMs })
      if (cancelledOf(result)) throw wall('cancelled', 'the home lookup was cancelled')
      if (result.code !== 0) throw wall('unavailable', firstLine(result.stderr) || 'ssh exited ' + result.code)
      return result.stdout
    },
    list: async (path, listOptions = {}): Promise<unknown> => {
      const result = await runner({
        host,
        script: LIST_SCRIPT,
        args: [path],
        ...(listOptions.signal === undefined ? {} : { signal: listOptions.signal }),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      })
      if (cancelledOf(result)) throw wall('cancelled', 'the listing was cancelled')
      if (result.code === EXIT_SYMLINK) return { isDir: false, isSymlink: true }
      if (result.code === EXIT_NOT_DIR) return { isDir: false, isSymlink: false }
      if (result.code === EXIT_CD_FAILED) {
        throw wall('ENOENT', firstLine(result.stderr) || 'the remote path could not be entered')
      }
      if (result.code !== 0) throw wall('unavailable', firstLine(result.stderr) || 'ssh exited ' + result.code)
      return { isDir: true, isSymlink: false, entries: parseListing(result.stdout) }
    },
    // A read reports the FACTS (a link, a directory) and lets the files face name the
    // refusal, so the same path gets the same sentence whether it was listed or opened.
    read: async (path, readOptions = {}): Promise<unknown> => {
      const result = await runner({
        host,
        script: READ_SCRIPT,
        args: [path],
        ...(readOptions.signal === undefined ? {} : { signal: readOptions.signal }),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      })
      if (cancelledOf(result)) throw wall('cancelled', 'the read was cancelled')
      if (result.code === EXIT_SYMLINK) return { isDir: false, isSymlink: true }
      if (result.code === EXIT_NOT_FILE) return { isDir: true, isSymlink: false }
      if (result.code !== 0) {
        throw wall(result.code === EXIT_STAT ? 'ENOENT' : 'unavailable', firstLine(result.stderr) || 'ssh exited ' + result.code)
      }
      const breakAt = result.stdout.indexOf(String.fromCharCode(10))
      const version = breakAt <= 0 ? '' : result.stdout.slice(0, breakAt).trim()
      if (version === '') throw wall('unavailable', 'the host returned no stat version')
      const payload = result.stdout.slice(breakAt + 1).replace(/\s+/g, '')
      return { version, bytes: Buffer.from(payload, 'base64'), isDir: false, isSymlink: false }
    },
    // A save names the version it read. A mismatch is the conflict code, never a write:
    // the far side compares before it swaps, so two editors cannot silently overwrite.
    write: async (path, bytes, writeOptions): Promise<unknown> => {
      const result = await runner({
        host,
        script: WRITE_SCRIPT,
        args: [path, writeOptions.version],
        stdin: Buffer.from(bytes).toString('base64'),
        ...(writeOptions.signal === undefined ? {} : { signal: writeOptions.signal }),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      })
      if (cancelledOf(result)) throw wall('cancelled', 'the save was cancelled')
      if (result.code === EXIT_CONFLICT) throw wall('conflict', 'conflict: the file changed after it was read')
      if (result.code === EXIT_SYMLINK) throw wall('refused', 'the path is a symbolic link and is never followed')
      if (result.code === EXIT_NOT_FILE) throw wall('refused', 'the path is not a file')
      if (result.code === EXIT_DECODE) throw wall('refused', 'the bytes could not be decoded on the host')
      if (result.code === EXIT_MOVE) throw wall('unavailable', 'the host could not replace the file')
      if (result.code === EXIT_TEMP) throw wall('unavailable', 'the host has no temporary directory')
      if (result.code !== 0) {
        throw wall(result.code === EXIT_STAT ? 'ENOENT' : 'unavailable', firstLine(result.stderr) || 'ssh exited ' + result.code)
      }
      const version = result.stdout.trim()
      if (version === '') throw wall('unavailable', 'the host saved the bytes but returned no version')
      return { version }
    },
    // A search names the directory and the query as two argv, never as script text: a
    // query with a dash or a quote stays data and cannot become a remote command.
    search: async (path, query, searchOptions = {}): Promise<unknown> => {
      const refusal = queryRefusal(query)
      if (refusal !== null) throw wall('refused', `the query is not shippable: ${refusal}`)
      const limit = clampLimit(searchOptions.limit)
      const result = await runner({
        host,
        script: SEARCH_SCRIPT,
        args: [path, query.trim(), String(limit)],
        ...(searchOptions.signal === undefined ? {} : { signal: searchOptions.signal }),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      })
      if (cancelledOf(result)) throw wall('cancelled', 'the search was cancelled')
      if (result.code === EXIT_SEARCH_CD) {
        throw wall('ENOENT', firstLine(result.stderr) || 'the remote directory could not be entered')
      }
      if (result.code === EXIT_SEARCH_NO_RG) throw wall('unavailable', 'the host has no `rg` to search with')
      if (result.code !== 0) throw wall('unavailable', firstLine(result.stderr) || 'ssh exited ' + result.code)
      return parseSearchOutput(result.stdout, limit)
    },
  }
}