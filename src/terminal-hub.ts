/**
 * terminal-hub.ts -- the plugin's own ssh PTY channel (v0.2 R5, plan B1).
 *
 * The Host's terminal-controller only launches discovery-named shells with a fixed
 * argv and a local cwd (findings 7/23), so this package carries its own channel:
 * a session-scoped child started with the fenced argv, streamed out through the
 * same POST bridge every other call uses.
 *
 * What is fixed here:
 *   1. One terminal per session. Opening again returns the live one -- no second
 *      ssh for the same claim.
 *   2. Output is an append-only character log with absolute cursors. A poll asks
 *      'what came after N'; a slow caller never repaints or loses its place, and a
 *      reader that fell behind the cap is told it was dropped instead of being
 *      handed a trimmed line as if it were the start.
 *   3. Input is bounded data. The hub never parses it, never builds a command from
 *      it: only the fenced child's stdin receives the bytes.
 *   4. Every child dies with the hub (disable/unload leaves no orphan process).
 * @module
 */

/** Characters of output one terminal keeps for late readers. */
export const TERMINAL_BUFFER_CHARS = 256 * 1024

/** Largest single input write. A paste beyond it is refused, not truncated. */
export const TERMINAL_MAX_INPUT_CHARS = 4096

/** Longest a poll may wait for new output before answering empty. */
export const TERMINAL_MAX_WAIT_MS = 20_000

/** One fenced destination: where the terminal runs. */
export interface TerminalTarget {
  readonly sessionId: string
  readonly host: string
  readonly root: string
}

/** A started child, as far as the hub uses it. */
export interface TerminalChild {
  write(data: string): void
  kill(): void
  onData(listener: (chunk: string) => void): void
  onExit(listener: (code: number | null) => void): void
}

/** What the hub asks the Host half to do: fence, build argv, spawn. */
export interface TerminalLaunch {
  readonly spawn: (target: TerminalTarget) => TerminalChild
}

export type TerminalReply =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly code: string; readonly message: string }

interface Wait {
  readonly wake: () => void
}

interface Term {
  readonly id: string
  readonly sessionId: string
  readonly host: string
  readonly root: string
  readonly child: TerminalChild
  buffer: string
  /** Absolute index of buffer[0] in the stream. */
  start: number
  /** Absolute count of characters ever received. */
  total: number
  alive: boolean
  exitCode: number | null
  readonly waiters: Set<Wait>
}

export interface TerminalHub {
  open(target: TerminalTarget): TerminalReply
  poll(sessionId: unknown, id: unknown, cursor: unknown, waitMs?: unknown): Promise<TerminalReply>
  input(sessionId: unknown, id: unknown, data: unknown): TerminalReply
  close(sessionId: unknown, id: unknown): TerminalReply
  dispose(): void
  /** Test seam: how many children are alive right now. */
  live(): number
}

function nonEmpty(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.trim() !== ''
}

function wakeAll(term: Term): void {
  for (const waiter of [...term.waiters]) {
    term.waiters.delete(waiter)
    waiter.wake()
  }
}

/**
 * Build one hub over an injected spawn. One instance per plugin mount: its
 * children and buffers live exactly as long as the mount that made it.
 * @param launch - how a fenced child is spawned.
 * @returns the hub.
 */
