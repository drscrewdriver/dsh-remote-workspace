/**
 * panel-section.tsx -- the Session panel section a bound session gains.
 *
 * The Host declares `conversation.session.panel.section` (list slot, session scope), so this
 * package adds one section and leaves every other section alone. The section asks the bridge
 * for THIS session's claim and renders nothing when there is none: a local session sees the
 * panel it always saw, not an empty remote row.
 *
 * The claim is the Host's own selection (`selectionOf`), never a guess from a path, so a
 * workspace a user merely created is not shown as if a session were standing on it.
 * @module
 */
import { createElement, useEffect, useState } from 'react'
import { DEFAULT_LABEL, sectionOf, type PanelSection } from './panel-model.ts'

/** What the section is given: its session, the page's label and the bridge call. */
export interface PanelSectionProps {
  readonly sessionId?: unknown
  readonly label?: unknown
  readonly bindings?: (sessionId?: string) => Promise<unknown>
}

/** Rows the bridge answered with, narrowed without trusting any field blindly. */
function rowsOf(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return null
  const sessions = (value as { sessions?: unknown }).sessions
  return Array.isArray(sessions) ? sessions : null
}

/**
 * Draw the section, or nothing at all.
 * @param props - the section owner values plus the bridge call bound in apply().
 * @returns the section element, or null for a session this plugin does not own.
 */
export function RemoteWorkspaceSection(props: PanelSectionProps) {
  const [rows, setRows] = useState<unknown>(null)
  const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
  const ask = props.bindings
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
  if (section === null) return null
  return createElement(
    'div',
    { className: 'dsh-remote-workspace-section' },
    ...section.rows.map((row) =>
      createElement('div', { key: row.title, title: `${row.detail}:${row.title}` }, row.title),
    ),
  )
}
