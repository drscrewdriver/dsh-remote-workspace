/**
 * panel-section.tsx -- the Session panel section a bound session gains.
 *
 * The Host declares `conversation.session.panel.section` (list slot, session scope), so this
 * package adds one section and leaves every other section alone. The section asks the bridge
 * for THIS session's claim and renders nothing when there is none: a local session sees the
 * panel it always saw, not an empty remote row.
 *
 * The claim is the Host's own selection (`selectionOf`), never a guess from a path, so a
 * workspace a user merely created is not shown as if a session were standing on it. Once a
 * claim exists the section lists the workspace's remote root and offers one refresh: the
 * listing is the same `browse` the picker uses, so the panel shows the remote directory and
 * not the local placeholder.
 *
 * Opening a file and saving it are the same claim, one step further: the page sends the
 * SESSION, never a root, so the workspace a file is read from is the one the Host says the
 * session stands on. A save names the version it read -- a remote change made in between
 * comes back as `conflict` and the panel shows BOTH texts until the user picks overwrite or
 * reload. Nothing is clobbered silently, and a late answer is dropped by its token.
 * @module
 */
import { createElement, useEffect, useState } from 'react'
import { RemoteTerminalView } from './terminal-view.tsx'
import { Generation } from './dir-model.ts'
import { Draft } from './explorer-model.ts'
import { changesOf, diffOf, type ChangesView } from './changes-model.ts'
import { DEFAULT_LABEL, entriesOf, entryRowsOf, sectionOf, type PanelEntry, type PanelSection } from './panel-model.ts'

/** One file as the bridge read it: what the editor holds. */
interface OpenedFile {
  readonly path: string
  readonly draft: Draft
}

/** What the section is given: its session, the page's label and the bridge calls. */
export interface PanelSectionProps {
  readonly sessionId?: unknown
  readonly label?: unknown
  readonly bindings?: (sessionId?: string) => Promise<unknown>
  /** What the page learned about bindings: the router's table grows from these rows. */
  readonly note?: (rows: unknown) => void
  /** List the workspace's remote root; absent leaves the section a claim and no listing. */
  readonly browse?: (host: string, path?: string) => Promise<unknown>
  /** Read one file of that workspace; absent leaves the section a listing and no editor. */
  readonly read?: (sessionId: string, path: string) => Promise<unknown>
  /** Save it under the version that was read; a conflict throws with the latest attached. */
  readonly write?: (sessionId: string, path: string, text: string, version: string) => Promise<unknown>
  /** Read-only git status for the workspace root; absent leaves the section without Changes. */
  readonly gitStatus?: (sessionId: string, repoPath: string) => Promise<unknown>
  /** Read-only git diff for one path under that root. */
  readonly gitDiff?: (sessionId: string, repoPath: string) => Promise<unknown>
  /** v0.2 R5 (B1): the plugin's own fenced ssh terminal channel for bound sessions. */
  readonly terminalOpen?: (sessionId: string) => Promise<unknown>
  readonly terminalPoll?: (sessionId: string, id: string, cursor: number, waitMs?: number) => Promise<unknown>
  readonly terminalInput?: (sessionId: string, id: string, data: string) => Promise<unknown>
  readonly terminalClose?: (sessionId: string, id: string) => Promise<unknown>
}

/** Rows the bridge answered with, narrowed without trusting any field blindly. */
function rowsOf(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return null
  const sessions = (value as { sessions?: unknown }).sessions
  return Array.isArray(sessions) ? sessions : null
}

/** One read answer as the editor needs it: the text and the version a save must name. */
function readOf(value: unknown): { readonly text: string; readonly version: string } | null {
  if (value === null || typeof value !== 'object') return null
  const answer = value as { ok?: unknown; text?: unknown; version?: unknown }
  if (answer.ok !== true) return null
  if (typeof answer.text !== 'string' || typeof answer.version !== 'string' || answer.version === '') return null
  return { text: answer.text, version: answer.version }
}

/** The path one listed entry names, joined to the root that owns it. */
function pathOf(root: string, name: string): string {
  return root === '/' ? '/' + name : root.replace(/\/+$/, '') + '/' + name
}

/** A refusal as a sentence: the Host's own code, then what it said. */
function sentenceOf(error: unknown): string {
  const failure = error as { code?: unknown; message?: unknown }
  const code = typeof failure?.code === 'string' ? failure.code : 'failed'
  const message = typeof failure?.message === 'string' ? failure.message : String(error)
  return code + ': ' + message
}

