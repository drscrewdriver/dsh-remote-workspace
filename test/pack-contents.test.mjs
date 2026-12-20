// pack-contents.test.mjs -- what ships is what we said ships.
//
// `npm pack` is the last gate before a release: a tarball that lost its
// plugin descriptor, its built client half, or that dragged `test/` along
// would install into a host that then shows nothing (or worse, shows a
// half-built plugin). This suite packs the real tree, reads the archive
// back with tar, and pins the rules on the bytes rather than on the
// manifest's good intentions.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const WIN = process.platform === 'win32'

// Everything a host needs to load the plugin, and nothing it does not.
const REQUIRED = [
  'package/package.json',
  'package/dsh.plugin.json',
  'package/cordis.patch.yml',
  'package/lib/index.js',
  'package/lib/client.js',
  'package/CHANGELOG.md',
  'package/README.md',
  'package/README.zh.md',
  'package/LICENSE'
]

// A tarball carrying any of these would ship our own test fixtures, the
// gate scripts, the BDD shadows or a dotfile straight to users.
const FORBIDDEN = [
  'package/test/',
  'package/scripts/',
  'package/bdd/',
  'package/node_modules/',
  'package/.agents/'
]

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: 'utf8',
    shell: WIN && cmd === 'npm',
    ...opts
  })
  const stdout = r.stdout || ''
  return { status: r.status, stdout, stderr: r.stderr || '', out: `${stdout}${r.stderr || ''}` }
}

function packInto(dest) {
  const r = run('npm', ['pack', '--pack-destination', dest, '--loglevel=silent'])
  assert.equal(r.status, 0, r.out)
  const tgz = readdirSync(dest).filter((f) => f.endsWith('.tgz'))
  assert.equal(tgz.length, 1, `one tarball expected, got ${tgz.join(', ')}`)
  return { file: join(dest, tgz[0]), name: tgz[0] }
}

function entriesOf(tgz) {
  const r = run('tar', ['-tzf', tgz])
  assert.equal(r.status, 0, r.out)
  return r.stdout.split('\n').map((s) => s.trim()).filter(Boolean)
}

function readFrom(tgz, path) {
  const r = run('tar', ['-xzOf', tgz, path])
  assert.equal(r.status, 0, r.out)
  return r.stdout
}

// The rules, as a pure function: the real tarball and every fake one go
// through the same door, so a rule that cannot fail is visible here.
function problemsWith(entries, manifest, fileName, declared) {
  const problems = []
  for (const path of REQUIRED) {
    if (!entries.includes(path)) problems.push(`missing ${path}`)
  }
  for (const entry of entries) {
    if (!entry.startsWith('package/')) problems.push(`entry outside package/: ${entry}`)
    for (const bad of FORBIDDEN) {
      if (entry.startsWith(bad)) problems.push(`forbidden ${entry}`)
    }
  }
  if (manifest.name !== declared.name) problems.push(`name drifted: ${manifest.name}`)
  if (manifest.version !== declared.version) problems.push(`version drifted: ${manifest.version} != ${declared.version}`)
  if (!fileName.endsWith(`-${declared.version}.tgz`)) problems.push(`tarball name carries another version: ${fileName}`)
  for (const rel of declared.sources) {
    if (!entries.includes(`package/${rel}`)) problems.push(`declared source not shipped: ${rel}`)
  }
  return problems
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (entry.isFile()) out.push(full.slice(ROOT.length + 1).split('\\').join('/'))
  }
  return out
}

const disk = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const declared = { name: disk.name, version: disk.version, sources: walk(join(ROOT, 'src')) }

test('the packed tarball carries the manifest, both halves, and no test-bed', () => {
  const dest = mkdtempSync(join(tmpdir(), 'pack-real-'))
  const { file, name } = packInto(dest)
  const entries = entriesOf(file)
  const manifest = JSON.parse(readFrom(file, 'package/package.json'))
  const problems = problemsWith(entries, manifest, name, declared)
  assert.deepEqual(problems, [], `tarball ${name} has ${entries.length} entries\n${problems.join('\n')}`)
  assert.ok(entries.length > 20, `only ${entries.length} entries shipped`)
})

test('the rule reddens when the descriptor stops shipping', () => {
  const entries = ['package/package.json', 'package/lib/index.js', 'package/lib/client.js']
  const problems = problemsWith(entries, disk, 'x-0.1.0-alpha.0.tgz', declared)
  assert.ok(problems.some((p) => p === 'missing package/dsh.plugin.json'), problems.join('\n'))
})

test('the rule reddens when a test file rides along', () => {
  const entries = [...REQUIRED, 'package/test/bindings.test.mjs']
  const problems = problemsWith(entries, disk, `x-${disk.version}.tgz`, declared)
  assert.ok(problems.some((p) => p.startsWith('forbidden package/test/')), problems.join('\n'))
})

test('the rule reddens when a declared source is left out', () => {
  const entries = REQUIRED.filter((e) => e !== 'package/lib/client.js')
  const problems = problemsWith(entries, disk, `x-${disk.version}.tgz`, { ...declared, sources: [] })
  assert.ok(problems.includes('missing package/lib/client.js'), problems.join('\n'))
  const withSource = problemsWith([...entries, 'package/package.json'], disk, `x-${disk.version}.tgz`, {
    ...declared,
    sources: ['src/index.ts']
  })
  assert.ok(withSource.includes('declared source not shipped: src/index.ts'), withSource.join('\n'))
})

test('the rule reddens when the tarball name or manifest drifts from the version', () => {
  const entries = [...REQUIRED]
  const stale = { ...disk, version: '9.9.9' }
  const problems = problemsWith(entries, stale, `x-${disk.version}.tgz`, declared)
  assert.ok(problems.includes(`version drifted: 9.9.9 != ${disk.version}`), problems.join('\n'))
  const named = problemsWith(entries, disk, 'x-9.9.9.tgz', declared)
  assert.ok(named.some((p) => p.startsWith('tarball name carries another version')), named.join('\n'))
  assert.deepEqual(problemsWith(entries, disk, `x-${disk.version}.tgz`, { ...declared, sources: [] }), [])
})

test('a hand-built archive of the same shape passes, so the rules read bytes not paths', () => {
  const stage = mkdtempSync(join(tmpdir(), 'pack-fake-'))
  const pkg = join(stage, 'package')
  mkdirSync(join(pkg, 'lib'), { recursive: true })
  writeFileSync(join(pkg, 'package.json'), JSON.stringify(disk))
  for (const path of REQUIRED) {
    if (path === 'package/package.json') continue
    mkdirSync(dirname(join(stage, path)), { recursive: true })
    writeFileSync(join(stage, path), 'x')
  }
  const tgz = join(stage, `fake-${disk.version}.tgz`)
  const made = run('tar', ['-czf', tgz, '-C', stage, 'package'])
  assert.equal(made.status, 0, made.out)
  const squash = { ...declared, sources: [] }
  assert.deepEqual(problemsWith(entriesOf(tgz), disk, `fake-${disk.version}.tgz`, squash), [])
})
