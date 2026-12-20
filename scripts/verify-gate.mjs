#!/usr/bin/env node
/**
 * verify-gate.mjs — the one local gate every change has to pass.
 *
 * Steps: size (the 1000-line ceiling), build, typecheck, bdd shadow, test
 * shadow, tests. Each step prints PASS/FAIL with its evidence, every step runs
 * even after a failure, and the process exits non-zero when anything failed.
 * A skipped step is a failure, never a pass.
 *
 *   node scripts/verify-gate.mjs                 every step
 *   node scripts/verify-gate.mjs --only size,test
 *   node scripts/verify-gate.mjs --root <dir>     gate another checkout
 */
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = resolve(HERE, '..')
const LINE_LIMIT = 1000
const COUNTED = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.rs', '.ps1', '.sh', '.py'])
const COUNTED_DIRS = ['src', 'scripts', 'test']

function walk(dir, out = []) {
  let entries
  try {
    entries = readdirSync(dir)
  } catch {
    return out
  }
  for (const name of entries) {
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) {
      if (name === 'node_modules' || name === 'lib' || name.startsWith('.')) continue
      walk(full, out)
    } else if (COUNTED.has(name.slice(name.lastIndexOf('.')))) {
      out.push({ path: full, lines: readFileSync(full, 'utf8').split('\n').length })
    }
  }
  return out
}

function sizeStep(root) {
  const files = COUNTED_DIRS.flatMap((d) => walk(join(root, d)))
  if (!files.length) return { ok: false, detail: 'no source files found' }
  const worst = files.reduce((a, b) => (b.lines > a.lines ? b : a))
  const over = files.filter((f) => f.lines > LINE_LIMIT)
  if (over.length) {
    return {
      ok: false,
      detail: over.map((f) => `${relative(root, f.path)} has ${f.lines} lines`).join('; '),
    }
  }
  return { ok: true, detail: `${files.length} file(s), max ${worst.lines} lines (${relative(root, worst.path)})` }
}

function commandStep(root, argv) {
  const r = spawnSync(argv[0], argv.slice(1), { cwd: root, encoding: 'utf8', shell: true })
  const ok = r.status === 0
  const tail = `${r.stdout || ''}${r.stderr || ''}`.trim().split('\n').filter(Boolean).slice(-3).join(' | ')
  return { ok, detail: ok ? tail || 'exit 0' : `exit ${r.status}: ${tail}` }
}

const STEPS = [
  { id: 'size', label: `no file over ${LINE_LIMIT} lines`, run: (root) => sizeStep(root) },
  { id: 'build', label: 'npm run build', run: (root) => commandStep(root, ['npm', 'run', 'build']) },
  { id: 'typecheck', label: 'npm run typecheck', run: (root) => commandStep(root, ['npm', 'run', 'typecheck']) },
  { id: 'bdd', label: 'npm run bdd:check', run: (root) => commandStep(root, ['npm', 'run', 'bdd:check']) },
  { id: 'test-shadow', label: 'npm run test:shadow', run: (root) => commandStep(root, ['npm', 'run', 'test:shadow']) },
  { id: 'test', label: 'npm test', run: (root) => commandStep(root, ['npm', 'test']) },
]

function parseArgs(argv) {
  const opts = { only: null, root: DEFAULT_ROOT }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--only') opts.only = argv[++i].split(',').map((s) => s.trim()).filter(Boolean)
    else if (a === '--root') opts.root = resolve(argv[++i])
    else if (a === '--help' || a === '-h') {
      process.stdout.write('usage: verify-gate.mjs [--only id,id] [--root dir]\n')
      process.exit(0)
    } else {
      process.stderr.write(`verify-gate: unknown argument ${a}\n`)
      process.exit(2)
    }
  }
  return opts
}

export function runGate({ root = DEFAULT_ROOT, only = null } = {}) {
  const selected = only ? STEPS.filter((s) => only.includes(s.id)) : STEPS
  const unknown = only ? only.filter((id) => !STEPS.some((s) => s.id === id)) : []
  const results = []
  for (const step of selected) {
    let r
    try {
      r = step.run(root)
    } catch (e) {
      r = { ok: false, detail: e && e.message ? e.message : String(e) }
    }
    results.push({ ...step, ...r })
  }
  return { results, unknown }
}

function render(results, unknown) {
  const lines = []
  for (const r of results) lines.push(`${r.ok ? 'PASS' : 'FAIL'} ${r.id} — ${r.label}: ${r.detail}`)
  for (const id of unknown) lines.push(`FAIL ${id} — unknown step`)
  const failed = results.filter((r) => !r.ok).length + unknown.length
  lines.push(`verify-gate: ${results.length - (failed - unknown.length)} passed, ${failed} failed`)
  return { text: `${lines.join('\n')}\n`, failed }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2))
  const { results, unknown } = runGate(opts)
  const out = render(results, unknown)
  process.stdout.write(out.text)
  process.exit(out.failed ? 1 : 0)
}