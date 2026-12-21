/**
 * terminal-spawn.ts -- the one real child behind terminal-hub.
 *
 * argv comes from `terminalSshArgv()` (fenced, constant flags, quoted root), never from
 * a browser string. Both stdout and stderr are the terminal's output: ssh writes the
 * remote PTY's bytes to stdout and its own diagnostics to stderr, and a user waiting on
 * a refused login should see that line in the same scroll. `close` (not `exit`) is the
 * end: it fires after the pipes have drained, so the prompt is never cut off.
 * @module
 */
import { spawn } from 'node:child_process'
import type { TerminalChild } from './terminal-hub.ts'

export interface TerminalSpawnOptions {
  readonly spawnImpl?: typeof spawn
}

/**
 * Start one fenced terminal child.
 * @param argv - argv[0] is the ssh client; the rest is what `terminalSshArgv` built.
 * @param options - test seam for the spawn implementation.
 * @returns the hub's handle on the child.
 */
export function spawnTerminalChild(argv: readonly string[], options: TerminalSpawnOptions = {}): TerminalChild {
  const launch = options.spawnImpl ?? spawn
  const program = argv[0]
  if (typeof program !== 'string' || program === '') throw new Error('terminal argv names no program')
  const child = launch(program, argv.slice(1), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const dataListeners: Array<(chunk: string) => void> = []
  const exitListeners: Array<(code: number | null) => void> = []
  let ended = false
  let exitCode: number | null = null
  const feed = (chunk: unknown): void => {
    const text = typeof chunk === 'string' ? chunk : Buffer.isBuffer(chunk) ? chunk.toString('utf8') : ''
    if (text === '') return
    for (const listener of [...dataListeners]) listener(text)
  }
  const finish = (code: number | null): void => {
    if (ended) return
    ended = true
    exitCode = code
    for (const listener of [...exitListeners]) listener(code)
  }
  child.stdout?.on('data', feed)
  child.stderr?.on('data', feed)
  // 'error' (ENOENT) may arrive without 'close'; finish there too.
  child.on('close', (code: number | null) => finish(typeof code === 'number' ? code : null))
  child.on('error', () => finish(null))
  return {
    write(text: string): void {
      try {
        child.stdin?.write(text)
      } catch {
        // The pipe is gone; the close event reports the exit.
      }
    },
    kill(): void {
      try {
        child.kill()
      } catch {
        // Already gone.
      }
    },
    onData(listener: (chunk: string) => void): void {
      dataListeners.push(listener)
    },
    onExit(listener: (code: number | null) => void): void {
      if (ended) {
        listener(exitCode)
        return
      }
      exitListeners.push(listener)
    },
  }
}
