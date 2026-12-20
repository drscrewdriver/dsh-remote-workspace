/**
 * ssh-search.ts — remote search over the user's own ssh, aligned with what local rg shows.
 *
 * Local search in this product is ripgrep: it respects .gitignore, skips hidden entries and
 * stops at a ceiling. A remote tree must show the SAME facts, not an approximation, so the
 * far side runs `rg` itself instead of a shell glob loop. The query travels as ONE argv with
 * `--` in front and `--fixed-strings` on, so a leading dash can never be read as an option
 * and a regex metacharacter can never become a pattern the user did not ask for.
 *
 * Every wall is a value: the exit code says which one, exactly like the other ssh faces.
 */

/** One line per hit: `path:line:text`, and the ceiling applied on the far side. */
export const SEARCH_SCRIPT = [
  'd=$1',
  'q=$2',
  'limit=$3',
  'cd -- "$d" || exit 3',
  'command -v rg >/dev/null 2>&1 || exit 13',
  'rg --fixed-strings --line-number --no-heading --color never --with-filename --max-columns 400 --max-count 10 -- "$q" . 2>/dev/null | head -n "$limit"',
  'exit 0',
].join(String.fromCharCode(10))

/** How many hits a page asks for by default, and the most it may ask for. */
export const MAX_HITS_DEFAULT = 200
export const MAX_HITS_CEIL = 500

/** The longest query this face accepts; longer is a typing accident, not a search. */
export const MAX_QUERY_LENGTH = 256

const NL = String.fromCharCode(10)
const CONTROL = /[\u0000-\u001f\u007f]/

/** Why a query cannot be sent; `null` means it can. */
export type QueryRefusal = 'empty-query' | 'option-injection' | 'control-char' | 'query-too-long'

/**
 * Decide whether a query may travel to the far side.
 * @param raw - whatever the page sent.
 * @returns the refusal, or `null` when the query is shippable.
 */
export function queryRefusal(raw: unknown): QueryRefusal | null {
  if (typeof raw !== 'string') return 'empty-query'
  const query = raw.trim()
  if (query === '') return 'empty-query'
  if (query.length > MAX_QUERY_LENGTH) return 'query-too-long'
  if (query.startsWith('-')) return 'option-injection'
  if (CONTROL.test(query)) return 'control-char'
  return null
}

/** Keep a requested ceiling inside [1, MAX_HITS_CEIL], defaulting when absent. */
export function clampLimit(limit: unknown): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return MAX_HITS_DEFAULT
  const whole = Math.trunc(limit)
  if (whole < 1) return 1
  return whole > MAX_HITS_CEIL ? MAX_HITS_CEIL : whole
}

/** One hit, as the far side reported it. */
export interface SearchHit {
  readonly path: string
  readonly line: number
  readonly text: string
}

export interface SearchTally {
  readonly hits: readonly SearchHit[]
  readonly truncated: boolean
}

/**
 * Parse `path:line:text` into hits. A malformed line is skipped, never fatal: the far side
 * is a shell, and one odd filename must not empty a whole result.
 * @param text - stdout of SEARCH_SCRIPT.
 * @param limit - the ceiling applied on this side too, so a lying far side stays bounded.
 * @returns the hits and whether anything was cut off.
 */
export function parseSearchOutput(text: string, limit: number = MAX_HITS_DEFAULT): SearchTally {
  const hits: SearchHit[] = []
  let truncated = false
  for (const line of text.split(NL)) {
    if (line === '') continue
    const first = line.indexOf(':')
    if (first <= 0) continue
    const second = line.indexOf(':', first + 1)
    if (second <= first + 1) continue
    const lineNo = Number(line.slice(first + 1, second))
    if (!Number.isInteger(lineNo) || lineNo < 1) continue
    if (hits.length >= limit) {
      truncated = true
      break
    }
    hits.push({ path: line.slice(0, first), line: lineNo, text: line.slice(second + 1) })
  }
  return { hits, truncated }
}

/** Exit codes the script owns; anything else is an unknown wall. */
export const EXIT_SEARCH_CD = 3
export const EXIT_SEARCH_NO_RG = 13
