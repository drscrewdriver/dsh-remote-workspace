/**
 * dsh-remote-workspace — host half.
 *
 * Phase 2: the plugin consults the family probe and mounts a provider only for a
 * family the host actually has (`src/compat/mount.ts`). A host with no matching
 * services gets a receipt, not a throw, and the static `inject` list stays empty so
 * a missing optional peer never parks this row as pending.
 *
 * Phase 4: the same host is asked to put a session under the workspace its cwd names
 * (`src/session-admission.ts`, `src/session-hooks.ts`). The ports there are the seam:
 * a host without `toolExecHosts` keeps session binding OFF with a log line, because
 * pretending to bind would move a user's files to a directory nobody selected.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { BindingStore } from './bindings.ts'
import { browse } from './browse.ts'
import { readFile, searchFiles, writeFile } from './files.ts'
import { createSshGitRead } from './git-read.ts'
import { detectFamily, type ServiceProbe } from './compat/family.ts'
import { mountProvider, type MountContext } from './compat/mount.ts'
import { isPolicyService, normalizeCurrentHost, type AllowedHost } from './compat/exec-policy.ts'
import { execHostHandleOf, listHosts, type HostServiceLike } from './hosts.ts'
import { readSshConfig } from './ssh-config.ts'
import { registerRemoteRoutes, type WebServerLike } from './remote-routes.ts'
import { createAdmission } from './session-admission.ts'
import { createSessionBindingIndex, type SessionBindingIndex, type SessionBindingTarget } from './session-binding.ts'
import { createSshFilesAdapter } from './ssh-files.ts'
import { createSshRunner, isUsableHost, sshAliasOf } from './transport.ts'
import { attachSessionHooks, cwdOf, sessionIdOf, type HookHost } from './session-hooks.ts'
import { decideLauncher, terminalSshArgv } from './launcher-fence.ts'
import { createTerminalHub, type TerminalReply } from './terminal-hub.ts'
import { spawnTerminalChild } from './terminal-spawn.ts'
import { createSessionRegistry, type SessionRegistry } from './session-registry.ts'
import { createWorkspaces, type WorkspaceRegistryLike } from './workspaces.ts'

export const PACKAGE_NAME = '@drscrewdriver/dsh-remote-workspace'

/** Service id the client half and tools resolve. */
export const SERVICE_ID = 'remoteWorkspace'

export const name = 'remote-workspace'

/**
 * Optional peers are mounted through `ctx.inject([...], cb)` inside the provider; the
 * static inject list stays empty so a host without exec-host/environment still boots
 * this plugin instead of parking it as pending.
 */
export const inject: string[] = []

const DSH_HOME_ENV = 'DSH_HOME'

/** One remote listing may spend this long before the bridge answers `cancelled`. */
const SSH_RUN_TIMEOUT_MS = 15_000

/**
 * The harness home: `$DSH_HOME` when it names a path, else `~/.dsh`.
 * @param env - the process environment (injectable for tests).
 * @returns the absolute home directory.
 */
export function resolveDshHome(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env[DSH_HOME_ENV]
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()
  return join(homedir(), '.dsh')
}

/** The two host-service methods session binding needs; both are optional. */
interface ExecHostService {
  readonly selectionOf?: (session: unknown) => unknown
  readonly set?: (session: unknown, target: unknown) => Promise<unknown>
  /** The handles this Host offers: `{handle, displayName, local}` rows. */
  readonly hosts?: () => unknown
  /** alpha.1 exec-host registry listing: `ExecHostInfo` rows (`handle`, `displayName`). */
  readonly list?: () => unknown
}

interface AdmissionHost extends HookHost {
  readonly get?: (name: string) => unknown
  readonly inject?: (deps: readonly string[], callback: (scoped: Record<string, unknown>) => void) => unknown
  readonly effect?: (body: () => void | (() => void), label?: string) => unknown
  readonly logger?: { info?: (message: string) => void; warn?: (message: string) => void }
}

interface AdmissionWiring {
  readonly selectionOf: (id: string, snapshot: SessionBindingIndex) => unknown
  readonly select: (
    id: string,
    target: SessionBindingTarget,
  ) => Promise<{ readonly ok: boolean; readonly error?: string } | void>
}

