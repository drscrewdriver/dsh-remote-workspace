/**
 * tsdown build for dsh-remote-workspace: two artifacts.
 *
 * - `lib/index.js`  — host half (Node ESM). Peers stay external.
 * - `lib/client.js` — browser half, a CJS closure factory registered under the
 *   package name; the web module loader composes on that key.
 */
import { builtinModules } from 'node:module'
import type { UserConfig } from 'tsdown'

const ID = '@drscrewdriver/dsh-remote-workspace'

const NODE_BUILTINS = new Set([...builtinModules, ...builtinModules.map(id => `node:${id}`)])

/** Host-provided singletons: never bundle, keep as runtime imports. */
const HOST_EXTERNALS = [
  '@deepseek-ai/cordis',
  /^@deepseek-ai\/dsh-/,
]

/** Browser-side peers the ModuleLoader resolves from the profile. */
const CLIENT_EXTERNALS = [
  'cordis',
  '@deepseek-ai/cordis',
  /^@deepseek-ai\/dsh-client-/,
  'react',
  'react-dom',
  'react/jsx-runtime',
]

const host: UserConfig = {
  entry: { index: 'src/index.ts' },
  outDir: 'lib',
  format: 'esm',
  platform: 'node',
  target: 'node20',
  dts: false,
  sourcemap: true,
  clean: false,
  deps: {
    neverBundle: [...NODE_BUILTINS, /^node:/, ...HOST_EXTERNALS],
  },
  outputOptions: { entryFileNames: 'index.js' },
}

const client: UserConfig = {
  entry: { client: 'src/client/index.ts' },
  outDir: 'lib',
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  tsconfig: 'tsconfig.client.json',
  dts: false,
  sourcemap: true,
  clean: false,
  deps: {
    neverBundle: CLIENT_EXTERNALS,
    alwaysBundle: (id: string) => (CLIENT_EXTERNALS.includes(id) ? undefined : true),
  },
  outputOptions: {
    entryFileNames: 'client.js',
    banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(ID)}, factory: (require) => {`,
    footer: 'return module.exports; } });',
    intro: 'var module = { exports: {} }; var exports = module.exports;',
    codeSplitting: false,
  },
}

export default [host, client]
