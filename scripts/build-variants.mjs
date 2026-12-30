/**
 * build-variants.mjs -- the compat-0.2 tarball, built from the ONE source tree.
 *
 * The variant is a manifest rewrite plus a copy of the built artefacts, never a second
 * copy of the source: `src/` is not staged at all, so there is exactly one place to fix
 * a bug. Two rules keep it honest:
 *
 *   1. An unknown family is refused before anything is written; a typo must not produce a
 *      tarball that claims a range nobody tested.
 *   2. The modern tree is never mutated. The variant gets its own directory and its own
 *      version (`<base>-compat.<n>`), so publishing the compat line cannot move `latest`.
 *
 * Usage: node scripts/build-variants.mjs --family compat-0.2 --compat 1 --out <dir>
 */
import { mkdir, copyFile, readFile, writeFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The ranges each family accepts, and the only place they are written down. */
export const FAMILY_ENGINES = {
  modern: '>=0.3.0-alpha.1 <0.5.0-0',
  'compat-0.2': '>=0.2.3-alpha.4 <0.3.0-0',
}

/** Paths staged into a variant, relative to the package root. `src/` is deliberately absent. */
export const STAGED_PATHS = [
  'lib',
  'cordis.patch.yml',
  'dsh.plugin.json',
  'LICENSE',
  'README.md',
  'README.zh.md',
  'CHANGELOG.md',
]

/** Directories that would mean the variant carries a second copy of the source. */
export const FORBIDDEN_STAGED = ['src', 'test', 'node_modules']

/**
 * The variant's version. A compat build is always a prerelease of its own line, so it can
 * never satisfy `latest`.
 * @param base - the modern version.
 * @param compat - the compat build number.
 * @returns `<major.minor.patch>-compat.<n>`.
 */
export function variantVersion(base, compat) {
  if (typeof base !== 'string' || base === '') throw new Error('build-variants: the package has no version')
  if (!Number.isInteger(compat) || compat < 1) throw new Error('build-variants: --compat must be a positive integer')
  const core = base.split('-')[0]
  return `${core}-compat.${compat}`
}

/**
 * The variant manifest: the modern one, with the family's range and the variant version.
 * @param pkg - the parsed modern `package.json`.
 * @param options - `family` (a key of FAMILY_ENGINES) and `compat` (the build number).
 * @returns a fresh object; the input is not mutated.
 */
export function variantManifest(pkg, options) {
  const family = options?.family
  const engines = FAMILY_ENGINES[family]
  if (typeof engines !== 'string') {
    throw new Error(`build-variants: unknown family ${String(family)}; expected one of ${Object.keys(FAMILY_ENGINES).join(', ')}`)
  }
  if (family === 'modern') throw new Error('build-variants: modern is the package itself; pick a variant family')
  const copy = JSON.parse(JSON.stringify(pkg ?? {}))
  if (typeof copy.name !== 'string' || copy.name === '') throw new Error('build-variants: the package has no name')
  copy.version = variantVersion(copy.version, options?.compat)
  copy.engines = { ...(copy.engines ?? {}), dsh: engines }
  // The variant ships the built half only: listing `src` would promise a file it does not have.
  copy.files = STAGED_PATHS.filter((entry) => entry !== 'dsh.plugin.json')
  return copy
}

/**
 * The plugin descriptor, version-locked to the variant manifest.
 * @param descriptor - the parsed modern `dsh.plugin.json`.
 * @param version - the variant version.
 * @returns a fresh object carrying the variant version.
 */
export function variantDescriptor(descriptor, version) {
  const copy = JSON.parse(JSON.stringify(descriptor ?? {}))
  copy.version = version
  return copy
}

/**
 * Build the variant into `out`: fail-closed on an unknown family or a forbidden path.
 * @param options - `root`, `out`, `family`, `compat`, `dry`.
 * @returns the written entries, plus the version it staged.
 */
export async function buildVariant(options) {
  const root = resolve(options.root)
  const family = options.family
  const manifest = variantManifest(JSON.parse(await readFile(join(root, 'package.json'), 'utf8')), {
    family,
    compat: options.compat,
  })
  const descriptorPath = join(root, 'dsh.plugin.json')
  if (!existsSync(descriptorPath)) throw new Error('build-variants: dsh.plugin.json is missing; a variant without it is uninstallable')
  const descriptor = variantDescriptor(JSON.parse(await readFile(descriptorPath, 'utf8')), manifest.version)
  for (const forbidden of FORBIDDEN_STAGED) {
    if (STAGED_PATHS.includes(forbidden)) throw new Error(`build-variants: ${forbidden} must never be staged`)
  }
  if (options.dry === true) return { version: manifest.version, out: resolve(options.out), entries: STAGED_PATHS }
  const out = resolve(options.out)
  await rm(out, { recursive: true, force: true })
  await mkdir(out, { recursive: true })
  const entries = []
  for (const entry of STAGED_PATHS) {
    const from = join(root, entry)
    if (!existsSync(from)) continue
    const to = join(out, entry)
    await mkdir(dirname(to), { recursive: true })
    await copyPath(from, to)
    entries.push(entry)
  }
  await writeFile(join(out, 'package.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  if (entries.includes('dsh.plugin.json')) {
    await writeFile(join(out, 'dsh.plugin.json'), JSON.stringify(descriptor, null, 2) + '\n', 'utf8')
  }
  return { version: manifest.version, out, entries: [...entries, 'package.json'] }
}

/** Copy a file or a directory tree, keeping the shape. */
async function copyPath(from, to) {
  const stat = await import('node:fs/promises').then((fs) => fs.stat(from))
  if (stat.isDirectory()) {
    const { readdir } = await import('node:fs/promises')
    await mkdir(to, { recursive: true })
    for (const name of await readdir(from)) await copyPath(join(from, name), join(to, name))
    return
  }
  await copyFile(from, to)
}

async function main() {
  const args = process.argv.slice(2)
  const option = (flag) => {
    const at = args.indexOf(flag)
    return at === -1 ? undefined : args[at + 1]
  }
  const here = dirname(fileURLToPath(import.meta.url))
  const root = resolve(here, '..')
  try {
    const result = await buildVariant({
      root,
      family: option('--family') ?? 'compat-0.2',
      compat: Number(option('--compat') ?? '1'),
      out: option('--out') ?? join(root, 'build', 'variant'),
      dry: args.includes('--dry'),
    })
    console.log(`build-variants: ${result.version} -> ${result.out}`)
    console.log(`build-variants: entries ${result.entries.join(', ')}`)
  } catch (error) {
    console.error(`build-variants: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
