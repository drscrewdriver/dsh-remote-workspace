/**
 * dsh-remote-workspace — host half.
 *
 * Phase 1 scaffold. The plugin loads and reports its identity; the family probe
 * (`src/compat/family.ts`, Phase 2) decides whether a provider can be mounted.
 * Nothing is registered until that probe returns `supported:true`.
 */
import type { Context } from '@deepseek-ai/cordis'

export const PACKAGE_NAME = '@drscrewdriver/dsh-remote-workspace'

/** Service id the client half and tools resolve. */
export const SERVICE_ID = 'remoteWorkspace'

export const name = 'remote-workspace'

/**
 * Optional peers are mounted through `ctx.inject([...], cb)` later; the static
 * inject list stays empty so a host without exec-host/environment still boots
 * this plugin instead of parking it as pending.
 */
export const inject: string[] = []

export function apply(ctx: Context): void {
  ctx.logger?.info?.(`[remote-workspace] host scaffold loaded (${PACKAGE_NAME})`)
}
