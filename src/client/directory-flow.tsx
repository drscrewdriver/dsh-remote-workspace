/**
 * client/directory-flow.tsx -- the host page and the directory page of Add-workspace.
 *
 * The occupant of the two directory-flow holes renders nothing while the hole is closed,
 * lists the Host's SSH hosts while it is open, refuses to preselect one, and once a host is
 * chosen it walks that host's directories. All the decisions are taken in `flow-model.ts`
 * (which host) and `dir-model.ts` (which directory); this file is the surface that shows them.
 *
 * The page owns its requests, not the owner's: a reply that arrives after the hole was
 * withdrawn, or after a refresh superseded it, is dropped by generation token -- a late
 * listing must never repaint a closed dialog or overwrite a newer reply. A typed path is
 * debounced by `DEBOUNCE_MS`, so a keystroke costs nothing and a pause costs one listing.
 */
import { createElement, useCallback, useEffect, useRef, useState } from 'react'
import {
  CLOSED,
  chooseHost,
  errorView,
  hostsView,
  loadingView,
  openView,
  type FlowView,
} from './flow-model.ts'
import { COMMIT_IDLE, WorkspaceCommits, placeholderPathOf, type CommitView } from './create-model.ts'
import {
  DEBOUNCE_MS,
  DIR_IDLE,
  Generation,
  RemoteDirCache,
  TypeAhead,
  breadcrumbs,
  chooseDir,
  dirErrorView,
  entriesView,
  isSafeDirName,
  listingOf,
  normalizeRemotePath,
  parentOf,
  type DirView,
} from './dir-model.ts'

/** The owner conversation the directory-flow hole hands its occupant. */
export interface DirectoryFlowOwnerProps {
  readonly open: boolean
  readonly busy: boolean
  readonly onPicked: (path: string) => void
  readonly onCancel: () => void
  readonly onError: (message: string) => void
}

/**
 * The Host calls the page needs; bound in apply(), faked in tests. `browse` and `mkdir` are
 * optional: a Host that cannot walk its filesystem gets an honest note, never an empty list.
 */
export interface HostFace {
  /** The hosts the Host offers, in its own order. Never local, never preselected. */
  readonly listHosts: () => Promise<unknown>
  /** List a directory; omitting `path` asks for the Host's home. */
  readonly browse?: (host: string, path?: string) => Promise<unknown>
  /** Create one directory under `path`, named `name`. */
  readonly mkdir?: (host: string, path: string, name: string) => Promise<unknown>
  /**
   * Create the workspace the page has picked. Optional for the same reason as the rest:
   * a Host that cannot register workspaces gets an honest note, never a silent no-op.
   */
  readonly create?: (input: { host: string; root: string; title?: string }) => Promise<unknown>
  /** The claim one session holds; the Session panel section reads only this. */
  readonly bindings?: (sessionId?: string) => Promise<unknown>
  /** Read-only git status for a repo path the session's root owns; absent means no Changes. */
  readonly gitStatus?: (sessionId: string, repoPath: string) => Promise<unknown>
  /** Read-only git diff for one path under that root. */
  readonly gitDiff?: (sessionId: string, repoPath: string) => Promise<unknown>
  /** Read one bound file; absent leaves the panel a listing and no editor. */
  readonly read?: (sessionId: string, path: string) => Promise<unknown>
  /** Save it under the version that was read. */
  readonly write?: (sessionId: string, path: string, text: string, version: string) => Promise<unknown>
  /** Search one bound directory; the query is data, never a command. */
  readonly search?: (sessionId: string, path: string, query: string, limit?: number) => Promise<unknown>
  /** v0.2 R5 (B1): the plugin's own fenced ssh terminal channel. */
  readonly terminalOpen?: (sessionId: string) => Promise<unknown>
  readonly terminalPoll?: (sessionId: string, id: string, cursor: number, waitMs?: number) => Promise<unknown>
  readonly terminalInput?: (sessionId: string, id: string, data: string) => Promise<unknown>
  readonly terminalClose?: (sessionId: string, id: string) => Promise<unknown>
}

/** The page's copy, one dictionary per rendering. */
export interface FlowCopy {
  readonly title: string
  readonly hint: string
  readonly loading: string
  readonly empty: string
  readonly retry: string
  readonly cancel: string
  readonly chosen: string
  readonly failed: string
  readonly up: string
  readonly typedPath: string
  readonly directory: string
  readonly listing: string
  readonly useThis: string
  readonly chosenDir: string
  readonly newDir: string
  readonly create: string
  readonly noBrowse: string
  readonly commit: string
  readonly committing: string
  readonly created: string
  readonly noCreate: string
  readonly nameLabel: string
  readonly namePlaceholder: string
}

