/*
 * compat/gate.ts — which host family a `dsh` version belongs to.
 *
 * `engines.dsh` is read by two resolvers that disagree about prereleases: npm
 * runs semver with `includePrerelease:false` (a prerelease only satisfies a
 * comparator set when some comparator names the same major.minor.patch), while
 * the DSH loader resolves with `includePrerelease:true`. A version one accepts
 * and the other rejects is a version this package claims but cannot boot on,
 * so a family is only reported when both resolutions agree — and only for the
 * two ranges the plan names. Unknown shapes are `unsupported`, never guessed.
 */

export type Family = 'modern' | 'compat-0.2' | 'unsupported'

/** modern line: the 0.3 tree (alpha.1 and later, below 0.4). */
export const MODERN_RANGE = '>=0.3.0-alpha.1 <0.4.0-0'
/** compat line: the 0.2 tree from alpha.4 up to (not including) 0.3. */
export const COMPAT_RANGE = '>=0.2.3-alpha.4 <0.3.0-0'

export interface ParsedVersion {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly prerelease: (string | number)[]
}

const VERSION_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

export function parseVersion(raw: string): ParsedVersion | null {
  const m = VERSION_RE.exec(raw.trim())
  if (!m) return null
  const pre = m[4] ? m[4].split('.').map((id) => (/^\d+$/.test(id) ? Number(id) : id)) : []
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), prerelease: pre }
}

function compareIdentifier(a: string | number, b: string | number): number {
  if (typeof a === 'number' && typeof b === 'number') return a === b ? 0 : a < b ? -1 : 1
  if (typeof a === 'number') return -1
  if (typeof b === 'number') return 1
  return a === b ? 0 : a < b ? -1 : 1
}

export function compareVersions(a: ParsedVersion, b: ParsedVersion): number {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1
  // A release outranks any prerelease of the same tuple.
  if (!a.prerelease.length && !b.prerelease.length) return 0
  if (!a.prerelease.length) return 1
  if (!b.prerelease.length) return -1
  const len = Math.max(a.prerelease.length, b.prerelease.length)
  for (let i = 0; i < len; i += 1) {
    const ai = a.prerelease[i]
    const bi = b.prerelease[i]
    if (ai === undefined) return -1
    if (bi === undefined) return 1
    const d = compareIdentifier(ai, bi)
    if (d !== 0) return d
  }
  return 0
}

interface Comparator {
  readonly op: '>=' | '<'
  readonly version: ParsedVersion
}

/** Only the `>=X <Y` shape the manifests use; anything else is null. */
export function parseRange(range: string): Comparator[] | null {
  const parts = range.trim().split(/\s+/)
  const out: Comparator[] = []
  for (const part of parts) {
    const m = /^(>=|<)(.+)$/.exec(part)
    if (!m) return null
    const version = parseVersion(m[2])
    if (!version) return null
    out.push({ op: m[1] === '>=' ? '>=' : '<', version })
  }
  return out.length ? out : null
}

export interface SatisfyOptions { readonly includePrerelease: boolean }

export function satisfies(range: string, version: string, opts: SatisfyOptions): boolean {
  const comparators = parseRange(range)
  const parsed = parseVersion(version)
  if (!comparators || !parsed) return false
  for (const c of comparators) {
    const d = compareVersions(parsed, c.version)
    if (c.op === '>=' && d < 0) return false
    if (c.op === '<' && d >= 0) return false
  }
  if (parsed.prerelease.length && !opts.includePrerelease) {
    const sameTuple = comparators.some((c) =>
      c.version.prerelease.length > 0 &&
      c.version.major === parsed.major &&
      c.version.minor === parsed.minor &&
      c.version.patch === parsed.patch)
    if (!sameTuple) return false
  }
  return true
}

export interface Resolution {
  readonly npm: boolean
  readonly loader: boolean
  /** Both resolvers accept (or both reject) this version. */
  readonly agreed: boolean
}

export interface Verdict {
  readonly version: string
  readonly modern: Resolution
  readonly compat: Resolution
  readonly family: Family
  readonly supported: boolean
}

function resolve(range: string, version: string): Resolution {
  const npm = satisfies(range, version, { includePrerelease: false })
  const loader = satisfies(range, version, { includePrerelease: true })
  return { npm, loader, agreed: npm === loader }
}

export function assess(version: string): Verdict {
  const modern = resolve(MODERN_RANGE, version)
  const compat = resolve(COMPAT_RANGE, version)
  let family: Family = 'unsupported'
  if (modern.agreed && modern.loader) family = 'modern'
  else if (compat.agreed && compat.loader) family = 'compat-0.2'
  return { version, modern, compat, family, supported: family !== 'unsupported' }
}

export type ShapeReason = 'declared' | 'unknown-shape' | 'unknown-range'

export interface ShapeVerdict {
  readonly family: Family
  readonly supported: boolean
  readonly reason: ShapeReason
}

/** What a manifest's `engines` block declares — never what we hope it means. */
export function assessEngines(engines: unknown): ShapeVerdict {
  if (typeof engines !== 'object' || engines === null) {
    return { family: 'unsupported', supported: false, reason: 'unknown-shape' }
  }
  const dsh = (engines as Record<string, unknown>).dsh
  if (typeof dsh !== 'string') {
    return { family: 'unsupported', supported: false, reason: 'unknown-shape' }
  }
  if (dsh === MODERN_RANGE) return { family: 'modern', supported: true, reason: 'declared' }
  if (dsh === COMPAT_RANGE) return { family: 'compat-0.2', supported: true, reason: 'declared' }
  return { family: 'unsupported', supported: false, reason: 'unknown-range' }
}