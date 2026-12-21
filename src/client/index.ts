/**
 * dsh-remote-workspace -- browser half.
 *
 * Phase 3 entry surface: this package occupies the two directory-flow holes, so the
 * sidebar and the workspace picker gain an "Add workspace" flow that starts at a host
 * choice. The occupant lists the Host's SSH hosts and never preselects one; the directory
 * step and the create submission arrive with the next tasks and reuse this same occupant.
 *
 * Registration rules worth naming:
 *
 *   1. `slots` is a hard dependency (a client without the slot registry has no holes to
 *      fill); `remote` is soft -- it is read through `ctx.get` at call time. A Host that
 *      never mounts that namespace is reached through the HTTP bridge instead
 *      (`src/client/bridge.ts`), and a Host with neither gets an in-page error rather
 *      than a crash.
 *   2. Both registrations are installed inside one nested `slots.inject` chain, so a hole
 *      declared later still receives the occupant and a half-installed set rolls back.
 *   3. The rank is the plan's -100: the flow is an entry surface and must not shadow a
 *      higher-priority occupant that a Host profile may have composed into the same cell.
 */
import { createElement } from 'react'
import { createHttpFace, type BridgeFace } from './bridge.ts'
import { COPY, RemoteWorkspaceDirectoryFlow, type FlowCopy, type HostFace } from './directory-flow.tsx'
import { FLOW_PRIORITY, FLOW_SLOTS, SLOT_ID, registrationPlan } from './flow-model.ts'
import { DEFAULT_LABEL } from './panel-model.ts'
import { RemoteWorkspaceSection } from './panel-section.tsx'
import { BindingCache, FILE_TAB_ID, fileTabDefinition, type BindingsOf } from './file-tab-model.ts'
import { RemoteFileTab } from './file-tab.tsx'

export const PACKAGE_NAME = '@drscrewdriver/dsh-remote-workspace'

/** The two child seats this entry occupies beside the two flow cells. */
const PANEL_SECTION = 'conversation.session.panel.section'
const FILE_TAB_TAB = 'sidebar.right.pane.tab'

/**
 * What the install did, as a value a page or an e2e can read: which holes were filled,
 * and -- when the Host refused one -- the sentence it refused with. A plugin that cannot
 * register must say so; a silently empty hole reads as 'the Host has no such surface'.
 */
export interface InstallReport {
  readonly installed: boolean
  readonly slots: readonly string[]
  readonly error?: string
}

const REPORT_KEY = '__DSH_REMOTE_WORKSPACE__'

function report(next: InstallReport): void {
  (globalThis as Record<string, unknown>)[REPORT_KEY] = next
}

export { SLOT_ID }

/** Required client service: the hole registry. */
export const inject = ['slots']

/** The parts of a client context this half touches; structurally typed, never imported as a value. */
interface ClientContext {
  readonly slots?: SlotsService
  readonly get?: (name: string) => unknown
  readonly effect?: (body: () => void | (() => void), label?: string) => unknown
}

/** Registration options a list slot reads besides the name: its id, label and order. */
interface SectionOptions {
  readonly name: string
  /** Keyed seats dispatch on this; list slots name their id instead. */
  readonly key?: string
  readonly id?: string
  readonly order?: number
  readonly label?: string
  readonly priority?: number
  readonly inject?: () => unknown
}

interface SlotsService {
  inject: (name: string, factory: () => unknown) => unknown
  register: (options: SectionOptions, component: unknown) => unknown
}

/** The host's tab-type registry, reached through the optional `sidebarRightTabs` service. */
interface TabRegistryLike {
  register?: (definition: unknown) => unknown
}

/** The namespace the Host half mounts; its absence is a fact the page reports. */
interface HostNamespace { readonly listHosts?: () => Promise<unknown> }