/** zh/en copy. The plugin ships both; the Host's own language decides. */
export const COPY: Readonly<Record<'zh' | 'en', FlowCopy>> = {
  zh: {
    title: '添加远端工作区',
    hint: '选择一台主机（不会自动选中）',
    loading: '正在读取主机…',
    empty: '这台 Host 没有可用的远端主机。',
    retry: '重试',
    cancel: '取消',
    chosen: '已选主机',
    failed: '读取主机失败',
    up: '上一级',
    typedPath: '输入路径',
    directory: '目录',
    listing: '正在读取目录…',
    useThis: '用这个目录',
    chosenDir: '已选目录',
    newDir: '新目录名',
    create: '新建目录',
    noBrowse: '这台 Host 没有开放目录浏览。',
    commit: '创建工作区',
    committing: '正在创建工作区…',
    created: '已创建工作区',
    noCreate: '这台 Host 没有开放工作区创建。',
    nameLabel: '工作区名称',
    namePlaceholder: '工作区名称（留空则用目录名）',
  },
  en: {
    title: 'Add a remote workspace',
    hint: 'Choose a host (nothing is preselected)',
    loading: 'Reading hosts…',
    empty: 'This Host offers no remote hosts.',
    retry: 'Retry',
    cancel: 'Cancel',
    chosen: 'Chosen host',
    failed: 'Host listing failed',
    up: 'Up one level',
    typedPath: 'Type a path',
    directory: 'Directory',
    listing: 'Reading directory…',
    useThis: 'Use this folder',
    chosenDir: 'Chosen folder',
    newDir: 'New folder name',
    create: 'Create folder',
    noBrowse: 'This Host does not expose directory browsing.',
    commit: 'Create workspace',
    committing: 'Creating the workspace…',
    created: 'Workspace created',
    noCreate: 'This Host does not expose workspace creation.',
    nameLabel: 'Workspace name',
    namePlaceholder: 'Workspace name (blank: folder name)',
  },
}

/**
 * Flow occupant: the host page while the hole is open, then the directory page once a host
 * is chosen.
 * @param props - owner conversation plus the bound Host face and copy.
 * @returns the page element, or null while closed.
 */
/**
 * Inline styles, not a CSS file: the client bundle ships one CJS closure and the Host
 * injects no stylesheet of ours. Fixed + high z-index escapes the sidebar header's clip.
 */
const FLOW_OVERLAY_STYLE = {
  position: 'fixed' as const,
  left: '50%',
  top: '50%',
  transform: 'translate(-50%, -50%)',
  zIndex: 2147483000,
  display: 'flex',
  flexDirection: 'column' as const,
  gap: '8px',
  minWidth: '320px',
  maxWidth: 'min(640px, calc(100vw - 32px))',
  maxHeight: 'calc(100vh - 48px)',
  overflow: 'auto' as const,
  padding: '16px 20px',
  background: '#ffffff',
  color: '#1f2328',
  border: '1px solid #d0d7de',
  borderRadius: '10px',
  boxShadow: '0 12px 40px rgba(0, 0, 0, 0.25)',
}

