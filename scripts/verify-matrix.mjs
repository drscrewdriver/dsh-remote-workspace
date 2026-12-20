#!/usr/bin/env node
/**
 * verify-matrix.mjs -- run the host version matrix and write evidence/matrix.json.
 *
 * Each version gets one cell: doctor, create, bind, read, write. The cell runner
 * is injected (`--runner <module>`); without one the script reports every cell
 * unverified instead of pretending a version passed. A version that did not pass
 * can never enter `verified` -- that list is derived from the cells, never typed
 * by hand.
 *
 *   node scripts/verify-matrix.mjs --versions 0.3.0-alpha.1,0.3.0-rc.4 --runner ./scripts/runners/farm.mjs
 *   node scripts/verify-matrix.mjs --versions 0.2.3-alpha.4 --out evidence/compat.json
 *
 * Exit code is 1 unless EVERY cell passed.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { planMatrix, runMatrixAsync, serialize, REQUIRED_STEPS } from '../src/matrix.ts'

function parseArgs(argv) {
  const opts = { versions: '', runner: '', out: 'evidence/matrix.json', plugin: '@drscrewdriver/dsh-remote-workspace' }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    const value = argv[i + 1]
    if (flag === '--versions') { opts.versions = value ?? ''; i += 1 }
    else if (flag === '--runner') { opts.runner = value ?? ''; i += 1 }
    else if (flag === '--out') { opts.out = value ?? opts.out; i += 1 }
    else if (flag === '--plugin') { opts.plugin = value ?? opts.plugin; i += 1 }
  }
  return opts
}

/** The honest default: no farm, so every step is named and unrun. */
function unconfiguredRunner() {
  return {
    run() {
      return REQUIRED_STEPS.map((name) => ({
        name,
        ok: false,
        detail: 'no farm runner configured -- pass --runner <module exporting run(row)>',
      }))
    },
  }
}

async function loadRunner(path) {
  if (!path) return unconfiguredRunner()
  const mod = await import(pathToFileURL(resolve(path)).href)
  const factory = mod.createRunner ?? mod.default
  if (typeof factory !== 'function') throw new Error(`${path} exports no createRunner()`)
  return factory()
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const versions = opts.versions.split(',').map((v) => v.trim()).filter(Boolean)
  if (versions.length === 0) {
    process.stdout.write('verify-matrix: nothing to run -- pass --versions a,b,c\n')
    process.exit(1)
  }
  let rows
  try {
    rows = planMatrix(versions)
  } catch (error) {
    process.stdout.write(`verify-matrix: ${error.message}\n`)
    process.exit(1)
  }
  const runner = await loadRunner(opts.runner)
  const cells = await runMatrixAsync(rows, runner)
  const evidence = serialize({ plugin: opts.plugin, ranAt: new Date().toISOString(), cells })
  const outPath = resolve(opts.out)
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, `${JSON.stringify(evidence, null, 2)}\n`)

  const lines = []
  for (const cell of cells) {
    const wall = cell.steps.filter((step) => !step.ok)
    const detail = wall.length === 0
      ? `all ${cell.steps.length} steps passed`
      : wall.map((step) => `${step.name}: ${step.detail || 'failed'}`).join('; ')
    lines.push(`${cell.ok ? 'PASS' : 'FAIL'} ${cell.version} (${cell.family}) — ${detail}`)
  }
  const unverified = cells.length - evidence.verified.length
  lines.push(`matrix: ${evidence.verified.length} verified, ${unverified} unverified`)
  lines.push(`evidence: ${outPath}`)
  process.stdout.write(`${lines.join('\n')}\n`)
  process.exit(unverified === 0 ? 0 : 1)
}

await main()