/**
 * Install the directory-flow occupant.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  const slots = ctx.slots
  if (slots === undefined) return
  const face = hostFace(ctx)
  // Routing asks one SYNCHRONOUS question per click and the Host answers binding rows
  // asynchronously, so what a mounted panel or an opened tab has already been told is the
  // table a click consults. An empty table claims nothing, and the address then falls back
  // to the built-in viewer -- the honest direction for a page that does not know yet.
  const cache = new BindingCache()
  const bindingsOf: BindingsOf = () => cache.table()
  const note = (rows: unknown): void => { cache.note(rows) }
  const injected = (): { face: HostFace; copy: FlowCopy } => ({ face, copy: copyFor(ctx) })
  const plan = registrationPlan()
  // The injected chain is itself a disposer: yielding each `register` result keeps the
  // two cells in that chain, so disposing the effect empties BOTH holes instead of
  // leaving an occupant behind that would keep rendering for a plugin that is gone.
  const install = (): unknown => slots.inject(plan[0].name, () => slots.inject(plan[1].name, function* () {
    try {
    for (const cell of plan) {
      yield slots.register(
        { name: cell.name, priority: cell.priority, inject: injected },
        RemoteWorkspaceDirectoryFlow,
      )
    }
    // The Session panel section rides the same injected chain: disposing it empties the
    // section too, so a disabled plugin leaves no half a panel behind.
    // A child hole is declared by its parent's `children` table, so it is only reachable
    // through its own `inject`: a bare `register` of a child name throws
    // `slot "..." is not declared`. Wrapping keeps the same disposal guarantee.
    yield slots.inject(PANEL_SECTION, () => slots.register(
      {
        name: PANEL_SECTION,
        id: 'remote-workspace',
        order: 60,
        label: DEFAULT_LABEL,
        priority: -100,
        inject: () => ({
          bindings: face.bindings,
          browse: face.browse,
          read: face.read,
          write: face.write,
          gitStatus: face.gitStatus,
          gitDiff: face.gitDiff,
          note,
          terminalOpen: face.terminalOpen,
          terminalPoll: face.terminalPoll,
          terminalInput: face.terminalInput,
          terminalClose: face.terminalClose,
        }),
      },
      RemoteWorkspaceSection,
    ))
    // The file-link tab: a `dsh-resource://file/session/…` address whose Session this page
    // holds a binding for opens HERE, reading the far side, instead of in the built-in
    // viewer that would resolve it against a local placeholder.
    yield slots.inject(FILE_TAB_TAB, () => slots.register(
      {
        name: FILE_TAB_TAB,
        key: FILE_TAB_ID,
        inject: () => ({ address: undefined, bindings: face.bindings, read: face.read, note }),
      },
      RemoteFileTab,
    ))
    report({ installed: true, slots: [...plan.map(cell => cell.name), PANEL_SECTION, FILE_TAB_TAB] })
    } catch (error) {
    // A registration that throws takes the whole chain down and leaves the holes empty.
    // Recording it is the difference between 'the Host says nothing' and 'the plugin
    // refused', which is what a page or an e2e needs to tell apart.
    report({ installed: false, slots: [], error: String(error) })
    throw error
    }
  }))
  // The tab TYPE registers on the host's own registry (a soft dependency: a client without
  // one still gets the flow and the panel, just no file tab).
  const installType = (): (() => void) => {
    const registry = ctx.get?.('sidebarRightTabs') as TabRegistryLike | undefined
    if (registry === undefined || typeof registry.register !== 'function') return () => {}
    const dispose = registry.register(fileTabDefinition(bindingsOf))
    return typeof dispose === 'function' ? (dispose as () => void) : () => {}
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => {
      const dispose = install()
      const disposeType = installType()
      return () => {
        if (typeof dispose === 'function') (dispose as () => void)()
        disposeType()
      }
    }, 'remote-workspace.directory-flow')
  } else {
    install()
    installType()
  }
}

/**
 * The Host face. Two transports, tried in order: the mounted namespace (a Host that
 * composes it) and this package's own HTTP route (every other Host). Both are resolved at
 * call time, so a namespace that arrives after this row still wins. A Host with neither
 * rejects with a sentence the page prints, never with an empty list that would read as
 * 'no hosts'.
 */
