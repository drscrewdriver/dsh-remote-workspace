/*
 * compat/doctor.ts — the report a Remote `doctor()` is allowed to make.
 *
 * Support is the conjunction of two facts that are checked separately: the
 * services the host actually registered (which decide the family), and whether
 * the host's version sits inside a range this package ships for. Reporting one as
 * if it implied the other is what makes a plugin "work" until the first tool call,
 * so an out-of-range version is refused even when the services look right, and an
 * unknown version string is never interpreted into a family.
 */

import { assess } from './gate.ts'
import { detectFamily, type ServiceProbe } from './family.ts'
import type { Family } from './gate.ts'

export interface DoctorInput {
  /** The host's own version string, reported verbatim. */
  readonly version: string
  /** Whatever can answer "is this service registered?". */
  readonly probe: ServiceProbe
}

export interface DoctorReport {
  readonly dshVersion: string
  readonly family: Family
  readonly supported: boolean
  readonly services: Readonly<Record<string, boolean>>
  /** Absent services of a half pair; empty when a family was found. */
  readonly missing: readonly string[]
}

export function doctorOf(input: DoctorInput): DoctorReport {
  const family = detectFamily(input.probe)
  // `assess` already refuses shapes it cannot read: a version outside both
  // ranges (or one that does not parse) comes back `unsupported`.
  const version = assess(input.version)
  return {
    dshVersion: input.version,
    family: family.family,
    supported: family.supported && version.supported,
    services: family.services,
    missing: family.missing,
  }
}