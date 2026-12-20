#!/usr/bin/env node
/**
 * runners/farm.mjs -- the real matrix runner: one host farm cell per version.
 *
 * It is deliberately thin: it reports what it can prove. A host checkout, an ssh
 * target, or a farm that will not come up yields steps that are NOT ok, which
 * keeps the version out of `verified` rather than promoting it on a guess.
 *
 *   DRS_MATRIX_FARM=<host farm dir> DRS_MATRIX_TARGET=<user@host> node scripts/verify-matrix.mjs \
 *     --versions 0.3.0-rc.4 --runner ./scripts/runners/farm.mjs
 */
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { REQUIRED_STEPS } from '../../src/matrix.ts'

/** The four walls that make a cell unprovable here, each named so the log says which one it hit. */
function wall() {
  const farm = process.env.DRS_MATRIX_FARM ?? ''
  const target = process.env.DRS_MATRIX_TARGET ?? ''
  if (!farm) return 'DRS_MATRIX_FARM is unset: no host farm to start this version in'
  if (!existsSync(resolve(farm))) return `DRS_MATRIX_FARM points at nothing: ${resolve(farm)}`
  if (!target) return 'DRS_MATRIX_TARGET is unset: no ssh target for a remote workspace'
  return ''
}

export function createRunner() {
  return {
    run(row) {
      const blocked = wall()
      if (blocked) {
        return REQUIRED_STEPS.map((name) => ({ name, ok: false, detail: blocked }))
      }
      return REQUIRED_STEPS.map((name) => ({
        name,
        ok: false,
        detail: `not wired yet for ${row.version}: the farm cell runner lands with task_52 (real sshd + e2e)`,
      }))
    },
  }
}
