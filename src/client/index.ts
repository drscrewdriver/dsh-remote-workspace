/**
 * dsh-remote-workspace — browser half (scaffold).
 *
 * Phase 1 registers nothing: the directory-flow slots and the explorer tab
 * arrive in Phase 3/5. The bundle is still emitted so the loader row can be
 * exercised, and the banner id must stay equal to the package name.
 */
export const PACKAGE_NAME = '@drscrewdriver/dsh-remote-workspace'

export const SLOT_ID = 'dsh-remote-workspace'

export function apply(): void {
  /* no browser surface yet */
}
