/**
 * git-read.ts — the read-only git facts a changes tab shows, taken over the user's own ssh.
 *
 * Three rules are fixed here:
 *
 *   1. Every script is a CONSTANT. A repository path arrives as a positional parameter,
 *      never spliced into the script, so a path that reads like a command stays a path.
 *   2. Read-only. No `git add`, no `git checkout`, no `--cached` writer: a changes tab
 *      reports, it never touches the index or history.
 *   3. A repository is only readable when it IS the workspace root or a worktree of it.
 *      A sibling that merely shares a prefix (`/data/proj2` beside `/data/proj`) is a
 *      different repository, and the refusal happens before any ssh call.
 *
 * Output is bounded: a diff past the byte ceiling comes back truncated WITH a flag, so a
 * caller is told it holds half a diff instead of a short one that looks whole.
 */
import { Buffer } from 'node:buffer'
import { foldPath } from './path-policy.ts'
import { createSshRunner, type RemoteRunner, type RunResult } from './transport.ts'

const NL = String.fromCharCode(10)
const NUL = String.fromCharCode(0)

/** Exit codes the scripts own; any other non-zero code is an unknown wall. */
const EXIT_NOT_DIR = 5
const EXIT_CD = 3
const EXIT_NOT_REPO = 7
const EXIT_GIT = 8

/** Changes a tab will show before it says there are more. */
export const MAX_STATUS_ENTRIES = 500

/** A diff stops being useful long before this. */
export const MAX_DIFF_BYTES = 512 * 1024

/** Working-tree status, branch header included, one NUL-terminated record per entry. */
export const GIT_STATUS_SCRIPT = [
  'p=$1',
  'if [ ! -d "$p" ]; then exit 5; fi',
  'cd -- "$p" || exit 3',
  'git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 7',
  'git status --porcelain=v1 -z --branch --untracked-files=all || exit 8',
].join(NL)

/** The worktrees this repository knows about: what a git read is allowed to name. */
export const GIT_WORKTREES_SCRIPT = [
  'p=$1',
  'if [ ! -d "$p" ]; then exit 5; fi',
  'cd -- "$p" || exit 3',
  'git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 7',
  'git worktree list --porcelain || exit 8',
].join(NL)

/** The unstaged diff, coloured off and prefixed off so the tab can name paths itself. */
export const GIT_DIFF_SCRIPT = [
  'p=$1',
  'if [ ! -d "$p" ]; then exit 5; fi',
  'cd -- "$p" || exit 3',
  'git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 7',
  'git diff --no-color --no-ext-diff --no-prefix --unified=3 || exit 8',
].join(NL)

export interface GitEntry {
  /** Porcelain XY pair: index state then worktree state. */
  readonly status: string
  readonly path: string
  /** For a rename or a copy: where the path came from. */
  readonly original?: string
}

export interface GitStatusView {
  readonly branch: string
  readonly upstream: string
  readonly ahead: number
  readonly behind: number
  readonly entries: readonly GitEntry[]
  /** The ceiling was reached: more entries exist than the view carries. */
  readonly truncated: boolean
}

function wall(code: string, message: string): Error {
  const error = new Error(message) as Error & { code?: string }
  error.code = code
  return error
}

function firstLine(text: string): string {
  for (const line of text.split(NL)) {
    const trimmed = line.trim()
    if (trimmed !== '') return trimmed.slice(0, 300)
  }
  return ''
}

function cancelledOf(result: RunResult): boolean {
  return result.cancelled === true || result.code === 130
}