export function RemoteWorkspaceDirectoryFlow(props: DirectoryFlowOwnerProps & { face: HostFace; copy: FlowCopy }) {
  const [view, setView] = useState<FlowView>(CLOSED)
  const [dir, setDir] = useState<DirView>(DIR_IDLE)
  const [typed, setTyped] = useState('')
  const [newName, setNewName] = useState('')
  const [name, setName] = useState('')
  const [commit, setCommit] = useState<CommitView>(COMMIT_IDLE)
  const commits = useRef(new WorkspaceCommits())
  const generation = useRef(0)
  const dirGeneration = useRef(new Generation())
  const cache = useRef(new RemoteDirCache())
  const ahead = useRef(new TypeAhead())
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const copy = props.copy

  const clearTimer = useCallback(() => {
    if (timer.current !== null) { clearTimeout(timer.current); timer.current = null }
  }, [])

  const load = useCallback(() => {
    const mine = ++generation.current
    setView(previous => loadingView(openView(true, previous)))
    props.face.listHosts()
      .then((raw) => { if (mine === generation.current) setView(previous => hostsView(raw, previous)) })
      .catch((error: unknown) => {
        if (mine !== generation.current) return
        setView(errorView(messageOf(error)))
      })
  }, [props.face])

  const listDir = useCallback((host: string, requested: string, fresh = false) => {
    const token = dirGeneration.current.next()
    const path = normalizeRemotePath(requested) ?? ''
    setDir(previous => ({ phase: 'loading', host, path, entries: previous.path === path ? previous.entries : [], chosen: previous.chosen, message: null }))
    if (props.face.browse === undefined) {
      setDir(dirErrorView(host, path, copy.noBrowse))
      return
    }
    if (!fresh) {
      const hit = cache.current.get(host, path)
      if (hit !== null) { setDir(entriesView(hit, host, path)); return }
    }
    props.face.browse(host, path.length > 0 ? path : undefined)
      .then((raw) => {
        if (!dirGeneration.current.current(token)) return
        const next = listingOf(raw, host, path)
        cache.current.set(host, next.path, next.entries)
        setDir(next)
      })
      .catch((error: unknown) => {
        if (!dirGeneration.current.current(token)) return
        setDir(dirErrorView(host, path, messageOf(error)))
      })
  }, [props.face, copy.noBrowse])

  useEffect(() => {
    if (!props.open) {
      generation.current += 1
      dirGeneration.current.bump()
      ahead.current.cancel()
      setView(openView(false, CLOSED))
      setDir(DIR_IDLE)
      setTyped('')
      setNewName('')
      setName('')
      commits.current.reset()
      setCommit(COMMIT_IDLE)
      return
    }
    setView(previous => openView(true, previous))
    load()
  }, [props.open, load])

  useEffect(() => {
    clearTimer()
    if (!props.open || view.phase !== 'ready' || view.chosen === null) { setDir(DIR_IDLE); return }
    listDir(view.chosen, '')
  }, [props.open, view.phase, view.chosen, listDir, clearTimer])

  useEffect(() => clearTimer, [clearTimer])

  if (!props.open) return null
  const retryable = view.phase === 'error'
  const host = view.chosen
  const up = dir.path.length > 0 ? parentOf(dir.path) : null

  const onType = (value: string) => {
    setTyped(value)
    clearTimer()
    ahead.current.input(value, Date.now())
    timer.current = setTimeout(() => {
      const due = ahead.current.due(Date.now())
      if (due === null || host === null) return
      const path = normalizeRemotePath(due)
      if (path === null) return
      listDir(host, path)
    }, DEBOUNCE_MS)
  }

  const onCreate = () => {
    if (host === null || props.face.mkdir === undefined || !isSafeDirName(newName)) return
    const parent = dir.path
    props.face.mkdir(host, parent, newName)
      .then(() => {
        cache.current.invalidate(host, parent)
        setNewName('')
        listDir(host, parent, true)
      })
      .catch((error: unknown) => setDir(dirErrorView(host, parent, messageOf(error))))
  }

  const onCommit = () => {
    if (host === null || dir.chosen === null) return
    const started = commits.current.begin(host, dir.chosen)
    if (started === null) return
    setCommit(started.view)
    const create = props.face.create
    if (create === undefined) {
      setCommit(commits.current.settle(started.key, { ok: false, message: copy.noCreate }).view)
      return
    }
    const title = name.trim()
    create({ host, root: started.view.root, ...(title === '' ? {} : { title }) })
      .then((raw) => {
        const settled = commits.current.settle(started.key, { ok: true, id: idOf(raw) })
        setCommit(settled.view)
        // The owner adopts a LOCAL path: the placeholder this Host registered as a
        // Workspace. Handing it the remote root fails on a Windows Host with
        // `workspace/invalid-path` (a POSIX root is not fully qualified there).
        const adopted = placeholderPathOf(raw)
        if (settled.refresh && adopted !== null) props.onPicked(adopted)
      })
      .catch((error: unknown) => setCommit(commits.current.settle(started.key, { ok: false, message: messageOf(error) }).view))
  }

  return createElement(
    'div',
    {
      // The Host mounts this hole inline inside the sidebar's section header (overflow hidden,
      // ~36px tall), so an unstyled dialog is clipped to a strip and a real mouse click lands
      // on the rows behind it -- a person could not press any of its buttons (findings 18).
      // A fixed overlay of our own lifts it out of that clip so hit testing reaches us.
      style: FLOW_OVERLAY_STYLE,
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': copy.title,
      'data-flow': 'remote-workspace',
      'data-phase': view.phase,
      'data-chosen-host': view.chosen ?? '',
      'data-dir-phase': dir.phase,
      'data-dir-path': dir.path,
      'data-commit-phase': commit.phase,
    },
    createElement('h2', { key: 'title' }, copy.title),
    createElement('p', { key: 'hint' }, copy.hint),
    view.phase === 'loading' && createElement('p', { key: 'loading', role: 'status' }, copy.loading),
    view.phase === 'empty' && createElement('p', { key: 'empty', role: 'status' }, copy.empty),
    view.phase === 'error' && createElement(
      'p',
      { key: 'error', role: 'alert' },
      `${copy.failed}: ${view.message ?? ''}`,
    ),
    createElement(
      'ul',
      { key: 'hosts', 'data-role': 'hosts' },
      view.hosts.map(row => createElement(
        'li',
        { key: row.id },
        createElement(
          'button',
          {
            type: 'button',
            onClick: () => setView(previous => chooseHost(previous, row.id)),
            'aria-pressed': view.chosen === row.id,
            disabled: props.busy,
          },
          row.label,
        ),
      )),
    ),
    view.chosen !== null && createElement(
      'p',
      { key: 'chosen', 'data-role': 'chosen' },
      `${copy.chosen}: ${view.hosts.find(row => row.id === view.chosen)?.label ?? view.chosen}`,
    ),
    host !== null && createElement(
      'section',
      { key: 'directory', 'data-role': 'directory', 'aria-label': copy.directory },
      createElement(
        'nav',
        { key: 'breadcrumbs', 'data-role': 'breadcrumbs' },
        breadcrumbs(dir.path).map(crumb => createElement(
          'button',
          { key: crumb.path, type: 'button', onClick: () => listDir(host, crumb.path) },
          crumb.label,
        )),
      ),
      createElement(
        'button',
        { key: 'up', type: 'button', disabled: up === null, onClick: () => { if (up !== null) listDir(host, up) } },
        copy.up,
      ),
      createElement('input', {
        key: 'typed',
        type: 'text',
        'aria-label': copy.typedPath,
        placeholder: copy.typedPath,
        value: typed,
        onChange: (event: { target: { value: string } }) => onType(event.target.value),
      }),
      dir.phase === 'loading' && createElement('p', { key: 'listing', role: 'status' }, copy.listing),
      dir.phase === 'error' && createElement('p', { key: 'dirError', role: 'alert' }, `${copy.failed}: ${dir.message ?? ''}`),
      createElement(
        'ul',
        { key: 'entries', 'data-role': 'entries' },
        dir.entries.map(row => createElement(
          'li',
          { key: row.path },
          createElement(
            'button',
            {
              type: 'button',
              'data-kind': row.isDir ? 'dir' : 'file',
              'data-chosen': dir.chosen === row.path ? 'true' : 'false',
              onClick: () => {
                if (row.isDir) listDir(host, row.path)
                else setDir(previous => chooseDir(previous, row.path))
              },
            },
            row.isSymlink ? `${row.name} ->` : row.name,
          ),
        )),
      ),
      createElement(
        'button',
        { key: 'useThis', type: 'button', disabled: dir.path.length === 0, onClick: () => setDir(previous => chooseDir(previous, previous.path)) },
        copy.useThis,
      ),
      dir.chosen !== null && createElement(
        'p',
        { key: 'chosenDir', 'data-role': 'chosen-dir' },
        `${copy.chosenDir}: ${dir.chosen}`,
      ),
      dir.chosen !== null && createElement('input', {
        key: 'wsName',
        type: 'text',
        'data-role': 'workspace-name',
        'aria-label': copy.nameLabel,
        placeholder: copy.namePlaceholder,
        value: name,
        onChange: (event: { target: { value: string } }) => setName(event.target.value),
      }),
      dir.chosen !== null && createElement(
        'button',
        {
          key: 'commit',
          type: 'button',
          'data-role': 'commit',
          disabled: commit.phase === 'sending',
          onClick: onCommit,
        },
        commit.phase === 'sending' ? copy.committing : copy.commit,
      ),
      commit.phase === 'created' && createElement('p', { key: 'created', role: 'status', 'data-role': 'created' }, copy.created),
      commit.phase === 'failed' && createElement('p', { key: 'commitError', role: 'alert', 'data-role': 'commit-error' }, `${copy.failed}: ${commit.message ?? ''}`),
      createElement('input', {
        key: 'newDir',
        type: 'text',
        'aria-label': copy.newDir,
        placeholder: copy.newDir,
        value: newName,
        onChange: (event: { target: { value: string } }) => setNewName(event.target.value),
      }),
      createElement(
        'button',
        { key: 'create', type: 'button', disabled: !isSafeDirName(newName), onClick: onCreate },
        copy.create,
      ),
    ),
    createElement(
      'div',
      { key: 'actions' },
      retryable && createElement('button', { key: 'retry', type: 'button', onClick: load }, copy.retry),
      createElement('button', { key: 'cancel', type: 'button', onClick: props.onCancel }, copy.cancel),
    ),
  )
}

/** The workspace id a Host reply carries, when it carries one. */
function idOf(raw: unknown): string | undefined {
  if (typeof raw === 'object' && raw !== null) {
    const id = (raw as { id?: unknown }).id
    if (typeof id === 'string' && id.length > 0) return id
  }
  return undefined
}

/** A thrown value as a sentence: never `[object Object]`, never an empty string. */
function messageOf(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message
  if (typeof error === 'string' && error.length > 0) return error
  return 'unknown error'
}
