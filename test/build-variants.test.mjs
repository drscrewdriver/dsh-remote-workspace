// build-variants.test.mjs -- the compat-0.2 tarball must be a rewrite, never a fork.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildVariant, variantManifest, variantVersion, FAMILY_ENGINES } from '../scripts/build-variants.mjs'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'rw-variant-'))
  await mkdir(join(root, 'lib'), { recursive: true })
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, 'lib', 'index.js'), 'export const built = true\n')
  await writeFile(join(root, 'src', 'index.ts'), 'export const source = true\n')
  await writeFile(join(root, 'cordis.patch.yml'), 'name: x\n')
  await writeFile(join(root, 'README.md'), '# x\n')
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name: '@drscrewdriver/fixture', version: '0.1.0-alpha.3', files: ['lib', 'src'], engines: { node: '>=22', dsh: FAMILY_ENGINES.modern } }, null, 2),
  )
  await writeFile(join(root, 'dsh.plugin.json'), JSON.stringify({ version: '0.1.0-alpha.3', name: 'fixture' }, null, 2))
  return root
}

test('the variant version is a prerelease of its own line', () => {
  assert.equal(variantVersion('0.1.0-alpha.3', 1), '0.1.0-compat.1')
  assert.throws(() => variantVersion('0.1.0', 0), /positive integer/)
})

test('the variant manifest swaps the range and drops src from files', () => {
  const pkg = { name: 'x', version: '0.1.0', files: ['lib', 'src'], engines: { dsh: FAMILY_ENGINES.modern } }
  const variant = variantManifest(pkg, { family: 'compat-0.2', compat: 2 })
  assert.equal(variant.engines.dsh, FAMILY_ENGINES['compat-0.2'])
  assert.equal(variant.version, '0.1.0-compat.2')
  assert.ok(!variant.files.includes('src'), 'a variant must not claim a source tree it does not ship')
  assert.ok(variant.files.includes('lib'))
  assert.equal(pkg.engines.dsh, FAMILY_ENGINES.modern, 'the input manifest is not mutated')
})

test('an unknown family is refused before anything is written', async () => {
  const root = await fixture()
  const out = join(root, 'out')
  await assert.rejects(() => buildVariant({ root, out, family: 'compat-9', compat: 1 }), /unknown family/)
  await assert.rejects(() => readdir(out), /ENOENT/)
  await rm(root, { recursive: true, force: true })
})

test('a dry run writes nothing at all', async () => {
  const root = await fixture()
  const out = join(root, 'out')
  const result = await buildVariant({ root, out, family: 'compat-0.2', compat: 1, dry: true })
  assert.equal(result.version, '0.1.0-compat.1')
  await assert.rejects(() => readdir(out), /ENOENT/)
  await rm(root, { recursive: true, force: true })
})

test('the built variant carries the manifests and the built half, never src or test', async () => {
  const root = await fixture()
  const before = await readFile(join(root, 'package.json'), 'utf8')
  const out = join(root, 'out')
  await buildVariant({ root, out, family: 'compat-0.2', compat: 3 })
  const staged = await readdir(out)
  assert.deepEqual(staged.sort(), ['README.md', 'cordis.patch.yml', 'dsh.plugin.json', 'lib', 'package.json'])
  assert.ok(!staged.includes('src'), 'src must not be staged')
  const manifest = JSON.parse(await readFile(join(out, 'package.json'), 'utf8'))
  assert.equal(manifest.version, '0.1.0-compat.3')
  assert.equal(manifest.engines.dsh, FAMILY_ENGINES['compat-0.2'])
  const descriptor = JSON.parse(await readFile(join(out, 'dsh.plugin.json'), 'utf8'))
  assert.equal(descriptor.version, manifest.version, 'the two manifests stay in lockstep')
  assert.equal(await readFile(join(root, 'package.json'), 'utf8'), before, 'the modern manifest is untouched')
  await rm(root, { recursive: true, force: true })
})