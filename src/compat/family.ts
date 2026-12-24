/*
 * compat/family.ts — which host family is actually installed, decided by services.
 *
 * The two supported lines look alike from the outside: 0.2.3-alpha.4 carries
 * `ctx.environments` + `toolEnvironments` (and `EnvironmentFiles`), 0.3 carries
 * `ctx.execHosts` + `toolExecHosts` (and `ExecHostFiles`). The plan fixes the
 * order — exec-host first, environment second, otherwise unsupported — and this
 * module reads nothing else: a version string is never evidence, because a 0.3
 * manifest can be loaded on a host whose services are absent. A half pair is not
 * upgraded into a family; it is unsupported and names the service it lacks.
 */

export const EXEC_HOST_SERVICES = ['execHosts', 'toolExecHosts'] as const
/** alpha.1 pairs the registry with the policy service instead of toolExecHosts. */
export const EXEC_POLICY_SERVICES = ['execHosts', 'execHostPolicy'] as const
export const ENVIRONMENT_SERVICES = ['environments', 'toolEnvironments'] as const

// One Family type for the whole plugin: the version gate already names the same
// two lines, and a second spelling would let a caller match on the wrong one.
export type { Family } from './gate.ts'
import type { Family } from './gate.ts'

/** Anything that can answer "is this service registered?" — a ctx, a registry. */
export interface ServiceProbe {
  readonly has?: (name: string) => boolean
}

export interface FamilyReport {
  readonly family: Family
  readonly supported: boolean
  /** Every service looked for, and what the probe said. */
  readonly services: Readonly<Record<string, boolean>>
  /** The absent partners of any half pair; empty once a family is found. */
  readonly missing: readonly string[]
}

function safeHas(probe: ServiceProbe | null | undefined, name: string): boolean {
  try {
    return probe?.has?.(name) === true
  } catch {
    // A probe that throws tells us nothing about the service; treat it as absent
    // rather than letting detection fail the whole boot.
    return false
  }
}

export function detectFamily(probe: ServiceProbe): FamilyReport {
  const services: Record<string, boolean> = {}
  const allServices = new Set<string>([
    ...EXEC_HOST_SERVICES,
    ...EXEC_POLICY_SERVICES,
    ...ENVIRONMENT_SERVICES,
  ])
  for (const name of allServices) services[name] = safeHas(probe, name)

  const complete = (names: readonly string[]): boolean => names.every((n) => services[n] === true)

  if (complete(EXEC_HOST_SERVICES) || complete(EXEC_POLICY_SERVICES)) {
    return { family: 'modern', supported: true, services, missing: [] }
  }
  if (complete(ENVIRONMENT_SERVICES)) {
    return { family: 'compat-0.2', supported: true, services, missing: [] }
  }

  const missing: string[] = []
  let anyPresent = false
  for (const names of [EXEC_HOST_SERVICES, EXEC_POLICY_SERVICES, ENVIRONMENT_SERVICES]) {
    const present = names.filter((n) => services[n] === true)
    if (present.length === 0) continue
    anyPresent = true
    for (const name of names) if (services[name] !== true) missing.push(name)
  }
  // Nothing registered at all: name every service we looked for, so doctor's
  // `missing` describes the whole gap rather than an empty list that reads as
  // "nothing to report".
  if (!anyPresent) missing.push(...allServices)
  return { family: 'unsupported', supported: false, services, missing }
}

/** The only surface the files layer needs from a family: `readRegular`. */
export interface FilesAdapter {
  readonly readRegular: (...args: never[]) => unknown
}

/**
 * The two families' file services are the same shape and differ only in
 * `readRegular`, so the adapter is a whitelist: one method, bound to its service.
 * Everything else on the service (write/spawn/...) stays unreachable from here —
 * the plan's whole file surface goes through the binding store and `readRegular`.
 */
export function filesAdapterOf(ctx: { files?: unknown } | null | undefined, family: Family): FilesAdapter | null {
  if (family === 'unsupported') return null
  const files = ctx?.files as { readRegular?: unknown } | undefined
  if (!files || typeof files.readRegular !== 'function') return null
  return { readRegular: (files.readRegular as (...a: never[]) => unknown).bind(files) }
}