/**
 * Wire session binding against whichever services this host actually has.
 *
 * The binding index is a SNAPSHOT refreshed on mount and whenever a session is
 * created: a workspace added a second ago is picked up by the next step, and a
 * stale index can never rename a session mid-turn.
 * @param ctx - the plugin context.
 */
export function attachAdmission(ctx: Context, registry: SessionRegistry = createSessionRegistry()): void {
  const host = ctx as unknown as AdmissionHost
  if (typeof host.inject !== 'function' || typeof host.on !== 'function') return

  /** Shared store/index/hook wiring; only the selection adapter differs by host generation. */
  const installAdmission = (wiring: AdmissionWiring): void => {
    const store = new BindingStore({ dshHome: resolveDshHome() })
    let snapshot: SessionBindingIndex = createSessionBindingIndex([])
    const refresh = async (): Promise<void> => {
      try {
        snapshot = createSessionBindingIndex(await store.list())
      } catch {
        // A damaged document is a status fact (`bindings/corrupt`); binding keeps the last good snapshot.
      }
    }
    void refresh()
    // This half's own tracker is a listener too, so it goes into the same disposal set
    // as the hooks: "disable leaves no listener" has to hold for the snapshot tracker
    // and not only for the two binding hooks.
    const owned: (() => void)[] = []
    const tracked = host.on('session/created', (session: unknown) => {
      // The OBJECT is what the Host's selectionOf/set take; keep it for both halves.
      registry.remember(session)
      void refresh()
    })
    if (typeof tracked === 'function') owned.push(tracked as () => void)
    const admission = createAdmission({
      match: (cwd) => snapshot.match(cwd),
      // The snapshot is the authority: a workspace removed a moment ago is gone here too.
      knownWorkspaceIds: () => snapshot.workspaceIds(),
      selectionOf: (id) => wiring.selectionOf(id, snapshot),
      select: wiring.select,
    })
    const hooks = attachSessionHooks(host, admission)
    // Cordis runs the effect body now and keeps the returned disposer: disabling this
    // row (or the whole plugin) drops both listeners instead of leaving them attached.
    if (typeof host.effect === 'function') {
      host.effect(() => () => {
        hooks.dispose()
        while (owned.length > 0) {
          const dispose = owned.pop()
          if (dispose === undefined) continue
          try {
            dispose()
          } catch {
            // Already unregistered: the rest of the set still runs.
          }
        }
      }, 'remote-workspace.session-hooks')
    }
  }

  // alpha.1 splits selection into execHostPolicy + execHosts; keep the old
  // toolExecHosts branch byte-for-byte in behaviour for rc.5 and earlier.
  let policy: unknown
  try {
    policy = host.get?.('execHostPolicy')
  } catch {
    policy = undefined
  }
  if (isPolicyService(policy)) {
    host.inject(['execHostPolicy', 'execHosts', 'agents', 'sessions'], (scoped) => {
      const activePolicy = scoped.execHostPolicy
      if (!isPolicyService(activePolicy)) {
        host.logger?.info?.('[remote-workspace] session binding off: this host has no execHostPolicy')
        return
      }
      const execHosts = (scoped.execHosts ?? scoped.toolExecHosts) as ExecHostService | undefined
      const agents = scoped.agents as { readonly get?: (id: string) => unknown } | undefined
      installAdmission({
        selectionOf: (id, snapshot) => {
          const session = registry.objectOf(id)
          if (session === undefined) return undefined
          let current: unknown
          try {
            current = activePolicy.currentHost(session)
          } catch {
            return undefined
          }
          if (normalizeCurrentHost(current) === undefined) return undefined
          const binding = snapshot.match(cwdOf(session))
          return binding === null ? undefined : { workspaceId: binding.id }
        },
        select: async (id, target) => {
          const session = registry.objectOf(id)
          if (session === undefined) {
            return { ok: false, error: 'this host has not published the session yet: bind it by opening the workspace again' }
          }
          let handle: string | null = null
          try {
            handle = execHostHandleOf(execHosts?.list?.() ?? [], target.host)
          } catch {
            handle = null
          }
          if (handle === null) {
            return { ok: false, error: `this host offers no execution host for ${target.host}` }
          }
          if (typeof target.root !== 'string' || target.root.trim() === '') {
            return { ok: false, error: `this workspace has no remote root for ${target.host}` }
          }
          const agent = agents?.get?.(id)
          if (agent === undefined) {
            return { ok: false, error: 'this host has not published the session agent yet: bind it by opening the workspace again' }
          }
          const selected: AllowedHost = { kind: 'exec-host', id: handle, cwd: target.root }
          try {
            activePolicy.setAllowedHosts(session, [selected])
            await activePolicy.setCurrentHost(agent, selected)
          } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
          }
          return { ok: true }
        },
      })
    })
    return
  }

  // One soft fibre per service pair: a host without exec-host stays bootable.
  host.inject(['toolExecHosts', 'sessions'], (scoped) => {
    const execHosts = (scoped.toolExecHosts ?? scoped.execHosts) as ExecHostService | undefined
    if (execHosts === undefined || typeof execHosts.set !== 'function') {
      host.logger?.info?.('[remote-workspace] session binding off: this host has no toolExecHosts.set')
      return
    }
    installAdmission({
      // Never hand the id where the Host's service expects the Session: the real
      // toolExecHosts throws on a string (findings 18). Unpublished means no selection.
      selectionOf: (id) => {
        const session = registry.objectOf(id)
        return session === undefined ? undefined : execHosts.selectionOf?.(session)
      },
      select: async (id, target) => {
        const session = registry.objectOf(id)
        if (session === undefined) {
          return { ok: false, error: 'this host has not published the session yet: bind it by opening the workspace again' }
        }
        // A binding stores the ssh ALIAS; set() takes the Host's execution-host HANDLE
        // (`ssh-<alias>`). Passing the alias threw `unknown host`, so every pre-step was
        // rejected and the turn ended blocked without running anything (findings 24).
        let handle: string | null = null
        try {
          handle = execHostHandleOf(execHosts.hosts?.(), target.host)
        } catch {
          handle = null
        }
        if (handle === null) {
          return { ok: false, error: `this host offers no execution host for ${target.host}` }
        }
        try {
          await execHosts.set?.(session, { host: handle, cwd: target.root })
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
        return { ok: true }
      },
    })
  })
}

