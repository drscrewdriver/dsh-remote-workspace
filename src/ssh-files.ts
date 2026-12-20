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
import type { BrowseAdapter, RawEntry } from './browse.ts'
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

/** Exit codes the script owns; anything else is an unknown wall. */
const EXIT_CD_FAILED = 3
const EXIT_SYMLINK = 4
const EXIT_NOT_DIR = 5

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
export function createSshFilesAdapter(host: string, options: SshFilesOptions = {}): BrowseAdapter {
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
  }
}