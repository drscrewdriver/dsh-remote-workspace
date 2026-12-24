/*
 * compat/mount.ts — mount the provider only for the family the host actually has.
 *
 * `family.ts` answers which line is installed; this module turns that answer into a
 * decision with a receipt. Three rules keep the decision honest and keep boot cheap:
 *
 *   1. An unsupported family mounts nothing. A half pair or a missing service set is
 *      not a degraded mode to enter -- the plan's provider speaks to one API or none.
 *   2. The provider's static `inject` stays empty. Optional client-side dependencies
 *      (`OPTIONAL_SERVICES`) are soft: each gets its own `ctx.inject([name], cb)`
 *      sub-fibre, so a host missing them still starts this plugin instead of parking
 *      its own fibre as pending forever.
 *   3. Nothing here reads a version string. The version gate lives in `gate.ts` and
 *      doctor reports both facts; a mount decided from a version would "work" until
 *      the first call.
 */

import { detectFamily, EXEC_HOST_SERVICES, EXEC_POLICY_SERVICES, ENVIRONMENT_SERVICES } from './family.ts'
import type { Family } from './family.ts'

/** The service id the client half and the tools resolve. */
export const PROVIDER_NAME = 'remote-workspace-provider'

/** Which pair of host services a mounted provider may lean on. */
export const PROVIDER_SERVICES: Readonly<Record<'modern' | 'compat-0.2', readonly string[]>> = {
  modern: [...new Set([...EXEC_HOST_SERVICES, ...EXEC_POLICY_SERVICES])],
  'compat-0.2': ENVIRONMENT_SERVICES,
}

/**
 * Dependencies the provider can do without, each injected softly on its own fibre.
 * `workspaceRegistry` arrives with Phase 3 (`create()`), `sessions` with Phase 4
 * (session binding); until then a scoped callback simply never fires.
 */
export const OPTIONAL_SERVICES: readonly string[] = ['workspaceRegistry', 'sessions']

/** Why a host got no provider. `unsupported` is a fact about the host, not an error. */
export type MountRefusal = 'unsupported' | 'no-host-plugin' | 'mount-failed'

export interface MountResult {
  readonly mounted: boolean
  readonly family: Family
  /** The services a provider would have used; empty when nothing was mounted for want of a family. */
  readonly services: readonly string[]
  /** Present only when `mounted` is false. */
  readonly reason?: MountRefusal
  /** The provider's own failure message, for `mount-failed` only. */
  readonly error?: string
}

/** The parts of a Cordis context this module touches; structurally typed, never imported as a value. */
export interface MountContext {
  readonly has?: (name: string) => boolean
  readonly plugin?: (plugin: unknown, config?: unknown) => unknown
  readonly inject?: (deps: readonly string[], callback: (scoped: Record<string, unknown>) => void) => unknown
}

/** What a mounted provider accumulates as its optional services appear. */
export interface ProviderState {
  readonly adapters: { service: string; value: unknown }[]
}

export interface Provider {
  readonly name: string
  readonly family: 'modern' | 'compat-0.2'
  readonly services: readonly string[]
  /** Always empty: every dependency this provider tolerates is injected softly. */
  readonly inject: readonly string[]
  apply(ctx: MountContext, state?: ProviderState): void
}

/**
 * The provider for one family. `apply` never awaits anything: awaiting a service here
 * is exactly the pending-fibre bug the plan forbids, so each optional dependency is
 * handed to `ctx.inject` and the apply call returns immediately.
 */
export function providerFor(family: 'modern' | 'compat-0.2'): Provider {
  const state: ProviderState = { adapters: [] }
  return {
    name: PROVIDER_NAME,
    family,
    services: PROVIDER_SERVICES[family],
    inject: [],
    apply(ctx: MountContext, given?: ProviderState): void {
      const sink = given ?? state
      if (typeof ctx.inject !== 'function') return
      for (const service of OPTIONAL_SERVICES) {
        // One fibre per dependency: an absent `workspaceRegistry` must not hold back
        // `sessions`, and neither must keep the provider's own fibre open.
        ctx.inject([service], (scoped) => {
          sink.adapters.push({ service, value: scoped?.[service] })
        })
      }
    },
  }
}

/**
 * Decide and mount. Returns a receipt instead of throwing: a host that cannot host
 * plugins, or a provider that refuses, is a reported outcome -- the caller logs it and
 * the host keeps running.
 */
export function mountProvider(ctx: MountContext): MountResult {
  const family = detectFamily(ctx)
  if (!family.supported || family.family === 'unsupported') {
    return { mounted: false, family: 'unsupported', services: [], reason: 'unsupported' }
  }
  const provider = providerFor(family.family)
  if (typeof ctx.plugin !== 'function') {
    return { mounted: false, family: family.family, services: provider.services, reason: 'no-host-plugin' }
  }
  try {
    ctx.plugin(provider, undefined)
  } catch (error) {
    return {
      mounted: false,
      family: family.family,
      services: provider.services,
      reason: 'mount-failed',
      error: error instanceof Error ? error.message : String(error),
    }
  }
  return { mounted: true, family: family.family, services: provider.services }
}
