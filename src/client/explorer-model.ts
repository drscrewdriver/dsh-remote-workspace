/**
 * explorer-model.ts -- what the remote file page is allowed to show and to save.
 *
 * Three rules, each a value rather than a fetch:
 *
 *   1. Only a BOUND session gets a remote entry. A local session has no claim, so the
 *      built-in file tree, preview and search keep rendering untouched -- the explorer
 *      never replaces them and never installs a process-wide route.
 *   2. A save names the version the page READ. A draft that is still clean is not written
 *      at all, and a host that answers `conflict` leaves the draft in place: the page shows
 *      both texts and waits for an explicit overwrite. Nothing is silently clobbered.
 *   3. A reply belongs to the save that asked for it. A late answer from an older attempt
 *      is dropped, so a retry is never painted as the failure of its predecessor.
 *
 * Everything here is a decision over values (no JSX, no fetch), so each rule is asserted.
 * @module
 */

import { Generation } from './dir-model.ts'

/** One session's binding, as the host reports it. */
export interface ExplorerRow {
  readonly sessionId: string
  readonly id: string
  readonly host: string
  readonly root: string
}

/** What the explorer shows for one session: its workspace, or nothing at all. */
export interface ExplorerClaim {
  readonly id: string
  readonly host: string
  readonly root: string
}

function nonEmpty(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.trim() !== ''
}

/**
 * The workspace that owns a session, or null when the session is local.
 * @param sessionId - the session the page was opened for.
 * @param rows - the client's binding table (`listBindings()`), not a process-global route.
 * @returns the claim, or null: null is "render the built-in tree", never an error.
 */
export function explorerOf(sessionId: unknown, rows: readonly ExplorerRow[]): ExplorerClaim | null {
  if (!nonEmpty(sessionId)) return null
  if (!Array.isArray(rows)) return null
  for (const row of rows) {
    if (row == null || row.sessionId !== sessionId) continue
    if (!nonEmpty(row.host) || !nonEmpty(row.root) || !nonEmpty(row.id)) return null
    return { id: row.id, host: row.host, root: row.root }
  }
  return null
}

/** What a save attempt decided to do, or why it refused. */
export type SaveDecision =
  | { readonly action: 'none' }
  | { readonly action: 'blocked'; readonly why: 'conflict' | 'saving' | 'no-version' }
  | { readonly action: 'write'; readonly token: number; readonly text: string; readonly version: string }

/** The life of one draft: clean, edited, saving, in conflict, or failed. */
export type DraftPhase = 'clean' | 'dirty' | 'saving' | 'conflict' | 'failed'

/** The text and version a draft is measured against. */
export interface DraftBaseline {
  readonly text: string
  readonly version: string
}

/** What a save (or a reload) answered, narrowed without trusting any field blindly. */
interface SaveReply {
  readonly ok?: unknown
  readonly text?: unknown
  readonly version?: unknown
  readonly code?: unknown
  readonly message?: unknown
}

/** The other side of a conflict: what the host holds now. */
export interface DraftLatest {
  readonly text: string
  readonly version: string
}

function textOf(raw: unknown, fallback: string): string {
  return typeof raw === 'string' ? raw : fallback
}

function messageOf(raw: unknown): string {
  return typeof raw === 'string' && raw !== '' ? raw : 'the host failed without a message'
}

/**
 * One open file as the page holds it while it is being edited.
 *
 * The baseline is what the READ returned; the draft is what the user typed. A save sends
 * the baseline's version, so a remote change made after the read comes back as `conflict`
 * instead of being overwritten.
 */
export class Draft {
  private readonly gen = new Generation()
  private base: DraftBaseline
  private draft: string
  private state: DraftPhase = 'clean'
  private latest: DraftLatest | null = null
  private lastMessage: string | null = null

  constructor(baseline: DraftBaseline) {
    this.base = { text: textOf(baseline?.text, ''), version: textOf(baseline?.version, '') }
    this.draft = this.base.text
  }