/** The services the browser bridge leans on; every one is optional. */
interface BridgeHost extends ServiceProbe {
  readonly get?: (name: string) => unknown
  readonly inject?: (deps: readonly string[], callback: (scoped: Record<string, unknown>) => void) => unknown
  readonly effect?: (body: () => void | (() => void), label?: string) => unknown
  readonly logger?: { info?: (message: string) => void; warn?: (message: string) => void }
}

/**
 * Mount the browser bridge on the Host's own web server (`src/remote-routes.ts`).
 *
 * The route is registered softly: a Host without `webServer` keeps booting this plugin
 * and the client half prints 'bridge is not mounted' instead of showing an empty host
 * list that would read as a different fact. The host list and `create` are real; `browse`
 * answers `unavailable` until the files adapter lands with Phase 5 -- an honest wall, not
 * a silently empty directory.
 * @param ctx - the plugin context.
 */
export function attachRemoteApi(ctx: Context, registry: SessionRegistry = createSessionRegistry()): void {
  const host = ctx as unknown as BridgeHost
  if (typeof host.inject !== 'function') return
  host.inject(['webServer'], (scoped) => {
    const runner = createSshRunner()
    // One adapter per host name: the same ssh face lists, reads and saves, so a
    // directory the picker showed is a directory the editor can open.
    const adapterFor = (candidate: string): ReturnType<typeof createSshFilesAdapter> | null =>
      isUsableHost(candidate) ? createSshFilesAdapter(candidate, { runner, timeoutMs: SSH_RUN_TIMEOUT_MS }) : null
    // One git face per host name, built on the same ssh runner: the git read is read-only
    // and its repo path is bounded by the root the session's own selection names.
    const gitFor = (candidate: string): ReturnType<typeof createSshGitRead> | null =>
      isUsableHost(candidate) ? createSshGitRead(candidate, { runner, timeoutMs: SSH_RUN_TIMEOUT_MS }) : null
    const gitRead = async (
      request: { readonly sessionId: string; readonly repoPath: string; readonly signal?: AbortSignal },
      kind: 'status' | 'diff',
    ): Promise<unknown> => {
      const claim = claimOf(request.sessionId)
      if (claim === null) {
        return { ok: false, host: request.sessionId, code: 'not-bound', message: 'this session is not bound to a remote workspace' }
      }
      const git = gitFor(claim.host)
      if (git === null) {
        return { ok: false, host: claim.host, code: 'unknown-host', message: `\`${claim.host}\` is not a host this side may reach` }
      }
      // A worktree the root reports is readable too; a host that cannot list them simply
      // offers the root alone, and the read's own `outside-root` still refuses the rest.
      let worktrees: string[] = []
      try {
        worktrees = await git.worktrees(claim.root, request.signal === undefined ? {} : { signal: request.signal })
      } catch {
        worktrees = []
      }
      try {
        const read = { root: claim.root, worktrees, ...(request.signal === undefined ? {} : { signal: request.signal }) }
        const view = kind === 'status' ? await git.status(request.repoPath, read) : await git.diff(request.repoPath, read)
        return { ok: true, host: claim.host, ...(view as Record<string, unknown>) }
      } catch (error) {
        const raw = (error as { readonly code?: unknown }).code
        return {
          ok: false,
          host: claim.host,
          code: typeof raw === 'string' ? raw : 'unavailable',
          message: error instanceof Error ? error.message : String(error),
        }
      }
    }
    // The claim one session holds, read from the Host's OWN selection: a workspace a
    // user merely created is not a claim, and the page never chooses a root itself.
    const claimOf = (sessionId: string): { readonly host: string; readonly root: string } | null => {
      const session = registry.objectOf(sessionId)
      if (session === undefined) return null
      let selection: { host?: unknown; cwd?: unknown; root?: unknown } | null | undefined
      let policy: unknown
      try {
        policy = host.get?.('execHostPolicy')
      } catch {
        policy = undefined
      }
      if (isPolicyService(policy)) {
        try {
          const normalized = normalizeCurrentHost(policy.currentHost(session))
          if (normalized !== undefined) selection = normalized
        } catch {
          selection = undefined
        }
      }
      if (selection === undefined || selection === null) {
        const legacyServices = [host.get?.('toolExecHosts'), host.get?.('execHosts')]
        const service = legacyServices.find(
          (candidate): candidate is { selectionOf: (session: unknown) => unknown } =>
            candidate !== null && typeof candidate === 'object'
            && typeof (candidate as { selectionOf?: unknown }).selectionOf === 'function',
        )
        if (service === undefined) return null
        try {
          selection = service.selectionOf(session) as typeof selection
        } catch {
          return null
        }
      }
      const root = selection?.root ?? selection?.cwd
      if (selection == null || typeof selection.host !== 'string' || typeof root !== 'string') return null
      // The selection carries the Host's exec-host HANDLE (`ssh-wslremote`), not the ssh
      // alias (`wslremote`) that `ssh` and this package's adapters resolve (findings 22).
      // Every caller of a claim -- browse, read, write, git -- needs the alias, so the one
      // conversion sits here instead of in six adapters.
      const alias = sshAliasOf(selection.host)
      if (alias === null || root.trim() === '') return null
      return { host: alias, root }
    }
    // v0.2 R5 (B1): the plugin's own ssh terminal. Same fence as the launcher: the
    // session's cwd must be a placeholder under $DSH_HOME/remote-workspaces and the
    // claim's host is the destination; a local or unbound session never spawns.
    // Flatten `{ok:true,value}` into the envelope's value, and keep refusals as-is.
    const terminalResult = (reply: TerminalReply): unknown =>
      reply.ok ? { ok: true, ...reply.value } : reply
    const terminalHub = createTerminalHub({
      spawn: (target) => {
        const session = registry.objectOf(target.sessionId)
        const cwd = cwdOf(session) ?? ''
        const verdict = decideLauncher({ cwd, host: target.host }, {
          dshHome: resolveDshHome(),
          bindings: [{ id: '', host: target.host, root: target.root, placeholder: cwd }],
        })
        if (!verdict.ok) {
          const error = new Error(verdict.message) as Error & { code?: string }
          error.code = verdict.code
          throw error
        }
        return spawnTerminalChild(terminalSshArgv(verdict))
      },
    })
    if (typeof host.effect === 'function') {
      host.effect(() => () => terminalHub.dispose(), 'remote-workspace.terminal-hub')
    }
    const handle = registerRemoteRoutes(scoped.webServer as WebServerLike | undefined, {
      hosts: () => {
        const family = detectFamily(host).family
        // alpha.1 policy is in the chain but never lists hosts: take the first candidate
        // that really exposes listHosts()/list() so a policy row cannot shadow the registry.
        const candidates = [
          host.get?.('execHostPolicy'),
          host.get?.('execHosts'),
          host.get?.('toolExecHosts'),
          host.get?.('environment'),
        ]
        const service = candidates.find(
          (candidate): candidate is HostServiceLike =>
            candidate !== null && typeof candidate === 'object'
            && (typeof (candidate as HostServiceLike).listHosts === 'function'
              || typeof (candidate as HostServiceLike).list === 'function'),
        )
        // A cell that registers no host service still has an ~/.ssh/config; the picker reads
        // the aliases out of it rather than pretending the machine has no hosts (findings 14).
        return listHosts(service, family, { sshConfig: () => readSshConfig() }).hosts.map((entry) => entry.name)
      },
      // Phase 5: the files adapter is ours (findings §6 -- the Host has no file face).
      // It is built on the user's own ssh, so a host the picker offered is a host this
      // side can really list; an unusable name answers `unknown-host` instead of spawning.
      browse: async (request) =>
        browse(
          adapterFor,
          {
            host: request.host,
            ...(request.path === undefined ? {} : { path: request.path }),
            ...(request.signal === undefined ? {} : { signal: request.signal }),
          },
          { timeoutMs: SSH_RUN_TIMEOUT_MS },
        ),
      // The Session panel asks who owns ONE session. The Host's own selection answers:
      // a binding that was never selected is not a claim, so nothing is inferred.
      bindings: async (sessionId) => {
        const rows: unknown[] = []
        if (sessionId !== undefined) {
          const claim = claimOf(sessionId)
          if (claim !== null) rows.push({ sessionId, id: '', host: claim.host, root: claim.root })
        }
        return { sessions: rows }
      },
      // Read and save name the SESSION, never a root: the same claim the panel shows is
      // the one the file call is resolved under, so a page cannot reach outside it.
      read: async (request) => {
        const claim = claimOf(request.sessionId)
        if (claim === null) {
          return { ok: false, host: request.sessionId, code: 'not-bound', message: 'this session is not bound to a remote workspace' }
        }
        const adapter = adapterFor(claim.host)
        if (adapter === null) {
          return { ok: false, host: claim.host, code: 'unknown-host', message: `\`${claim.host}\` is not a host this side may reach` }
        }
        return readFile(adapter, {
          host: claim.host,
          root: claim.root,
          path: request.path,
          timeoutMs: SSH_RUN_TIMEOUT_MS,
          ...(request.signal === undefined ? {} : { signal: request.signal }),
        })
      },
      write: async (request) => {
        const claim = claimOf(request.sessionId)
        if (claim === null) {
          return { ok: false, host: request.sessionId, code: 'not-bound', message: 'this session is not bound to a remote workspace' }
        }
        const adapter = adapterFor(claim.host)
        if (adapter === null) {
          return { ok: false, host: claim.host, code: 'unknown-host', message: `\`${claim.host}\` is not a host this side may reach` }
        }
        return writeFile(adapter, {
          host: claim.host,
          root: claim.root,
          path: request.path,
          text: request.text,
          version: request.version,
          timeoutMs: SSH_RUN_TIMEOUT_MS,
          ...(request.signal === undefined ? {} : { signal: request.signal }),
        })
      },
      // A search names the SESSION too, so the same claim that bounded a read bounds the
      // tree it walks; the query never reaches a shell as text.
      search: async (request) => {
        const claim = claimOf(request.sessionId)
        if (claim === null) {
          return { ok: false, host: request.sessionId, code: 'not-bound', message: 'this session is not bound to a remote workspace' }
        }
        const adapter = adapterFor(claim.host)
        if (adapter === null) {
          return { ok: false, host: claim.host, code: 'unknown-host', message: `\`${claim.host}\` is not a host this side may reach` }
        }
        return searchFiles(adapter, {
          host: claim.host,
          root: claim.root,
          path: request.path,
          query: request.query,
          ...(request.limit === undefined ? {} : { limit: request.limit }),
          timeoutMs: SSH_RUN_TIMEOUT_MS,
          ...(request.signal === undefined ? {} : { signal: request.signal }),
        })
      },
      // Git is read-only, and the repo path must sit inside the claim's root or one of
      // its worktrees; a path outside them is the git read's own `outside-root` refusal.
      gitStatus: async (request) => gitRead(request, 'status'),
      gitDiff: async (request) => gitRead(request, 'diff'),
      terminalOpen: async ({ sessionId }) => {
        const claim = claimOf(sessionId)
        if (claim === null) return { ok: false, code: 'not-bound', message: 'this session is not bound to a remote workspace' }
        return terminalResult(terminalHub.open({ sessionId, host: claim.host, root: claim.root }))
      },
      terminalPoll: async ({ sessionId, id, cursor, waitMs }) => {
        const claim = claimOf(sessionId)
        if (claim === null) return { ok: false, code: 'not-bound', message: 'this session is not bound to a remote workspace' }
        return terminalResult(await terminalHub.poll(sessionId, id, cursor, waitMs))
      },
      terminalInput: async ({ sessionId, id, data }) => {
        const claim = claimOf(sessionId)
        if (claim === null) return { ok: false, code: 'not-bound', message: 'this session is not bound to a remote workspace' }
        return terminalResult(terminalHub.input(sessionId, id, data))
      },
      terminalClose: async ({ sessionId, id }) => terminalResult(terminalHub.close(sessionId, id)),
      create: async (input) => {
        const workspaces = createWorkspaces({
          dshHome: resolveDshHome(),
          registry: (host.get?.('workspaceRegistry') ?? null) as WorkspaceRegistryLike | null,
        })
        const outcome = await workspaces.create(input)
        return {
          id: outcome.binding.id,
          host: outcome.binding.host,
          root: outcome.binding.root,
          created: outcome.created,
          // The path the owner's directory flow adopts: the local placeholder this
          // Host registered as a Workspace, never the remote root (a POSIX root is
          // not a fully qualified path on a Windows Host).
          placeholder: outcome.binding.placeholder,
        }
      },
    })
    if (handle === null) {
      host.logger?.info?.('[remote-workspace] browser bridge off: this host has no webServer.register')
      return
    }
    // Cordis keeps the returned disposer: disabling the row unregisters the route.
    if (typeof host.effect === 'function') {
      host.effect(() => () => handle.dispose(), 'remote-workspace.remote-routes')
    }
  })
}
export function apply(ctx: Context): void {
  // The mount decision is a value, not an exception: an unsupported family is a
  // reported fact, and the host keeps running.
  const result = mountProvider(ctx as unknown as MountContext)
  const detail = result.reason ? `, reason=${result.reason}` : ''
  const message = `[remote-workspace] ${result.mounted ? 'provider mounted' : 'no provider'} (family=${result.family}${detail})`
  ctx.logger?.info?.(message)
  // One registry per mount: the admission tracker fills it with the Host's Session
  // objects and the browser bridge reads the same objects back by the id a page sent.
  const registry = createSessionRegistry()
  // Registered outside the mount: a host with a family but no exec-host service
  // still gets an honest log line instead of a silently local session.
  attachAdmission(ctx, registry)
  // The browser half needs a transport as much as the tools need a seam: same soft rule.
  attachRemoteApi(ctx, registry)
}
