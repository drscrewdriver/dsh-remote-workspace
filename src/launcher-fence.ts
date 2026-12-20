/**
 * launcher-fence.ts -- what may start a remote terminal.
 *
 * The fence is the PLACEHOLDER PATH, never a marker file: a `.dsh-remote-workspace`
 * copied into some other directory proves nothing, because the cwd still has to
 * realpath under `$DSH_HOME/remote-workspaces/<id>/root` for an id that is still bound.
 * The argv is exactly `ssh -t -- <host>`: everything after `--` is the destination, so a
 * host string can never be read as an option, and a host that could be (`-o...`), or that
 * carries whitespace or control characters, is refused before any process starts.
 */

export type FenceCode = 'local-session' | 'not-bound' | 'bad-host' | 'host-mismatch'

export interface FenceBinding {
  readonly id: string
  readonly host: string
  /** The remote directory the placeholder stands for. */
  readonly root: string
  /** The local placeholder directory, as the binding stored it. */
  readonly placeholder: string
}

export interface FenceHome {
  readonly dshHome: string
  readonly bindings: readonly FenceBinding[]
}

export interface FenceRequest {
  readonly cwd: string
  readonly host: string
}

export interface FenceAllow {
  readonly ok: true
  readonly host: string
  readonly root: string
  /** `-t -- <host>`: the destination is never parsed as an option. */
  readonly argv: readonly string[]
}

export interface FenceDeny {
  readonly ok: false
  readonly code: FenceCode
  readonly message: string
}

export type FenceVerdict = FenceAllow | FenceDeny

const CONTROL = /[\u0000-\u001f\u007f]/
const WORKSPACES = 'remote-workspaces'

function deny(code: FenceCode, message: string): FenceDeny {
  return { ok: false, code, message }
}

/** One spelling for local paths: forward separators, folded dot segments, no trailing separator. */
function canonical(raw: string): string {
  const text = raw.trim().replace(/\\/g, '/')
  const parts: string[] = []
  const absolute = text.startsWith('/')
  for (const segment of text.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (parts.length > 0) parts.pop()
      continue
    }
    parts.push(segment)
  }
  return (absolute ? '/' : '') + parts.join('/')
}

/** Is `candidate` the root itself or a path under it, by component? */
function under(candidate: string, root: string): boolean {
  if (candidate === root) return true
  return candidate.startsWith(root.endsWith('/') ? root : `${root}/`)
}

function hostProblem(host: unknown): string | null {
  if (typeof host !== 'string') return 'a host name is required'
  if (host === '') return 'a host name is required'
  if (host.startsWith('-')) return 'a host name never starts with a dash: it would be read as an ssh option'

  if (/\s/.test(host)) return 'a host name carries no whitespace'
  if (CONTROL.test(host)) return 'a host name carries no control characters'
  return null
}

/**
 * Decide whether one launcher request may start a remote terminal.
 * @param request - the cwd a terminal asks for and the host it names.
 * @param home - the harness home and the bindings that are still in place.
 * @returns the argv to run, or the reason this is not a remote terminal.
 */
export function decideLauncher(request: FenceRequest, home: FenceHome): FenceVerdict {
  const problem = hostProblem(request.host)
  if (problem !== null) return deny('bad-host', problem)
  const base = canonical(`${home.dshHome}/${WORKSPACES}`)
  const cwd = canonical(request.cwd)
  if (!under(cwd, base) || cwd === base) {
    return deny('local-session', 'this cwd is not under the remote-workspace placeholders: it is a local session')
  }
  const binding = home.bindings.find((row) => under(cwd, canonical(row.placeholder)))
  if (binding === undefined) {
    return deny('not-bound', 'no workspace is bound to this placeholder any more')
  }
  if (binding.host !== request.host) {
    return deny('host-mismatch', `this workspace is bound to ${binding.host}, not ${request.host}`)
  }
  return { ok: true, host: binding.host, root: binding.root, argv: ['-t', '--', binding.host] }
}