  /** What the editor shows. */
  get text(): string { return this.draft }

  /** The version the next save names: always the one the page read. */
  get version(): string { return this.base.version }

  /** Whether the draft differs from the baseline at all. */
  get dirty(): boolean { return this.draft !== this.base.text }

  /** clean / dirty / saving / conflict / failed. */
  get phase(): DraftPhase { return this.state }

  /** The host's text when the draft is in conflict, else null. */
  get remoteText(): string | null { return this.state === 'conflict' && this.latest !== null ? this.latest.text : null }

  /** The last failure's message, or null. */
  get message(): string | null { return this.lastMessage }

  /** An edit. Typing the original text back is clean again, not a phantom change. */
  edit(text: string): void {
    this.draft = textOf(text, this.draft)
    if (this.state === 'conflict') return
    this.state = this.dirty ? 'dirty' : 'clean'
    if (this.state === 'clean') this.lastMessage = null
  }

  /**
   * Decide whether to save, and under which version.
   * @returns `none` for a clean draft, `blocked` while a save is in flight or a conflict
   *   waits for an explicit overwrite, else the write to perform with its token.
   */
  decideSave(): SaveDecision {
    if (this.state === 'saving') return { action: 'blocked', why: 'saving' }
    if (this.state === 'conflict') return { action: 'blocked', why: 'conflict' }
    if (!this.dirty) return { action: 'none' }
    if (this.base.version === '') return { action: 'blocked', why: 'no-version' }
    this.state = 'saving'
    this.lastMessage = null
    return { action: 'write', token: this.gen.next(), text: this.draft, version: this.base.version }
  }

  /**
   * Take a save's answer. A reply from an older attempt is dropped.
   * @param token - the token `decideSave` issued for this attempt.
   * @param reply - the host's answer (`{ok, version, code, message}` or a conflict).
   * @returns whether the answer was applied.
   */
  settle(token: number, reply: unknown): boolean {
    if (!this.gen.current(token)) return false
    const answer = (reply ?? {}) as SaveReply
    if (answer.ok === true) {
      this.base = { text: textOf(answer.text, this.draft), version: textOf(answer.version, this.base.version) }
      this.draft = this.base.text
      this.state = 'clean'
      this.latest = null
      this.lastMessage = null
      return true
    }
    const code = typeof answer.code === 'string' ? answer.code : 'unknown'
    if (code === 'conflict') {
      const remoteVersion = textOf(answer.version, '')
      this.latest = remoteVersion === '' ? null : { text: textOf(answer.text, ''), version: remoteVersion }
      this.state = 'conflict'
      this.lastMessage = messageOf(answer.message)
      return true
    }
    this.state = this.dirty ? 'dirty' : 'clean'
    this.lastMessage = messageOf(answer.message)
    return true
  }

  /**
   * Write the draft over the host's text, deliberately.
   * @returns the write to perform, or null when there is no fresh version to name (a
   *   conflict whose reply carried none is never overwritten blind).
   */
  overwrite(): SaveDecision {
    if (this.state !== 'conflict') return null as unknown as SaveDecision
    if (this.latest === null || this.latest.version === '') return { action: 'blocked', why: 'no-version' }
    this.state = 'saving'
    this.lastMessage = null
    return { action: 'write', token: this.gen.next(), text: this.draft, version: this.latest.version }
  }

  /**
   * Discard the draft and adopt what the host answered (reload).
   * @param token - the token of the read this reload belongs to.
   * @param reply - the host's latest read.
   * @returns whether the reload was applied.
   */
  reload(token: number, reply: unknown): boolean {
    if (!this.gen.current(token)) return false
    const answer = (reply ?? {}) as SaveReply
    if (answer.ok !== true) return false
    this.base = { text: textOf(answer.text, ''), version: textOf(answer.version, '') }
    this.draft = this.base.text
    this.state = 'clean'
    this.latest = null
    this.lastMessage = null
    return true
  }

  /** A token for a read that precedes a reload. */
  nextRead(): number { return this.gen.next() }
}
