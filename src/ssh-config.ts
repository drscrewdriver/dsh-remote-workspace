/**
 * ssh-config.ts -- the hosts a person's own ssh already knows.
 *
 * A stock 0.3 web cell registers `webServer` and `sessions` but no host service, so
 * `listHosts` answered 'no source' and the picker showed an empty list even though the
 * machine has an `~/.ssh/config` full of hosts (findings 14). This module reads that file
 * and ONLY the `Host` aliases: patterns (`*`, `?`), negations (`!name`) and `Match` blocks
 * are skipped, because a pattern is not a host a user can pick, and a negation names what
 * the user does NOT want offered.
 *
 * Nothing else in the file is kept: no `HostName`, no `User`, no `IdentityFile`, no port.
 * The picker's entry carries a name and nothing else, so the reader must not produce more.
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** What the reader answers: the aliases it could name, and why it could not when it failed. */
export interface SshConfigRead {
  readonly hosts: readonly string[]
  /** Set only when the file could not be read; an empty file is not an error. */
  readonly error?: string
}

/** Where the file lives for this machine; `$HOME` on POSIX, `%USERPROFILE%` on Windows. */
export function defaultSshConfigPath(): string {
  return join(homedir(), '.ssh', 'config')
}

/** One line with its comment stripped: `#` starts a comment at line start or after a blank. */
function withoutComment(line: string): string {
  for (let index = 0; index < line.length; index += 1) {
    if (line[index] !== '#') continue
    if (index === 0 || line[index - 1] === ' ' || line[index - 1] === String.fromCharCode(9)) {
      return line.slice(0, index)
    }
  }
  return line
}

/** One token without its surrounding quotes; ssh accepts both quote styles around a value. */
function unquoted(token: string): string {
  const text = token.trim()
  if (text.length >= 2) {
    const first = text[0]
    const last = text[text.length - 1]
    if ((first === '"' && last === '"') || (first === String.fromCharCode(39) && last === first)) {
      return text.slice(1, -1)
    }
  }
  return text
}

/** A literal alias: no pattern metacharacter, no negation, no blank. */
function literalName(token: string): string | null {
  const name = unquoted(token)
  if (name === '') return null
  if (name.includes('*') || name.includes('?')) return null
  if (name.startsWith('!')) return null
  return name
}

/**
 * Read the aliases out of an ssh config's text. Order is the file's order and duplicates
 * collapse to their first appearance: a picker that reorders itself is a race the user sees.
 * @param text - the file's contents.
 * @returns the literal aliases, in file order.
 */
export function parseSshConfig(text: string): string[] {
  const hosts: string[] = []
  const seen = new Set<string>()
  for (const raw of text.split(String.fromCharCode(10))) {
    const line = withoutComment(raw).trim()
    if (line === '') continue
    const [keyword, ...rest] = line.split(/[ \t]+/)
    const head = (keyword ?? '').toLowerCase()
    // `Match` and every other keyword are simply not `Host`: a conditional section's own
    // lines fall through the same branch, so a `Host` block after a `Match` block survives.
    if (head !== 'host') continue
    for (const token of rest) {
      const name = literalName(token)
      if (name === null || seen.has(name)) continue
      seen.add(name)
      hosts.push(name)
    }
  }
  return hosts
}

/**
 * Read this machine's ssh config. A missing file is an empty list, not a failure: plenty of
 * machines have no ssh config at all, and that is a fact the picker can render.
 * @param file - the path to read; defaults to {@link defaultSshConfigPath}.
 * @returns the aliases, or the reason they could not be read.
 */
export function readSshConfig(file: string = defaultSshConfigPath()): SshConfigRead {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    const code = (error as { readonly code?: unknown }).code
    if (code === 'ENOENT') return { hosts: [] }
    return { hosts: [], error: error instanceof Error ? error.message : String(error) }
  }
  return { hosts: parseSshConfig(text) }
}