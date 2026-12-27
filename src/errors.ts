/**
 * errors.ts -- the sentences a remote workspace says when it cannot go on.
 *
 * Plan task_33. Today three host failures look identical in a log line: the box is
 * unreachable, known_hosts has no entry for it, and the remote directory is gone.
 * They need different words because they need different actions from the human:
 * start the agent / add the key, fix the known_hosts line, recreate the directory.
 *
 * The rules this module exists to keep:
 *
 *   1. The codes are the spec's `remoteWorkspace/*` family. The two host-side
 *      distinctions ride as `known-hosts-missing` and `remote-gone`, which are
 *      narrower cases of the spec's `unavailable` / `not-a-directory`, not new API.
 *   2. No retry budget is invented here. Every code produced by classification
 *      carries `retry:false`, because retrying an ssh wall until it times out is
 *      the exact failure this module removes. A retry is a human decision.
 *   3. A worktree of a remote workspace is refused up front: the host cannot move a
 *      worktree, so the goodbye arrives before any ssh call is made.
 */

/** The code family the spec fixes; every value is `remoteWorkspace/<code>`. */
export type RemoteCode =
  | 'unknown-host'
  | 'not-a-directory'
  | 'unavailable'
  | 'not-bound'
  | 'outside-root'
  | 'conflict'
  | 'refused'
  | 'unsupported-host'
  | 'cancelled'
  // Narrower host-side cases of the two above; they exist so the copy can differ.
  | 'known-hosts-missing'
  | 'remote-gone'
  | 'worktree-unsupported'

/** One failure as a value: never thrown, always a sentence a human can act on. */
export interface RemoteFailure {
  /** `remoteWorkspace/<code>` -- the string the client and the tests assert. */
  readonly code: string
  /** The bare code, for switches that do not want to strip a prefix. */
  readonly kind: RemoteCode
  /** False for every classified failure: a wall is not a busy signal. */
  readonly retry: false
  /** What happened, and the one action that changes it. */
  readonly message: string
}

/** The refusal a worktree of a remote workspace gets, before any network call. */
export const WORKTREE_UNSUPPORTED_MESSAGE =
  'a remote workspace cannot host a worktree: the host would have to move the worktree between machines,'
  + ' which it cannot do -- run the worktree from a local workspace instead'

/**
 * @deprecated Misleading historical name: this constant is the refusal
 * sentence for a remote worktree, not a host-switch threshold. Use
 * {@link WORKTREE_UNSUPPORTED_MESSAGE}; kept as an alias for consumers.
 */
export const HOST_SWITCH_AFTER_WORKTREE = WORKTREE_UNSUPPORTED_MESSAGE

/** What an adapter can tell us about a failure, if it knows anything. */
export interface HostFailureInput {
  /** `connect` = the transport never opened; `auth` = it opened and was refused; `path` = it opened, the path did not answer. */
  readonly stage?: 'connect' | 'auth' | 'path' | 'unknown'
  /** The adapter's own sentence; matched case-insensitively when the stage is not enough. */
  readonly message?: string
}

function fail(kind: RemoteCode, message: string): RemoteFailure {
  return { code: 'remoteWorkspace/' + kind, kind, retry: false, message }
}

function textOf(input: HostFailureInput | string | Error): string {
  if (typeof input === 'string') return input
  if (input instanceof Error) return input.message
  return typeof input.message === 'string' ? input.message : ''
}

function stageOf(input: HostFailureInput | string | Error): 'connect' | 'auth' | 'path' | 'unknown' {
  if (typeof input === 'string' || input instanceof Error) return 'unknown'
  return input.stage ?? 'unknown'
}

/**
 * Classify one host-side failure. The stage decides first; the sentence only breaks
 * the ties the stage cannot, so a well-behaved adapter never depends on parsing.
 * @param input - the adapter's stage and sentence, or a bare string / Error.
 * @returns a failure whose code names the cause and whose message names the fix.
 */
