/**
 * transport.ts — one remote command, run over the user's own ssh.
 *
 * Two facts are fixed here so a caller cannot bend them:
 *
 *   1. The script is a CONSTANT. Caller data only ever arrives as positional parameters
 *      (sh -c <script> remote-workspace <arg> ...), so a path that reads like a command
 *      stays a path. Nothing below interpolates caller data.
 *   2. A host is a NAME, not an option. A leading dash would let -oProxyCommand ride into
 *      ssh's own argv, so such a host is refused before spawn.
 *
 * The runner is injected in tests: asserting the argv is the honest way to prove the
 * quoting, and it keeps the suite off the network.
 */
import { spawn } from 'node:child_process'

/** Seconds ssh may spend connecting before the wall is reported as unreachable. */
const CONNECT_TIMEOUT_SEC = 10

/** Default local patience; the caller may shorten it, never lift it silently. */
export const DEFAULT_RUN_TIMEOUT_MS = 20_000

/** A runaway remote command stops being buffered past this. */
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024

export interface RunSpec {
  readonly host: string
  /** A fixed POSIX shell script; constant per call site. */
  readonly script: string
  /** Positional parameters handed to that script; each is quoted on its own. */
  readonly args?: readonly string[]
  /** Bytes the remote script reads on stdin; absent means the script gets none. */
  readonly stdin?: string
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
}

export interface RunResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
  /** The caller left (or the deadline fired): a cancel, not a host fact. */
  readonly cancelled: boolean
}

export type RemoteRunner = (spec: RunSpec) => Promise<RunResult>

/** POSIX single-quote: it's becomes 'it' + escaped quote + 's'. */
export function posixQuote(word: string): string {
  return "'" + word.split("'").join("'\\''") + "'"
}

/**
 * A host is a name ssh resolves, nothing more: no dash, no whitespace, no separator.
 * @param host - whatever a user or a config file typed.
 * @returns true only for a plain user@host-shaped name.
 */
export function isUsableHost(host: string): boolean {
  if (host.length === 0 || host.length > 253) return false
  if (host.startsWith('-')) return false
  return /^[A-Za-z0-9._@%+-]+$/.test(host)
}

/**
 * The ssh-config alias a Host selection names. The Host's exec-host registers an ssh
 * host under the handle `ssh-<alias>` (dsh-exec-host-ssh `handle`), while `ssh` itself
 * resolves only the bare alias from ~/.ssh/config. A selection therefore records
 * `ssh-wslremote` for a user's `Host wslremote`; handing that handle to ssh fails with
 * `Could not resolve hostname ssh-wslremote` (findings 22). Strip the one scheme prefix,
 * and leave names that carry none as they are: those are already aliases (the ssh-config
 * fallback names them so). The answer still has to be a usable name.
 * @param selected - the host string a selection or the picker holds.
 * @returns the alias ssh understands, or null when it is not a name at all.
 */
export function sshAliasOf(selected: string): string | null {
  if (typeof selected !== 'string') return null
  const trimmed = selected.trim()
  const alias = trimmed.startsWith('ssh-') ? trimmed.slice(4) : trimmed
  return isUsableHost(alias) ? alias : null
}

/**
 * Build the argv ssh receives. -- ends ssh's own options before the host, and every
 * remote word is quoted because ssh re-joins them into one string the far shell parses.
 * @param spec - the command to run.
 * @param sshPath - the client binary (injected by tests).
 * @returns argv for spawn; never a shell string.
 */
export function sshArgv(spec: RunSpec, sshPath: string = 'ssh'): string[] {
  if (!isUsableHost(spec.host)) {
    const error = new Error('refused: not a host name') as Error & { code?: string }
    error.code = 'refused'
    throw error
  }
  const args = spec.args ?? []
  return [
    sshPath,
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=' + CONNECT_TIMEOUT_SEC,
    '-T',
    '--',
    spec.host,
    'sh',
    '-c',
    posixQuote(spec.script),
    'remote-workspace',
    ...args.map((arg) => posixQuote(arg)),
  ]
}

export interface SshRunnerOptions {
  /** The ssh client to launch; defaults to ssh on PATH. */
  readonly sshPath?: string
  /** Injected in tests to assert argv without spawning anything. */
  readonly spawnImpl?: typeof spawn
}

/**
 * The real runner: one ssh process per call, no retry loop, no shell on this side.
 * A missing binary is a rejected promise (ENOENT), which callers render as a wall.
 * @param options - client path and spawn implementation.
 * @returns a runner that resolves once, never twice.
 */
export function createSshRunner(options: SshRunnerOptions = {}): RemoteRunner {
  const sshPath = options.sshPath ?? 'ssh'
  const launch = options.spawnImpl ?? spawn
  return (spec) =>
    new Promise<RunResult>((resolve, reject) => {
      let argv: string[]
      try {
        argv = sshArgv(spec, sshPath)
      } catch (error) {
        reject(error)
        return
      }
      const writeStdin = typeof spec.stdin === 'string'
      const child = launch(argv[0] as string, argv.slice(1), {
        stdio: [writeStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
      if (writeStdin) child.stdin?.end(spec.stdin as string)
      const out: Buffer[] = []
      const err: Buffer[] = []
      let size = 0
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const text = (chunks: Buffer[]): string => Buffer.concat(chunks).toString('utf8')
      const onAbort = (): void => kill(true)
      function cleanup(): void {
        if (timer !== undefined) clearTimeout(timer)
        spec.signal?.removeEventListener?.('abort', onAbort)
      }
      function finish(result: RunResult): void {
        if (settled) return
        settled = true
        cleanup()
        resolve(result)
      }
      function kill(cancelled: boolean): void {
        try {
          child.kill('SIGTERM')
        } catch {
          // Already gone: the close event still ends the wait.
        }
        finish({ code: 130, stdout: text(out), stderr: text(err), cancelled })
      }
      if (spec.signal?.aborted === true) {
        kill(true)
        return
      }
      timer = setTimeout(() => kill(false), spec.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS)
      const unrefable = timer as unknown as { unref?: () => void }
      if (typeof unrefable.unref === 'function') unrefable.unref()
      spec.signal?.addEventListener?.('abort', onAbort)
      child.stdout?.on('data', (chunk: Buffer) => {
        if (size >= MAX_OUTPUT_BYTES) return
        size += chunk.length
        out.push(chunk)
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        if (size >= MAX_OUTPUT_BYTES) return
        size += chunk.length
        err.push(chunk)
      })
      child.on('error', (error: Error) => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      })
      child.on('close', (code: number | null) => {
        finish({ code: code ?? -1, stdout: text(out), stderr: text(err), cancelled: false })
      })
    })
}