/**
 * Draw the section, or nothing at all.
 * @param props - the section owner values plus the bridge calls bound in apply().
 * @returns the section element, or null for a session this plugin does not own.
 */
export function RemoteWorkspaceSection(props: PanelSectionProps) {
  const [rows, setRows] = useState<unknown>(null)
  const [entries, setEntries] = useState<readonly PanelEntry[] | null>(null)
  const [tick, setTick] = useState(0)
  const [opened, setOpened] = useState<OpenedFile | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [changes, setChanges] = useState<ChangesView | null>(null)
  const [terminal, setTerminal] = useState(false)
  const [diff, setDiff] = useState<{ readonly path: string; readonly text: string; readonly truncated: boolean } | null>(null)
  const [gen] = useState(() => new Generation())
  const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
  const ask = props.bindings
  const note = props.note
  const list = props.browse
  const status = props.gitStatus
  const diffRead = props.gitDiff
  const read = props.read
  const write = props.write
  useEffect(() => {
    if (sessionId === '' || typeof ask !== 'function') return undefined
    let live = true
    void (async () => {
      try {
        const value = await ask(sessionId)
        // The router's table grows from what a mounted panel has already been told.
        if (live) note?.(value)
        if (live) setRows(rowsOf(value))
      } catch {
        // A bridge that is missing is the same fact as no claim: draw nothing.
        if (live) setRows(null)
      }
    })()
    return () => {
      live = false
    }
  }, [sessionId, ask, note])
  const section: PanelSection | null = sectionOf(sessionId, rows, props.label ?? DEFAULT_LABEL)
  const claimRow = section === null ? undefined : section.rows[0]
  const host = claimRow === undefined ? '' : claimRow.detail
  const root = claimRow === undefined ? '' : claimRow.title
  useEffect(() => {
    if (typeof list !== 'function' || host === '' || root === '') return undefined
    const token = gen.next()
    void (async () => {
      try {
        const value = await list(host, root)
        if (gen.current(token)) setEntries(entriesOf(value))
      } catch {
        if (gen.current(token)) setEntries(null)
      }
    })()
  }, [list, host, root, tick, gen])
  if (section === null) return null

  const openFile = (name: string): void => {
    if (typeof read !== 'function') return
    const path = pathOf(root, name)
    setNotice(null)
    void (async () => {
      try {
        const as = readOf(await read(sessionId, path))
        if (as === null) {
          setNotice('unreadable: this file cannot be shown as text')
          return
        }
        setOpened({ path, draft: new Draft(as) })
        setRevision((n: number) => n + 1)
      } catch (error) {
        setNotice(sentenceOf(error))
      }
    })()
  }
  const loadChanges = (): void => {
    if (typeof status !== 'function' || host === '' || root === '') return
    setNotice(null)
    void (async () => {
      try {
        setChanges(changesOf(await status(sessionId, root)))
      } catch (error) {
        setChanges(null)
        setNotice(sentenceOf(error))
      }
    })()
  }
  const loadDiff = (repoPath: string): void => {
    if (typeof diffRead !== 'function') return
    setNotice(null)
    void (async () => {
      try {
        const as = diffOf(await diffRead(sessionId, repoPath))
        if (as === null) {
          setNotice('unreadable: this diff cannot be shown')
          return
        }
        setDiff({ path: repoPath, ...as })
      } catch (error) {
        setNotice(sentenceOf(error))
      }
    })()
  }
  const settle = async (decision: ReturnType<Draft['decideSave']>, current: OpenedFile): Promise<void> => {
    if (typeof write !== 'function' || decision.action !== 'write') {
      setRevision((n: number) => n + 1)
      return
    }
    try {
      const value = await write(sessionId, current.path, decision.text, decision.version)
      current.draft.settle(decision.token, value)
    } catch (error) {
      // The bridge keeps the Host's code and carries the conflict's own text: the panel
      // can show both sides instead of a sentence with nothing to compare against.
      const failure = error as { code?: unknown; message?: unknown; detail?: unknown }
      const detail = (failure?.detail ?? {}) as { text?: unknown; version?: unknown }
      current.draft.settle(decision.token, {
        ok: false,
        code: typeof failure?.code === 'string' ? failure.code : 'unavailable',
        message: typeof failure?.message === 'string' ? failure.message : String(error),
        ...(typeof detail.text === 'string' ? { text: detail.text } : {}),
        ...(typeof detail.version === 'string' ? { version: detail.version } : {}),
      })
    }
    setRevision((n: number) => n + 1)
  }
  const reload = (current: OpenedFile): void => {
    if (typeof read !== 'function') return
    const token = current.draft.nextRead()
    void (async () => {
      try {
        const as = readOf(await read(sessionId, current.path))
        if (as !== null) current.draft.reload(token, { ok: true, ...as })
      } catch (error) {
        setNotice(sentenceOf(error))
      }
      setRevision((n: number) => n + 1)
    })()
  }

  const rowsOut = section.rows.concat(entryRowsOf(entries))
  const editor = opened === null
    ? []
    : [
        createElement(
          'div',
          { key: 'editor', className: 'dsh-remote-workspace-editor' },
          createElement('div', { key: 'path', title: opened.path }, opened.path),
          createElement('textarea', {
            key: 'text',
            value: opened.draft.text,
            onChange: (event: { target: { value: string } }) => {
              opened.draft.edit(event.target.value)
              setRevision((n: number) => n + 1)
            },
          }),
          createElement(
            'div',
            { key: 'actions' },
            createElement(
              'button',
              { key: 'save', type: 'button', disabled: opened.draft.phase === 'saving', onClick: () => { void settle(opened.draft.decideSave(), opened) } },
              'Save',
            ),
            opened.draft.phase === 'conflict'
              ? createElement(
                  'button',
                  { key: 'overwrite', type: 'button', onClick: () => { void settle(opened.draft.overwrite(), opened) } },
                  'Overwrite',
                )
              : null,
            createElement(
              'button',
              { key: 'reload', type: 'button', onClick: () => reload(opened) },
              'Reload',
            ),
            createElement('span', { key: 'phase' }, opened.draft.phase),
          ),
          opened.draft.phase === 'conflict'
            ? createElement(
                'pre',
                { key: 'remote', className: 'dsh-remote-workspace-conflict' },
                opened.draft.remoteText ?? '',
              )
            : null,
          opened.draft.message === null ? null : createElement('div', { key: 'message' }, opened.draft.message),
        ),
      ]
  return createElement(
    'div',
    { className: 'dsh-remote-workspace-section' },
    createElement(
      'div',
      { className: 'dsh-remote-workspace-section-head' },
      createElement(
        'button',
        { key: 'refresh', type: 'button', onClick: () => setTick((n: number) => n + 1) },
        section.label,
      ),
      typeof status === 'function'
        ? createElement('button', { key: 'changes', type: 'button', onClick: loadChanges }, 'Changes')
        : null,
      createElement('button', { key: 'terminal', type: 'button', onClick: () => setTerminal((open: boolean) => !open) }, terminal ? 'Hide terminal' : 'Terminal'),
    ),
    ...rowsOut.map((row) =>
      createElement('div', { key: `${row.detail}:${row.title}`, title: `${row.detail}:${row.title}` }, row.title),
    ),
    ...entryRowsOf(entries).map((row, index) =>
      row.detail === 'file' && typeof read === 'function'
        ? createElement(
            'button',
            { key: `open:${index}`, type: 'button', onClick: () => openFile(row.title) },
            row.title,
          )
        : null,
    ).filter((node) => node !== null),
    changes === null
      ? null
      : createElement(
          'div',
          { key: 'changes-view', className: 'dsh-remote-workspace-changes' },
          createElement(
            'div',
            { key: 'branch' },
            (changes.branch === '' ? 'no branch' : changes.branch) +
              (changes.ahead + changes.behind === 0 ? '' : ' +' + changes.ahead + ' -' + changes.behind),
          ),
          ...changes.rows.map((row, index) =>
            createElement(
              'button',
              { key: 'change:' + index, type: 'button', onClick: () => loadDiff(pathOf(root, row.path)) },
              row.state + ' ' + row.path,
            ),
          ),
          changes.truncated
            ? createElement('div', { key: 'cut' }, 'the list was cut at the ceiling')
            : null,
        ),
    diff === null
      ? null
      : createElement(
          'pre',
          { key: 'diff', className: 'dsh-remote-workspace-diff' },
          (diff.truncated ? '... diff truncated ...' + String.fromCharCode(10) : '') +
            diff.path +
            String.fromCharCode(10) +
            diff.text,
        ),
    notice === null ? null : createElement('div', { key: 'notice' }, notice),
    ...editor,
    terminal
      ? createElement(RemoteTerminalView, {
          key: 'terminal',
          sessionId,
          terminalOpen: props.terminalOpen,
          terminalPoll: props.terminalPoll,
          terminalInput: props.terminalInput,
          terminalClose: props.terminalClose,
          onClosed: () => setTerminal(false),
        })
      : null,
  )
}
