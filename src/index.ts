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
import { detectFamily, type ServiceProbe } from './compat/family.ts'
import { mountProvider, type MountContext } from './compat/mount.ts'
import { listHosts, type HostServiceLike } from './hosts.ts'
import { registerRemoteRoutes, type WebServerLike } from './remote-routes.ts'
import { createAdmission } from './session-admission.ts'
import { createSessionBindingIndex, type SessionBindingIndex } from './session-binding.ts'
import { createSshFilesAdapter } from './ssh-files.ts'
import { createSshRunner, isUsableHost } from './transport.ts'
import { attachSessionHooks, sessionIdOf, type HookHost } from './session-hooks.ts'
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
}

interface AdmissionHost extends HookHost {
  readonly inject?: (deps: readonly string[], callback: (scoped: Record<string, unknown>) => void) => unknown
  readonly effect?: (body: () => void | (() => void), label?: string) => unknown
  readonly logger?: { info?: (message: string) => void; warn?: (message: string) => void }
}

/**
 * Wire session binding against whichever services this host actually has.
 *
 * The binding index is a SNAPSHOT refreshed on mount and whenever a session is
 * created: a workspace added a second ago is picked up by the next step, and a
 * stale index can never rename a session mid-turn.
 * @param ctx - the plugin context.
 */
export function attachAdmission(ctx: Context): void {
  const host = ctx as unknown as AdmissionHost
  if (typeof host.inject !== 'function' || typeof host.on !== 'function') return
  // One soft fibre per service pair: a host without exec-host stays bootable.
  host.inject(['toolExecHosts', 'sessions'], (scoped) => {
    const execHosts = (scoped.toolExecHosts ?? scoped.execHosts) as ExecHostService | undefined
    if (execHosts === undefined || typeof execHosts.set !== 'function') {
      host.logger?.info?.('[remote-workspace] session binding off: this host has no toolExecHosts.set')
      return
    }
    const store = new BindingStore({ dshHome: resolveDshHome() })
    const sessionById = new Map<string, unknown>()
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
      const id = sessionIdOf(session)
      if (id !== null) sessionById.set(id, session)
      void refresh()
    })
    if (typeof tracked === 'function') owned.push(tracked as () => void)
    const admission = createAdmission({
      match: (cwd) => snapshot.match(cwd),
      // The snapshot is the authority: a workspace removed a moment ago is gone here too.
      knownWorkspaceIds: () => snapshot.workspaceIds(),
      selectionOf: (id) => execHosts.selectionOf?.(sessionById.get(id) ?? id),
      select: async (id, target) => {
        const session = sessionById.get(id)
        if (session === undefined) {
          return { ok: false, error: 'this host has not published the session yet: bind it by opening the workspace again' }
        }
        try {
          await execHosts.set?.(session, { host: target.host, cwd: target.root })
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
        return { ok: true }
      },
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
export function attachRemoteApi(ctx: Context): void {
  const host = ctx as unknown as BridgeHost
  if (typeof host.inject !== 'function') return
  host.inject(['webServer'], (scoped) => {
    const runner = createSshRunner()
    const handle = registerRemoteRoutes(scoped.webServer as WebServerLike | undefined, {
      hosts: () => {
        const family = detectFamily(host).family
        const service = (host.get?.('toolExecHosts') ?? host.get?.('execHosts') ?? host.get?.('environment')) as HostServiceLike | undefined
        return listHosts(service, family).hosts.map((entry) => entry.name)
      },
      // Phase 5: the files adapter is ours (findings §6 -- the Host has no file face).
      // It is built on the user's own ssh, so a host the picker offered is a host this
      // side can really list; an unusable name answers `unknown-host` instead of spawning.
      browse: async (request) =>
        browse(
          (candidate) => (isUsableHost(candidate) ? createSshFilesAdapter(candidate, { runner, timeoutMs: SSH_RUN_TIMEOUT_MS }) : null),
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
        const service = (host.get?.('toolExecHosts') ?? host.get?.('execHosts')) as
          | { readonly selectionOf?: (session: unknown) => unknown }
          | undefined
        const rows: unknown[] = []
        if (sessionId !== undefined && typeof service?.selectionOf === 'function') {
          const selection = service.selectionOf(sessionId) as { host?: unknown; cwd?: unknown; root?: unknown } | null | undefined
          const root = selection?.root ?? selection?.cwd
          if (selection != null && typeof selection.host === 'string' && typeof root === 'string') {
            rows.push({ sessionId, id: '', host: selection.host, root })
          }
        }
        return { sessions: rows }
      },
      create: async (input) => {
        const workspaces = createWorkspaces({
          dshHome: resolveDshHome(),
          registry: (host.get?.('workspaceRegistry') ?? null) as WorkspaceRegistryLike | null,
        })
        const outcome = await workspaces.create(input)
        return { id: outcome.binding.id, host: outcome.binding.host, root: outcome.binding.root, created: outcome.created }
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
  // Registered outside the mount: a host with a family but no exec-host service
  // still gets an honest log line instead of a silently local session.
  attachAdmission(ctx)
  // The browser half needs a transport as much as the tools need a seam: same soft rule.
  attachRemoteApi(ctx)
}