/** The branch header git prints first: name, upstream, and any ahead/behind counts. */
function parseBranch(header: string): Pick<GitStatusView, 'branch' | 'upstream' | 'ahead' | 'behind'> {
  let text = header.slice(3).trim()
  if (text.startsWith('No commits yet on ')) text = text.slice('No commits yet on '.length)
  if (text.endsWith(' (no branch)')) text = text.slice(0, -' (no branch)'.length)
  else if (text === 'HEAD (no branch)') text = 'HEAD'
  const split = text.indexOf('...')
  const name = split < 0 ? text : text.slice(0, split)
  const rest = split < 0 ? '' : text.slice(split + 3)
  const bracket = rest.indexOf('[')
  const upstream = (bracket < 0 ? rest : rest.slice(0, bracket)).trim()
  const counts = bracket < 0 ? '' : rest.slice(bracket)
  const ahead = /ahead (\d+)/.exec(counts)
  const behind = /behind (\d+)/.exec(counts)
  return {
    branch: name.trim(),
    upstream,
    ahead: ahead === null ? 0 : Number(ahead[1]),
    behind: behind === null ? 0 : Number(behind[1]),
  }
}

/**
 * Parse `git status --porcelain=v1 -z --branch` output.
 * A record shorter than XY+space is skipped rather than trusted: it cannot name a path.
 * @param text - stdout of GIT_STATUS_SCRIPT.
 * @param limit - entries to carry before the view is flagged truncated.
 * @returns the branch header plus one value per changed path.
 */
export function parseStatus(text: string, limit: number = MAX_STATUS_ENTRIES): GitStatusView {
  const parts = text.split(NUL)
  let head: Pick<GitStatusView, 'branch' | 'upstream' | 'ahead' | 'behind'> = {
    branch: '', upstream: '', ahead: 0, behind: 0,
  }
  let index = 0
  if (parts.length > 0 && parts[0].startsWith('## ')) {
    head = parseBranch(parts[0])
    index = 1
  }
  const entries: GitEntry[] = []
  let truncated = false
  while (index < parts.length) {
    const record = parts[index] as string
    index += 1
    if (record === '' || record.length < 3) continue
    const status = record.slice(0, 2)
    const path = record.slice(3)
    if (path === '') continue
    const first = status.slice(0, 1)
    if (first === 'R' || first === 'C') {
      const original = parts[index]
      index += 1
      entries.push(original === undefined || original === '' ? { status, path } : { status, path, original })
    } else {
      entries.push({ status, path })
    }
    if (entries.length >= limit) {
      truncated = true
      break
    }
  }
  return { ...head, entries, truncated }
}

/**
 * Parse `git worktree list --porcelain`: one `worktree <path>` line per worktree.
 * @param text - stdout of GIT_WORKTREES_SCRIPT.
 * @returns absolute paths, in the order git printed them.
 */
export function parseWorktreeList(text: string): string[] {
  const paths: string[] = []
  for (const line of text.split(NL)) {
    if (!line.startsWith('worktree ')) continue
    const path = line.slice('worktree '.length).trim()
    if (path !== '') paths.push(path)
  }
  return paths
}

export type GitRefusalCode = 'refused' | 'outside-root'

export interface GitRepoVerdict {
  readonly ok: boolean
  /** Canonical path (folded) whether or not it was admitted. */
  readonly path: string
  readonly code?: GitRefusalCode
  readonly message?: string
}

/** The root itself or a path under it, by component (POSIX). */
function isInside(root: string, path: string): boolean {
  if (path === root) return true
  return path.startsWith(root.endsWith('/') ? root : root + '/')
}

/**
 * Which repository may this path name? Only the workspace root or a worktree of it.
 * Both sides are folded first, so `..` cannot walk out and a prefix is not a parent.
 * @param raw - the path a caller asked for.
 * @param options - the workspace root plus the worktrees the user registered.
 * @returns a canonical path when admitted, or the reason it was not.
 */
export function decideRepoPath(
  raw: unknown,
  options: { readonly root: unknown; readonly worktrees?: readonly unknown[] },
): GitRepoVerdict {
  const candidate = foldPath(raw)
  if (!candidate.ok) return { ok: false, path: candidate.path, code: candidate.code, message: candidate.message }
  const roots = [options.root, ...(options.worktrees ?? [])]
  for (const rawRoot of roots) {
    const root = foldPath(rawRoot)
    if (!root.ok) continue
    if (isInside(root.path, candidate.path)) return { ok: true, path: candidate.path }
  }
  return {
    ok: false,
    path: candidate.path,
    code: 'outside-root',
    message: 'a git read may only name the workspace root or a worktree of it',
  }
}

