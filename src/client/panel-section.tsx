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
 * A reply belongs to the request that asked for it. A listing that lands after a newer
 * refresh is dropped, so a slow answer is never painted over a faster one.
 * @module
 */
import { createElement, useEffect, useState } from 'react'
import { Generation } from './dir-model.ts'
import { DEFAULT_LABEL, entriesOf, entryRowsOf, sectionOf, type PanelEntry, type PanelSection } from './panel-model.ts'

/** What the section is given: its session, the page's label and the bridge calls. */
export interface PanelSectionProps {
  readonly sessionId?: unknown
  readonly label?: unknown
  readonly bindings?: (sessionId?: string) => Promise<unknown>
  /** List the workspace's remote root; absent leaves the section a claim and no listing. */
  readonly browse?: (host: string, path?: string) => Promise<unknown>
}

/** Rows the bridge answered with, narrowed without trusting any field blindly. */
function rowsOf(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return null
  const sessions = (value as { sessions?: unknown }).sessions
  return Array.isArray(sessions) ? sessions : null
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
  const [gen] = useState(() => new Generation())
  const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
  const ask = props.bindings
  const list = props.browse
  useEffect(() => {
    if (sessionId === '' || typeof ask !== 'function') return undefined
    let live = true
    void (async () => {
      try {
        const value = await ask(sessionId)
        if (live) setRows(rowsOf(value))
      } catch {
        // A bridge that is missing is the same fact as no claim: draw nothing.
        if (live) setRows(null)
      }
    })()
    return () => {
      live = false
    }
  }, [sessionId, ask])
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
  const listing = section.rows.concat(entryRowsOf(entries))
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
    ),
    ...listing.map((row) =>
      createElement('div', { key: `${row.detail}:${row.title}`, title: `${row.detail}:${row.title}` }, row.title),
    ),
  )
}