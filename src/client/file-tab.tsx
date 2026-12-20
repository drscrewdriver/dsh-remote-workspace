/**
 * file-tab.tsx -- the tab body a claimed remote file opens into.
 *
 * The router already decided that this address belongs to a bound session (`canOpen` in
 * `file-tab-model`); this body asks the same model where the file really lives, reads it
 * from the FAR side, and paints it. It never shows a placeholder path as content: reading
 * the local mirror is the mistake this tab exists to avoid.
 *
 * Two endings are values, not exceptions: an address no longer claimed (a binding removed
 * between the click and the paint) draws one sentence, and a wall the Host names draws its
 * own code and message -- the same words the panel shows.
 * @module
 */
import { createElement, useEffect, useState } from 'react'
import { bindingIndex, claimOf } from './file-tab-model.ts'
import { parseFileTarget } from './link-model.ts'
import { linesOf, openRemote, type OpenState } from './open-model.ts'

/** What the keyed tab seat hands the body: the address being opened, and the Host calls. */
export interface RemoteFileTabProps {
  /** The `dsh-resource://file/…` address this tab was opened for. */
  readonly address?: unknown
  /** The seat's tab record: the address lives on its navigation, as the host delivers it. */
  readonly tab?: { readonly navigation?: { readonly address?: unknown } }
  /** The Session the seat is in, when the address does not carry one. */
  readonly sessionId?: unknown
  /** The client binding table for one session; re-read at each paint. */
  readonly bindings?: (sessionId?: string) => Promise<unknown>
  /** Read one bound file: the SESSION that stands on it, and the remote path. */
  readonly read?: (sessionId: string, path: string) => Promise<unknown>
  /** What this open learned about the claim: the router's table grows from these rows. */
  readonly note?: (rows: unknown) => void
}

/** The address a navigation record carries, in either shape a seat may hand it. */
function addressOf(props: RemoteFileTabProps): string {
  if (typeof props.address === 'string') return props.address
  const nested = props.address as { readonly address?: unknown } | undefined
  if (typeof nested?.address === 'string') return nested.address
  const navigation = props.tab?.navigation?.address
  return typeof navigation === 'string' ? navigation : ''
}

/**
 * Render one remote file, focused on the line the link named.
 * @param props - the seat's props.
 */
export function RemoteFileTab(props: RemoteFileTabProps) {
  const address = addressOf(props)
  const [state, setState] = useState<OpenState | null>(null)
  const [unclaimed, setUnclaimed] = useState(false)
  const ask = props.bindings
  const read = props.read
  const note = props.note
  const target = parseFileTarget(address)
  const parsed = target !== undefined && target.scope === 'session' ? target.sessionId : ''
  const sessionId = parsed !== '' ? parsed : typeof props.sessionId === 'string' ? props.sessionId : ''
  useEffect(() => {
    if (address === '' || typeof ask !== 'function' || typeof read !== 'function') return undefined
    let live = true
    void (async () => {
      let rows: unknown
      try {
        rows = await ask(sessionId === '' ? undefined : sessionId)
      } catch {
        if (live) setState(null)
        return
      }
      if (live) note?.(rows)
      const claim = claimOf(address, () => bindingIndex(rows))
      if (live && claim === undefined) {
        setUnclaimed(true)
        setState(null)
        return
      }
      if (claim === undefined) return
      if (live) setUnclaimed(false)
      const next = await openRemote(
        { id: claim.id, host: claim.host, path: claim.path, ...(claim.line === undefined ? {} : { line: claim.line }) },
        (request) => read(sessionId, request.path),
      )
      if (live) setState(next)
    })()
    return () => {
      live = false
    }
  }, [address, ask, read, note, sessionId])
  if (address === '') return null
  if (unclaimed) {
    return createElement('p', { className: 'dsh-remote-file-note' },
      'this link no longer names a workspace this page holds')
  }
  if (state === null) return createElement('p', { className: 'dsh-remote-file-note' }, 'loading…')
  if (state.phase !== 'ready') {
    const detail = state.message === null ? state.phase : state.phase + ': ' + state.message
    return createElement('div', { className: 'dsh-remote-file' }, [
      createElement('p', { key: 'note', className: 'dsh-remote-file-note' }, detail),
      createElement('p', { key: 'path', className: 'dsh-remote-file-path' }, state.path),
    ])
  }
  const lines = linesOf(state.text ?? '')
  return createElement('div', { className: 'dsh-remote-file' }, [
    createElement('p', { key: 'path', className: 'dsh-remote-file-path' }, state.path),
    createElement('pre', { key: 'body', className: 'dsh-remote-file-body' },
      lines.map((text, index) => createElement('div', {
        key: index,
        className: index + 1 === state.focus ? 'dsh-remote-file-line is-focused' : 'dsh-remote-file-line',
      }, [createElement('span', { key: 'n', className: 'dsh-remote-file-no' }, String(index + 1)), text]))),
  ])
}
