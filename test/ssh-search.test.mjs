// ssh-search.test.mjs -- remote search is rg on the far side, and the query is DATA.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  clampLimit,
  MAX_HITS_CEIL,
  MAX_HITS_DEFAULT,
  parseSearchOutput,
  queryRefusal,
  SEARCH_SCRIPT,
} from '../src/ssh-search.ts'
import { createSshFilesAdapter } from '../src/ssh-files.ts'
import { searchFiles } from '../src/files.ts'

const NL = String.fromCharCode(10)

function runner(result) {
  const calls = []
  const run = async (spec) => {
    calls.push(spec)
    return typeof result === 'function' ? result(spec) : result
  }
  return { run, calls }
}

test('the query travels as an argv, never as script text', async () => {
  // The one rule that keeps a search from becoming a command.
  assert.equal(SEARCH_SCRIPT.includes('$('), false)
  assert.equal(SEARCH_SCRIPT.includes('${'), false)
  assert.match(SEARCH_SCRIPT, /--fixed-strings/)
  assert.match(SEARCH_SCRIPT, /-- "\$q"/)
  const file = await readFile(new URL('../src/ssh-search.ts', import.meta.url), 'utf8')
  assert.match(file, /--fixed-strings/, 'the fixed-string flag stays on the far side')
})

test('queryRefusal: a dash, a control character, or an empty box never ships', () => {
  assert.equal(queryRefusal(''), 'empty-query')
  assert.equal(queryRefusal('   '), 'empty-query')
  assert.equal(queryRefusal(undefined), 'empty-query')
  assert.equal(queryRefusal('-rf /'), 'option-injection')
  assert.equal(queryRefusal('a' + String.fromCharCode(0) + 'b'), 'control-char')
  assert.equal(queryRefusal('a'.repeat(257)), 'query-too-long')
  assert.equal(queryRefusal('needle'), null)
})

test('clampLimit keeps a page inside the ceiling, and defaults when silent', () => {
  assert.equal(clampLimit(undefined), MAX_HITS_DEFAULT)
  assert.equal(clampLimit(-5), 1)
  assert.equal(clampLimit(0), 1)
  assert.equal(clampLimit(50), 50)
  assert.equal(clampLimit(9999), MAX_HITS_CEIL)
  assert.equal(clampLimit(Number.NaN), MAX_HITS_DEFAULT)
})

test('parseSearchOutput: path:line:text, a malformed line skipped, a ceiling flagged', () => {
  const text = ['src/a.ts:3:const x = 1', 'bad line without separator', 'src/b.ts:0:zero', 'src/c.ts:12:needle'].join(NL)
  const tally = parseSearchOutput(text, 5)
  assert.deepEqual(tally.hits, [
    { path: 'src/a.ts', line: 3, text: 'const x = 1' },
    { path: 'src/c.ts', line: 12, text: 'needle' },
  ])
  assert.equal(tally.truncated, false)
  const capped = parseSearchOutput([...Array(6)].map((_, i) => 'f.ts:' + (i + 1) + ':x').join(NL), 3)
  assert.equal(capped.hits.length, 3)
  assert.equal(capped.truncated, true)
})

test('the adapter hands the far side the directory, the query and the ceiling', async () => {
  const fake = runner({ code: 0, stdout: 'src/a.ts:2:needle' + NL, stderr: '', cancelled: false })
  const adapter = createSshFilesAdapter('h', { runner: fake.run })
  const tally = await adapter.search('/data/proj', '  needle  ', { limit: 12 })
  assert.deepEqual(fake.calls[0].args, ['/data/proj', 'needle', '12'])
  assert.equal(fake.calls[0].script, SEARCH_SCRIPT)
  assert.deepEqual(tally.hits, [{ path: 'src/a.ts', line: 2, text: 'needle' }])
})

test('the adapter names each wall: no rg, no directory, cancelled', async () => {
  const noRg = createSshFilesAdapter('h', { runner: runner({ code: 13, stdout: '', stderr: '', cancelled: false }).run })
  await assert.rejects(() => noRg.search('/d', 'x'), (e) => e.code === 'unavailable')
  const noDir = createSshFilesAdapter('h', { runner: runner({ code: 3, stdout: '', stderr: 'no such dir', cancelled: false }).run })
  await assert.rejects(() => noDir.search('/d', 'x'), (e) => e.code === 'ENOENT')
  const cancelled = createSshFilesAdapter('h', { runner: runner({ code: 0, stdout: '', stderr: '', cancelled: true }).run })
  await assert.rejects(() => cancelled.search('/d', 'x'), (e) => e.code === 'cancelled')
  await assert.rejects(() => noRg.search('/d', '-rf /'), (e) => e.code === 'refused')
})

test('searchFiles keeps the binding: outside the root is refused before any host call', async () => {
  const fake = runner({ code: 0, stdout: '', stderr: '', cancelled: false })
  const adapter = createSshFilesAdapter('h', { runner: fake.run })
  const outside = await searchFiles(adapter, { host: 'h', root: '/data/proj', path: '/data/proj/../../etc', query: 'root' })
  assert.equal(outside.ok, false)
  assert.equal(outside.code, 'outside-root')
  assert.equal(fake.calls.length, 0)
  const badQuery = await searchFiles(adapter, { host: 'h', root: '/data/proj', path: '/data/proj', query: '--upload-pack=calc' })
  assert.equal(badQuery.ok, false)
  assert.equal(badQuery.code, 'refused')
})

test('searchFiles answers a hit list it has checked itself', async () => {
  const stdout = ['/etc/passwd:3:root:x:0:0', 'ok.ts:2:needle'].join(NL) + NL
  const adapter = createSshFilesAdapter('h', { runner: runner({ code: 0, stdout, stderr: '', cancelled: false }).run })
  const result = await searchFiles(adapter, { host: 'h', root: '/data/proj', path: '/data/proj', query: 'needle' })
  assert.equal(result.ok, true)
  // A hit whose path is absolute is an escape attempt, not a result: it is dropped.
  assert.deepEqual(result.hits, [{ path: 'ok.ts', line: 2, text: 'needle' }])
  assert.equal(result.truncated, false)
})

test('a host without the search face is a capability wall, not an empty result', async () => {
  const result = await searchFiles({}, { host: 'h', root: '/data/proj', path: '/data/proj', query: 'x' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'unsupported-host')
})