export function classifyHostFailure(input: HostFailureInput | string | Error): RemoteFailure {
  const text = textOf(input).toLowerCase()
  const stage = stageOf(input)
  const knownHosts = /known_hosts|host key verification failed|no .*host key .*known|remote host identification has changed/.test(text)
  const denied = /permission denied|publickey|authentication failed|too many authentication failures/.test(text)
  const unresolved = /could not resolve hostname|name or service not known|nodename nor servname/.test(text)
  const refused = /connection refused|connection reset|no route to host|host is down/.test(text)
  const timedOut = /timed out|timeout|operation timed out/.test(text)
  const gone = /no such file or directory|does not exist|nothing at that path/.test(text)
  const notDir = /not a directory/.test(text)

  if (knownHosts) {
    return fail(
      'known-hosts-missing',
      'the host is not in known_hosts (or its key changed), so the connection was never trusted:'
      + ' add its key with `ssh-keyscan -H <host> >> ~/.ssh/known_hosts` and confirm the fingerprint before retrying',
    )
  }
  if (stage === 'auth' || denied) {
    return fail(
      'refused',
      'the host refused the credentials: load the key into the agent (`ssh-add`) or fix the host\'s authorized_keys,'
      + ' then retry by hand -- a rejected key does not become accepted by waiting',
    )
  }
  if (notDir) {
    return fail(
      'not-a-directory',
      'the path names a file, not a directory: point the workspace at the directory that holds it',
    )
  }
  if (stage === 'path' || gone) {
    return fail(
      'remote-gone',
      'the remote directory is gone (or was renamed): recreate it on the host, or remove this workspace and add another',
    )
  }
  if (unresolved || refused || timedOut || stage === 'connect') {
    return fail(
      'unavailable',
      'the host did not answer: check that it is running and that `ssh <host>` works from a terminal,'
      + ' then retry by hand -- this plugin does not retry a wall until it times out',
    )
  }
  return fail(
    'refused',
    text === ''
      ? 'the host failed without a reason: run `ssh <host> true` to get one, then retry by hand'
      : 'the host failed: ' + textOf(input) + ' -- run `ssh <host> true` to confirm it from a terminal',
  )
}

/**
 * The failure for a code the plugin already knows it hit (a refused path, a
 * conflict). Same shape as classification, so a caller never mixes two error types.
 * @param kind - one of the spec codes.
 * @param detail - optional sentence; the default copy explains the code.
 */
export function remoteFailure(kind: RemoteCode, detail?: string): RemoteFailure {
  const base: Record<string, string> = {
    'unknown-host': 'no host of that name is offered: list the hosts first, then pick one',
    'not-a-directory': 'the path names a file, not a directory: pick the directory that holds it',
    'unavailable': 'the host did not answer: check that `ssh <host>` works from a terminal -- no automatic retry',
    'not-bound': 'this session is not bound to a remote workspace: open one first, then retry',
    'outside-root': 'the path leaves the workspace root: a remote path may not climb out of it',
    'conflict': 'the file changed since it was read: reload it, then re-apply the edit',
    'refused': 'the request was refused: fix what it names, then retry by hand',
    'unsupported-host': 'this host family has no file adapter here: run doctor to see what is missing',
    'cancelled': 'the request was cancelled before it ran: nothing was executed remotely',
    'known-hosts-missing': 'the host is not in known_hosts (or its key changed): add the key and confirm its fingerprint',
    'remote-gone': 'the remote directory is gone: recreate it on the host, or add another workspace',
    'worktree-unsupported': WORKTREE_UNSUPPORTED_MESSAGE,
  }
  const fallback = base[kind] ?? 'the request failed'
  return fail(kind, detail === undefined || detail.trim() === '' ? fallback : detail + ' -- ' + fallback)
}

/**
 * Whether a host selection may happen at all for this session shape.
 * A worktree is the one case the host cannot serve, and it is cheaper to say so
 * here than after a failed ssh round trip.
 * @param worktree - whether the session runs inside a worktree.
 */
export function refuseWorktree(worktree: boolean): RemoteFailure | null {
  return worktree ? fail('worktree-unsupported', WORKTREE_UNSUPPORTED_MESSAGE) : null
}
