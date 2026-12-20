/**
 * client/directory-flow.tsx -- the host page of the Add-workspace flow.
 *
 * The occupant of the two directory-flow holes renders nothing while the hole is closed,
 * lists the Host's SSH hosts while it is open, and refuses to preselect one. All the
 * decisions are taken in `flow-model.ts`; this file is the surface that shows them.
 *
 * The page owns its requests, not the owner's: a reply that arrives after the hole was
 * withdrawn, or after a refresh superseded it, is dropped by generation token -- a late
 * listing must never repaint a closed dialog or overwrite a newer reply.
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

/** The owner conversation the directory-flow hole hands its occupant. */
export interface DirectoryFlowOwnerProps {
  readonly open: boolean
  readonly busy: boolean
  readonly onPicked: (path: string) => void
  readonly onCancel: () => void
  readonly onError: (message: string) => void
}

/** The Host call the page needs; bound in apply(), faked in tests. */
export interface HostFace {
  /** The hosts the Host offers, in its own order. Never local, never preselected. */
  readonly listHosts: () => Promise<unknown>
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
  },
}

/**
 * Flow occupant: renders the host page while the hole is open.
 * @param props - owner conversation plus the bound Host face and copy.
 * @returns the page element, or null while closed.
 */
export function RemoteWorkspaceDirectoryFlow(props: DirectoryFlowOwnerProps & { face: HostFace; copy: FlowCopy }) {
  const [view, setView] = useState<FlowView>(CLOSED)
  const generation = useRef(0)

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

  useEffect(() => {
    if (!props.open) {
      generation.current += 1
      setView(openView(false, CLOSED))
      return
    }
    setView(previous => openView(true, previous))
    load()
  }, [props.open, load])

  if (!props.open) return null
  const copy = props.copy
  const retryable = view.phase === 'error'

  return createElement(
    'div',
    {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': copy.title,
      'data-flow': 'remote-workspace',
      'data-phase': view.phase,
      'data-chosen-host': view.chosen ?? '',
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
    createElement(
      'div',
      { key: 'actions' },
      retryable && createElement('button', { key: 'retry', type: 'button', onClick: load }, copy.retry),
      createElement('button', { key: 'cancel', type: 'button', onClick: props.onCancel }, copy.cancel),
    ),
  )
}

/** A thrown value as a sentence: never `[object Object]`, never an empty string. */
function messageOf(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message
  if (typeof error === 'string' && error.length > 0) return error
  return 'unknown error'
}
