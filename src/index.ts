/**
 * dsh-remote-workspace — host half.
 *
 * Phase 2: the plugin consults the family probe and mounts a provider only for a
 * family the host actually has (`src/compat/mount.ts`). A host with no matching
 * services gets a receipt, not a throw, and the static `inject` list stays empty so
 * a missing optional peer never parks this row as pending.
 */
import type { Context } from '@deepseek-ai/cordis'
import { mountProvider, type MountContext } from './compat/mount.ts'

export const PACKAGE_NAME = '@drscrewdriver/dsh-remote-workspace'

/** Service id the client half and tools resolve. */
export const SERVICE_ID = 'remoteWorkspace'

export const name = 'remote-workspace'

/**
 * Optional peers are mounted through `ctx.inject([...], cb)` inside the provider; the
 * static inject list stays empty so a host without exec-host/environment still boots
 * this plugin instead of parking it as pending.
 */
export const inject: string[] = []

export function apply(ctx: Context): void {
  // The mount decision is a value, not an exception: an unsupported family is a
  // reported fact, and the host keeps running.
  const result = mountProvider(ctx as unknown as MountContext)
  const detail = result.reason ? `, reason=${result.reason}` : ''
  const message = `[remote-workspace] ${result.mounted ? 'provider mounted' : 'no provider'} (family=${result.family}${detail})`
  ctx.logger?.info?.(message)
}