export function createTerminalHub(launch: TerminalLaunch): TerminalHub {
  let seq = 0
  const byId = new Map<string, Term>()
  const bySession = new Map<string, Term>()

  function forget(term: Term): void {
    if (bySession.get(term.sessionId) === term) bySession.delete(term.sessionId)
  }

  function slice(term: Term, cursor: number): { readonly data: string; readonly dropped: boolean; readonly cursor: number } {
    let at = Number.isFinite(cursor) && cursor > 0 ? Math.floor(cursor) : 0
    if (at > term.total) at = term.total
    let dropped = false
    if (at < term.start) {
      at = term.start
      dropped = true
    }
    return { data: term.buffer.slice(at - term.start), dropped, cursor: term.total }
  }

  function aliveValue(term: Term): Record<string, unknown> {
    return { alive: term.alive, ...(term.exitCode === null ? {} : { exitCode: term.exitCode }) }
  }

  function open(target: TerminalTarget): TerminalReply {
    if (!nonEmpty(target?.sessionId)) return { ok: false, code: 'bad-request', message: 'terminalOpen needs a sessionId' }
    const existing = bySession.get(target.sessionId)
    if (existing !== undefined && existing.alive) {
      return { ok: true, value: { id: existing.id, host: existing.host, root: existing.root, alive: true } }
    }
    let child: TerminalChild
    try {
      child = launch.spawn(target)
    } catch (error) {
      const failure = error as { readonly code?: unknown; readonly message?: unknown }
      const code = typeof failure?.code === 'string' ? failure.code : 'terminal-refused'
      const message = typeof failure?.message === 'string' ? failure.message : String(error)
      return { ok: false, code, message }
    }
    const term: Term = {
      id: 'term-' + String(++seq), sessionId: target.sessionId, host: target.host, root: target.root,
      child, buffer: '', start: 0, total: 0, alive: true, exitCode: null, waiters: new Set(),
    }
    byId.set(term.id, term)
    bySession.set(term.sessionId, term)
    child.onData((chunk: string) => {
      if (typeof chunk !== 'string' || chunk === '') return
      term.buffer += chunk
      term.total += chunk.length
      if (term.buffer.length > TERMINAL_BUFFER_CHARS) {
        const drop = term.buffer.length - TERMINAL_BUFFER_CHARS
        term.buffer = term.buffer.slice(drop)
        term.start += drop
      }
      wakeAll(term)
    })
    child.onExit((code: number | null) => {
      if (!term.alive) return
      term.alive = false
      term.exitCode = typeof code === 'number' && Number.isFinite(code) ? code : null
      forget(term)
      wakeAll(term)
    })
    return { ok: true, value: { id: term.id, host: term.host, root: term.root, alive: true } }
  }

  function find(sessionId: unknown, id: unknown): Term | 'unknown' | 'mismatch' {
    if (!nonEmpty(sessionId) || !nonEmpty(id)) return 'unknown'
    const term = byId.get(id)
    if (term === undefined) return 'unknown'
    return term.sessionId === sessionId ? term : 'mismatch'
  }

  function poll(sessionId: unknown, id: unknown, cursor: unknown, waitMs?: unknown): Promise<TerminalReply> {
    const term = find(sessionId, id)
    if (term === 'unknown') return Promise.resolve({ ok: false, code: 'unknown-terminal', message: 'no terminal with that id is open' })
    if (term === 'mismatch') return Promise.resolve({ ok: false, code: 'not-yours', message: 'that terminal belongs to another session' })
    const at = typeof cursor === 'number' && Number.isFinite(cursor) ? cursor : 0
    const wait = typeof waitMs === 'number' && Number.isFinite(waitMs) ? Math.max(0, Math.min(TERMINAL_MAX_WAIT_MS, Math.floor(waitMs))) : 0
    const answer = (): TerminalReply => {
      const part = slice(term, at)
      return { ok: true, value: { id: term.id, data: part.data, cursor: part.cursor, dropped: part.dropped, ...aliveValue(term) } }
    }
    const first = slice(term, at)
    if (first.data !== '' || !term.alive || wait === 0 || first.dropped) return Promise.resolve(answer())
    return new Promise<TerminalReply>((resolve) => {
      let done = false
      const finish = (): void => {
        if (done) return
        done = true
        clearTimeout(timer)
        term.waiters.delete(waiter)
        resolve(answer())
      }
      const waiter: Wait = { wake: finish }
      term.waiters.add(waiter)
      const timer = setTimeout(finish, wait)
    })
  }

  function input(sessionId: unknown, id: unknown, data: unknown): TerminalReply {
    const term = find(sessionId, id)
    if (term === 'unknown') return { ok: false, code: 'unknown-terminal', message: 'no terminal with that id is open' }
    if (term === 'mismatch') return { ok: false, code: 'not-yours', message: 'that terminal belongs to another session' }
    if (typeof data !== 'string') return { ok: false, code: 'bad-request', message: 'terminalInput needs string data' }
    if (data.length > TERMINAL_MAX_INPUT_CHARS) return { ok: false, code: 'too-large', message: `one write is at most ${TERMINAL_MAX_INPUT_CHARS} characters` }
    if (!term.alive) return { ok: false, code: 'exited', message: 'this terminal has exited' }
    try {
      term.child.write(data)
    } catch (error) {
      return { ok: false, code: 'write-failed', message: error instanceof Error ? error.message : String(error) }
    }
    return { ok: true, value: { id: term.id, sent: data.length } }
  }

  function close(sessionId: unknown, id: unknown): TerminalReply {
    const term = find(sessionId, id)
    if (term === 'unknown') return { ok: true, value: { closed: false } }
    if (term === 'mismatch') return { ok: false, code: 'not-yours', message: 'that terminal belongs to another session' }
    byId.delete(term.id)
    forget(term)
    term.alive = false
    try { term.child.kill() } catch {}
    wakeAll(term)
    return { ok: true, value: { closed: true } }
  }

  function dispose(): void {
    for (const term of [...byId.values()]) {
      byId.delete(term.id)
      forget(term)
      term.alive = false
      try { term.child.kill() } catch {}
      wakeAll(term)
    }
  }

  return { open, poll, input, close, dispose, live: () => byId.size }
}