export interface GitReadOptions {
  /** The workspace root this read is scoped to. */
  readonly root: unknown
  /** Worktrees the host knows for it; each one is readable too. */
  readonly worktrees?: readonly unknown[]
  readonly signal?: AbortSignal
}

export interface SshGitReadOptions {
  readonly runner?: RemoteRunner
  readonly timeoutMs?: number
  readonly maxDiffBytes?: number
  readonly maxStatusEntries?: number
}

export interface SshGitRead {
  readonly worktrees: (root: string, options?: { readonly signal?: AbortSignal }) => Promise<string[]>
  readonly status: (repoPath: string, options: GitReadOptions) => Promise<GitStatusView>
  readonly diff: (repoPath: string, options: GitReadOptions) => Promise<{ readonly text: string; readonly truncated: boolean }>
}

/**
 * The read-only git face for one host.
 * @param host - the host name, already offered by the host list.
 * @param options - runner, patience, and the two ceilings, all injectable.
 * @returns three reads that answer a host fact as a value.
 */
export function createSshGitRead(host: string, options: SshGitReadOptions = {}): SshGitRead {
  const runner = options.runner ?? createSshRunner()
  const timeoutMs = options.timeoutMs
  const maxDiffBytes = options.maxDiffBytes ?? MAX_DIFF_BYTES
  const maxStatusEntries = options.maxStatusEntries ?? MAX_STATUS_ENTRIES
  const run = async (script: string, args: readonly string[], signal?: AbortSignal): Promise<RunResult> =>
    runner({
      host,
      script,
      args,
      ...(signal === undefined ? {} : { signal }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    })
  const admitted = (repoPath: string, read: GitReadOptions): string => {
    const verdict = decideRepoPath(repoPath, { root: read.root, worktrees: read.worktrees })
    if (!verdict.ok) throw wall(verdict.code ?? 'refused', verdict.message ?? 'refused')
    return verdict.path
  }
  const named = (result: RunResult): Error => {
    if (cancelledOf(result)) return wall('cancelled', 'the git read was cancelled')
    if (result.code === EXIT_NOT_DIR) return wall('ENOENT', firstLine(result.stderr) || 'the remote path is not a directory')
    if (result.code === EXIT_CD) return wall('ENOENT', firstLine(result.stderr) || 'the remote path could not be entered')
    if (result.code === EXIT_NOT_REPO) return wall('not-repo', firstLine(result.stderr) || 'the remote path is not a worktree')
    if (result.code === EXIT_GIT) return wall('unavailable', firstLine(result.stderr) || 'git refused the read')
    return wall('unavailable', firstLine(result.stderr) || 'ssh exited ' + result.code)
  }
  return {
    worktrees: async (root, readOptions = {}): Promise<string[]> => {
      const result = await run(GIT_WORKTREES_SCRIPT, [root], readOptions.signal)
      if (result.code !== 0) throw named(result)
      return parseWorktreeList(result.stdout)
    },
    status: async (repoPath, read): Promise<GitStatusView> => {
      const target = admitted(repoPath, read)
      const result = await run(GIT_STATUS_SCRIPT, [target], read.signal)
      if (result.code !== 0) throw named(result)
      return parseStatus(result.stdout, maxStatusEntries)
    },
    diff: async (repoPath, read): Promise<{ readonly text: string; readonly truncated: boolean }> => {
      const target = admitted(repoPath, read)
      const result = await run(GIT_DIFF_SCRIPT, [target], read.signal)
      if (result.code !== 0) throw named(result)
      const bytes = Buffer.from(result.stdout, 'utf8')
      if (bytes.length <= maxDiffBytes) return { text: result.stdout, truncated: false }
      return { text: bytes.subarray(0, maxDiffBytes).toString('utf8'), truncated: true }
    },
  }
}