function hostFace(ctx: ClientContext): HostFace {
  return {
    listHosts: async () => {
      const namespace = hostNamespace(ctx)
      if (namespace?.listHosts !== undefined) return namespace.listHosts()
      return bridgeFace().listHosts()
    },
    browse: async (host, path) => bridgeFace().browse(host, path),
    create: async (input) => bridgeFace().create(input),
    // The Session panel asks the Host who owns ONE session. This face used to omit it, so
    // `ask` was undefined at runtime and the section never asked anything: it rendered a
    // heading and no rows on a bound session (findings 22). The bridge has always had the
    // op; the face the component is handed must carry it.
    bindings: async (sessionId) => bridgeFace().bindings(sessionId),
    read: async (sessionId, path) => {
      const bridge = bridgeFace()
      // A bridge built by an older client half lists without an editor: the section then
      // shows the listing and no save, which is a fact rather than a silent failure.
      if (typeof bridge.read !== 'function') return null
      return bridge.read(sessionId, path)
    },
    write: async (sessionId, path, text, version) => {
      const bridge = bridgeFace()
      if (typeof bridge.write !== 'function') throw Object.assign(new Error('this page cannot save a remote file'), { code: 'bridge/unavailable' })
      return bridge.write(sessionId, path, text, version)
    },
    gitStatus: async (sessionId, repoPath) => {
      const bridge = bridgeFace()
      if (typeof bridge.gitStatus !== 'function') throw Object.assign(new Error('this page cannot read git'), { code: 'bridge/unavailable' })
      return bridge.gitStatus(sessionId, repoPath)
    },
    gitDiff: async (sessionId, repoPath) => {
      const bridge = bridgeFace()
      if (typeof bridge.gitDiff !== 'function') throw Object.assign(new Error('this page cannot read git'), { code: 'bridge/unavailable' })
      return bridge.gitDiff(sessionId, repoPath)
    },
    terminalOpen: async (sessionId) => {
      const bridge = bridgeFace()
      if (typeof bridge.terminalOpen !== 'function') throw Object.assign(new Error('this page cannot open a remote terminal'), { code: 'bridge/unavailable' })
      return bridge.terminalOpen(sessionId)
    },
    terminalPoll: async (sessionId, id, cursor, waitMs) => {
      const bridge = bridgeFace()
      if (typeof bridge.terminalPoll !== 'function') throw Object.assign(new Error('this page cannot read a remote terminal'), { code: 'bridge/unavailable' })
      return bridge.terminalPoll(sessionId, id, cursor, waitMs)
    },
    terminalInput: async (sessionId, id, data) => {
      const bridge = bridgeFace()
      if (typeof bridge.terminalInput !== 'function') throw Object.assign(new Error('this page cannot write to a remote terminal'), { code: 'bridge/unavailable' })
      return bridge.terminalInput(sessionId, id, data)
    },
    terminalClose: async (sessionId, id) => {
      const bridge = bridgeFace()
      if (typeof bridge.terminalClose !== 'function') return null
      return bridge.terminalClose(sessionId, id)
    },
  }
}

/** The HTTP face the Host's route answers; built per call so no cache outlives a Host. */
function bridgeFace(): BridgeFace {
  return createHttpFace()
}

/** The mounted host namespace, or undefined when this Host has none. */
function hostNamespace(ctx: ClientContext): HostNamespace | undefined {
  const remote = ctx.get?.('remote') as { readonly remoteWorkspace?: HostNamespace } | undefined
  if (remote?.remoteWorkspace !== undefined) return remote.remoteWorkspace
  const direct = ctx.get?.(SLOT_ID) as HostNamespace | undefined
  return direct !== undefined && typeof direct === 'object' ? direct : undefined
}

/** Copy for the Host's language; a Host that names none gets English. */
function copyFor(ctx: ClientContext): FlowCopy {
  const locale = ctx.get?.('locale') as { readonly language?: string } | undefined
  const language = locale?.language ?? (typeof navigator === 'undefined' ? '' : navigator.language)
  return language.toLowerCase().startsWith('zh') ? COPY.zh : COPY.en
}

/** Kept for the loader: a row that exports nothing would be dropped as inert. */
export const clientEntry = { PACKAGE_NAME, FLOW_SLOTS } as const
