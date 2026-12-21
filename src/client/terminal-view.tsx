/**
 * terminal-view.tsx -- the plugin's own remote terminal surface (v0.2 R5, plan B1).
 * Zero new dependency: renders plain lines of the remote PTY's ANSI text and writes
 * one line + newline at a time. Not a full VT emulator (colors/cursor/TUI out of scope).
 */
import { createElement, useEffect, useRef, useState } from 'react'

export interface TerminalViewProps {
  readonly sessionId: string
  readonly terminalOpen?: (sessionId: string) => Promise<unknown>
  readonly terminalPoll?: (sessionId: string, id: string, cursor: number, waitMs?: number) => Promise<unknown>
  readonly terminalInput?: (sessionId: string, id: string, data: string) => Promise<unknown>
  readonly terminalClose?: (sessionId: string, id: string) => Promise<unknown>
  readonly onClosed?: () => void
}

import { plainTerminalText } from './terminal-text.ts'

export { plainTerminalText }

function codeOf(error: unknown): string {
  const failure = error as { code?: unknown; message?: unknown }
  const code = typeof failure?.code === 'string' ? failure.code : 'failed'
  const message = typeof failure?.message === 'string' ? failure.message : String(error)
  return code + ': ' + message
}

interface LiveState { readonly id: string; readonly host: string; readonly root: string }

/** Draw the remote terminal for one bound session. */
export function RemoteTerminalView(props: TerminalViewProps) {
  const { sessionId, terminalOpen, terminalPoll, terminalInput, terminalClose, onClosed } = props
  const [live, setLive] = useState<LiveState | null>(null)
  const [raw, setRaw] = useState('')
  const [phase, setPhase] = useState('opening')
  const [problem, setProblem] = useState<string | null>(null)
  const [line, setLine] = useState('')
  const liveRef = useRef<LiveState | null>(null)
  liveRef.current = live

  useEffect(() => {
    if (typeof terminalOpen !== 'function') { setPhase('error'); setProblem('this Host has no remote terminal channel'); return undefined }
    let cancelled = false
    void (async () => {
      try {
        const opened = await terminalOpen(sessionId) as { readonly id?: unknown; readonly host?: unknown; readonly root?: unknown }
        if (typeof opened?.id !== 'string') throw Object.assign(new Error('the Host opened no terminal'), { code: 'terminal-refused' })
        if (cancelled) {
          if (typeof terminalClose === 'function') void terminalClose(sessionId, opened.id).catch(() => undefined)
          return
        }
        setLive({ id: opened.id, host: typeof opened.host === 'string' ? opened.host : '', root: typeof opened.root === 'string' ? opened.root : '' })
        setPhase('live')
      } catch (error) {
        if (!cancelled) { setPhase('error'); setProblem(codeOf(error)) }
      }
    })()
    return () => {
      cancelled = true
      const current = liveRef.current
      if (current !== null && typeof terminalClose === 'function') void terminalClose(sessionId, current.id).catch(() => undefined)
    }
  }, [sessionId, terminalOpen, terminalClose])

  useEffect(() => {
    if (live === null || typeof terminalPoll !== 'function') return undefined
    let cancelled = false
    let cursor = 0
    void (async () => {
      while (!cancelled) {
        try {
          const answer = await terminalPoll(sessionId, live.id, cursor, 1000) as {
            readonly data?: unknown; readonly cursor?: unknown; readonly dropped?: unknown; readonly alive?: unknown; readonly exitCode?: unknown
          }
          cursor = typeof answer?.cursor === 'number' ? answer.cursor : cursor
          if (typeof answer?.data === 'string' && answer.data !== '') {
            const piece = answer.data
            const drop = answer.dropped === true
            setRaw((previous: string) => drop ? piece : previous + piece)
          }
          if (answer?.alive === false) {
            if (!cancelled) setPhase('exited with ' + (typeof answer.exitCode === 'number' ? String(answer.exitCode) : 'unknown status'))
            break
          }
        } catch (error) {
          if (cancelled) break
          const code = (error as { code?: unknown }).code
          if (code === 'not-bound' || code === 'unknown-terminal' || code === 'not-yours') {
            setPhase('closed'); setProblem(codeOf(error)); break
          }
          setProblem(codeOf(error))
          await new Promise((resolve) => setTimeout(resolve, 500))
        }
      }
    })()
    return () => { cancelled = true }
  }, [sessionId, live, terminalPoll])

  const send = (text: string): void => {
    const current = liveRef.current
    if (current === null || typeof terminalInput !== 'function') return
    void terminalInput(sessionId, current.id, text).catch((error: unknown) => setProblem(codeOf(error)))
  }
  const submit = (): void => { send(line + '\n'); setLine('') }
  const interrupt = (): void => { send(String.fromCharCode(3)) }
  const finish = (): void => {
    const current = liveRef.current
    if (current !== null && typeof terminalClose === 'function') void terminalClose(sessionId, current.id).catch(() => undefined)
    setLive(null)
    if (typeof onClosed === 'function') onClosed()
  }
  const shown = plainTerminalText(raw)
  const status = (live === null ? phase : (phase + ' · ' + live.host + ':' + live.root)) + (problem === null ? '' : ' · ' + problem)
  return createElement(
    'div',
    { className: 'dsh-remote-terminal' },
    createElement(
      'div',
      { key: 'bar', className: 'dsh-remote-terminal-bar' },
      createElement('span', { key: 'status', className: 'dsh-remote-terminal-status', 'data-phase': phase }, status),
      createElement('button', { key: 'ctrlc', type: 'button', onClick: interrupt, disabled: live === null }, 'Ctrl+C'),
      createElement('button', { key: 'close', type: 'button', className: 'dsh-remote-terminal-close', onClick: finish }, 'Close terminal'),
    ),
    createElement('pre', { key: 'out', className: 'dsh-remote-terminal-output', 'aria-label': '远端终端输出' }, shown),
    createElement(
      'form',
      { key: 'form', className: 'dsh-remote-terminal-form', onSubmit: (event: { preventDefault?: () => void }) => { event?.preventDefault?.(); submit() } },
      createElement('input', {
        key: 'input',
        className: 'dsh-remote-terminal-input',
        'aria-label': '远端终端输入',
        value: line,
        disabled: live === null,
        onChange: (event: { target?: { value?: unknown } }) => setLine(typeof event?.target?.value === 'string' ? event.target.value : ''),
      }),
      createElement('button', { key: 'send', type: 'submit', disabled: live === null }, '发送'),
    ),
  )
}
