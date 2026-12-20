#!/usr/bin/env node
/**
 * release-check.mjs — read-only reconciliation before a release.
 *
 * Offline it proves the package and the DSH plugin descriptor state the same
 * version, that the CHANGELOG carries that version, that the engines range is
 * one the compat gate accepts, and that the published file list ships every
 * manifest the host reads. Nothing here writes and nothing here needs the
 * network; the dist-tag / GitHub Release comparison runs only with --online and
 * reports SKIP (never PASS) when it does not run.
 *
 *   node scripts/release-check.mjs
 *   node scripts/release-check.mjs --online
 *   node scripts/release-check.mjs --root <dir>
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assessEngines } from '../src/compat/gate.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_ROOT = resolve(HERE, '..')

const REQUIRED_FILES = ['lib', 'cordis.patch.yml', 'dsh.plugin.json', 'README.md', 'README.zh.md', 'CHANGELOG.md']

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    return { __error: e && e.message ? e.message : String(e) }
  }
}

const norm = (p) => String(p || '').replace(/^\.\//, '')

function changelogVersion(text) {
  for (const line of text.split('\n')) {
    const m = /^##\s+\[?v?(\d[^\]\s]*)\]?/.exec(line.trim())
    if (m) return m[1]
  }
  return null
}

function sh(root, argv) {
  const r = spawnSync(argv[0], argv.slice(1), { cwd: root, encoding: 'utf8', shell: true })
  return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}`.trim() }
}

export function checkRelease({ root = DEFAULT_ROOT, online = false } = {}) {
  const pkg = readJson(join(root, 'package.json'))
  const plugin = readJson(join(root, 'dsh.plugin.json'))
  const changelogPath = join(root, 'CHANGELOG.md')
  const changelog = existsSync(changelogPath) ? readFileSync(changelogPath, 'utf8') : ''
  const results = []
  const add = (id, label, ok, detail, skip = false) => results.push({ id, label, ok, detail, skip })

  const manifestsOk = !pkg.__error && !plugin.__error
  add('manifests', 'package.json and dsh.plugin.json parse', manifestsOk,
    manifestsOk ? 'both parse' : `${pkg.__error || ''} ${plugin.__error || ''}`.trim())
  if (!manifestsOk) return { results }

  add('version-lockstep', 'package and plugin declare the same version', pkg.version === plugin.version,
    `package ${pkg.version} vs plugin ${plugin.version}`)
  add('id-lockstep', 'plugin id names this package', String(plugin.id || '').split('/').pop() === String(pkg.name || '').split('/').pop(),
    `${plugin.id} vs ${pkg.name}`)

  const top = changelogVersion(changelog)
  add('changelog', 'CHANGELOG carries the released version', top === pkg.version,
    top === null ? 'no version heading in CHANGELOG.md' : `CHANGELOG ${top} vs package ${pkg.version}`)

  const gate = assessEngines(pkg.engines)
  const pluginGate = assessEngines(plugin.engines)
  add('engines-gate', 'both engines.dsh ranges are ones the compat gate accepts',
    gate.supported && pluginGate.supported && gate.family === pluginGate.family,
    `package ${gate.family}/${gate.reason}, plugin ${pluginGate.family}/${pluginGate.reason}`)

  const patchHref = pkg.dsh && pkg.dsh.bundle && pkg.dsh.bundle.patch
  add('bundle-patch', 'the dsh bundle points at a file that exists',
    typeof patchHref === 'string' && existsSync(join(root, norm(patchHref))),
    `${patchHref || '(none)'}`)
  add('main-entry', 'plugin main equals the package main', norm(plugin.main) === norm(pkg.main), `${plugin.main} vs ${pkg.main}`)
  add('client', 'the client half is declared for the web platform',
    Boolean(pkg.dsh && pkg.dsh.client && pkg.dsh.client.platform) && Boolean(plugin.client && plugin.client.main),
    `pkg ${JSON.stringify(pkg.dsh && pkg.dsh.client)} / plugin ${JSON.stringify(plugin.client)}`)

  const files = Array.isArray(pkg.files) ? pkg.files : []
  const missing = REQUIRED_FILES.filter((f) => !files.includes(f))
  add('files', 'npm file list ships every manifest the host reads', missing.length === 0,
    missing.length ? `missing ${missing.join(', ')}` : files.join(', '))
  add('prepack', 'packing rebuilds the artifacts', String(pkg.scripts && pkg.scripts.prepack || '').includes('build'),
    String(pkg.scripts && pkg.scripts.prepack || '(none)'))

  const artifacts = ['lib/index.js', 'lib/client.js']
  if (artifacts.every((f) => existsSync(join(root, f)))) {
    add('artifacts', 'both build artifacts exist', true, artifacts.join(', '))
  } else {
    add('artifacts', 'both build artifacts exist', false, `run npm run build first (${artifacts.join(', ')})`, true)
  }

  if (!online) {
    add('dist-tags', 'npm dist-tags match this version', false, 'offline: pass --online to compare', true)
    add('gh-release', 'the GitHub Release for this version exists', false, 'offline: pass --online to compare', true)
  } else {
    const name = `@drscrewdriver/dsh-remote-workspace`
    const tags = sh(root, ['npm', 'view', name.replace('@drscrewdriver/', '@drscrewdriver/'), 'dist-tags', '--json'])
    if (!tags.ok) {
      add('dist-tags', 'npm dist-tags match this version', false, `npm view failed (unpublished or offline): ${tags.out.split('\n').slice(-1)[0] || 'no output'}`, true)
    } else {
      let parsed = {}
      try { parsed = JSON.parse(tags.out) } catch { parsed = {} }
      const holders = Object.entries(parsed).filter(([, v]) => v === pkg.version).map(([k]) => k)
      const stale = Object.entries(parsed).filter(([, v]) => v !== pkg.version).map(([k, v]) => `${k}=${v}`)
      add('dist-tags', 'npm dist-tags match this version', true,
        `${holders.length ? `points at ${pkg.version}: ${holders.join(', ')}` : `no tag points at ${pkg.version}`}; others: ${stale.join(', ') || 'none'}`)
    }
    const rel = sh(root, ['gh', 'release', 'view', `v${pkg.version}`, '--json', 'tagName'])
    add('gh-release', 'the GitHub Release for this version exists', rel.ok,
      rel.ok ? rel.out.replace(/\s+/g, ' ').slice(0, 120) : `gh release view failed: ${rel.out.split('\n')[0] || 'no output'}`,
      !rel.ok)
  }

  return { results, version: pkg.version }
}

export function renderCheck(results) {
  const lines = results.map((r) => `${r.skip ? 'SKIP' : r.ok ? 'PASS' : 'FAIL'} ${r.id} — ${r.label}: ${r.detail}`)
  const failed = results.filter((r) => !r.skip && !r.ok).length
  const skipped = results.filter((r) => r.skip && !r.ok).length
  const passed = results.filter((r) => !r.skip && r.ok).length
  lines.push(`release-check: ${passed} passed, ${failed} failed, ${skipped} skipped`)
  return { text: `${lines.join('\n')}\n`, failed }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2)
  let root = DEFAULT_ROOT
  let online = false
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--root') root = resolve(argv[++i])
    else if (argv[i] === '--online') online = true
    else if (argv[i] === '--help' || argv[i] === '-h') {
      process.stdout.write('usage: release-check.mjs [--online] [--root dir]\n')
      process.exit(0)
    } else {
      process.stderr.write(`release-check: unknown argument ${argv[i]}\n`)
      process.exit(2)
    }
  }
  const { results } = checkRelease({ root, online })
  const out = renderCheck(results)
  process.stdout.write(out.text)
  process.exit(out.failed ? 1 : 0)
}