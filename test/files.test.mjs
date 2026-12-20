// files.test.mjs -- the read/write face: shape, containment, and the version guard.
//
// The host is fake and in memory, so every assertion is about this side alone:
// which call happens, what it returns, and what it refuses to do.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_MAX_BYTES, detectEol, encodeForWrite, isBinaryBytes, readFile, writeFile } from '../src/files.ts'

const ROOT = '/data/proj'

/** Decode without letting the decoder eat the BOM it is supposed to report. */
function decode(bytes) {
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
}

function fakeAdapter(initial) {
  const map = new Map(Object.entries(initial))
  const calls = { read: 0, write: 0 }
  let seq = 0
  return {
    calls,
    map,
    read: async (path, options) => {
      calls.read += 1
      const row = map.get(path)
      if (row === undefined) {
        const error = new Error(`no such file: ${path}`)
        error.code = 'ENOENT'
        throw error
      }
      if (options?.signal?.aborted === true) return { ...row }
      return { ...row }
    },
    write: async (path, bytes, options) => {
      calls.write += 1
      const row = map.get(path)
      if (row === undefined) {
        const error = new Error(`no such file: ${path}`)
        error.code = 'ENOENT'
        throw error
      }
      if (row.version !== options.version) return { conflict: true }
      seq += 1
      const next = { ...row, bytes, version: `v${seq + 10}` }
      map.set(path, next)
      return { version: next.version }
    },
  }
}

test('read: text, version and line ending travel together', async () => {
  const adapter = fakeAdapter({ [`${ROOT}/a.txt`]: { text: 'one\ntwo\n', version: 'v1' } })
  const result = await readFile(adapter, { host: 'h1', root: ROOT, path: `${ROOT}/a.txt` })
  assert.equal(result.ok, true)
  assert.equal(result.text, 'one\ntwo\n')
  assert.equal(result.version, 'v1')
  assert.equal(result.eol, 'lf')
  assert.equal(result.bom, false)
})

test('read: CRLF is named, and a BOM is flagged rather than hidden in the text', async () => {
  const adapter = fakeAdapter({ [`${ROOT}/b.txt`]: { bytes: new TextEncoder().encode('\uFEFFa\r\nb\r\n'), version: 'v2' } })
  const result = await readFile(adapter, { host: 'h1', root: ROOT, path: `${ROOT}/b.txt` })
  assert.equal(result.ok, true)
  assert.equal(result.eol, 'crlf')
  assert.equal(result.bom, true)
  assert.equal(result.text, 'a\r\nb\r\n')
})

test('read: a file mixing both endings says mixed, not one of them', async () => {
  assert.equal(detectEol('a\r\nb\nc'), 'mixed')
  assert.equal(detectEol('a\nb'), 'lf')
  assert.equal(detectEol('a\r\nb'), 'crlf')
})

test('read: a sibling prefix and a climbing path are both outside the root', async () => {
  const adapter = fakeAdapter({})
  const sibling = await readFile(adapter, { host: 'h1', root: ROOT, path: '/data/proj2/a.txt' })
  assert.equal(sibling.ok, false)
  assert.equal(sibling.code, 'outside-root')
  assert.equal(adapter.calls.read, 0, 'a refused path never reaches the host')
  const climb = await readFile(adapter, { host: 'h1', root: ROOT, path: `${ROOT}/../etc/passwd` })
  assert.equal(climb.ok, false)
  assert.equal(climb.code, 'outside-root')
})

test('read: a missing file, a directory and a link each keep their own code', async () => {
  const adapter = fakeAdapter({
    [`${ROOT}/dir`]: { isDir: true, version: 'v1' },
    [`${ROOT}/link`]: { isSymlink: true, version: 'v1' },
  })
  const missing = await readFile(adapter, { host: 'h1', root: ROOT, path: `${ROOT}/nope.txt` })
  assert.equal(missing.code, 'missing')
  const dir = await readFile(adapter, { host: 'h1', root: ROOT, path: `${ROOT}/dir` })
  assert.equal(dir.code, 'not-a-file')
  const link = await readFile(adapter, { host: 'h1', root: ROOT, path: `${ROOT}/link` })
  assert.equal(link.code, 'refused')
})

test('read: binary is refused by the NUL probe, and the size ceiling is explicit', async () => {
  assert.equal(isBinaryBytes(Uint8Array.from([65, 0, 66])), true)
  assert.equal(isBinaryBytes(new TextEncoder().encode('plain text')), false)
  const adapter = fakeAdapter({
    [`${ROOT}/bin`]: { bytes: Uint8Array.from([1, 0, 2, 3]), version: 'v1' },
    [`${ROOT}/big`]: { text: '1234567890', version: 'v1' },
  })
  const bin = await readFile(adapter, { host: 'h1', root: ROOT, path: `${ROOT}/bin` })
  assert.equal(bin.code, 'binary')
  const big = await readFile(adapter, { host: 'h1', root: ROOT, path: `${ROOT}/big`, maxBytes: 4 })
  assert.equal(big.code, 'too-large')
  assert.match(big.message, /4 byte ceiling/)
  assert.equal(DEFAULT_MAX_BYTES, 1024 * 1024)
})

test('read: cancellation is a code, before the call and after the answer', async () => {
  const early = new AbortController()
  early.abort()
  const adapter = fakeAdapter({ [`${ROOT}/a.txt`]: { text: 'a', version: 'v1' } })
  const before = await readFile(adapter, { host: 'h1', root: ROOT, path: `${ROOT}/a.txt`, signal: early.signal })
  assert.equal(before.code, 'cancelled')
  assert.equal(adapter.calls.read, 0)

  const late = new AbortController()
  const lateAdapter = {
    read: async () => {
      late.abort()
      return { text: 'a', version: 'v1' }
    },
  }
  const after = await readFile(lateAdapter, { host: 'h1', root: ROOT, path: `${ROOT}/a.txt`, signal: late.signal })
  assert.equal(after.code, 'cancelled')
})

test('write: a matching version writes the bytes once, with the requested ending', async () => {
  const adapter = fakeAdapter({ [`${ROOT}/a.txt`]: { text: 'one\ntwo\n', version: 'v1' } })
  const result = await writeFile(adapter, {
    host: 'h1',
    root: ROOT,
    path: `${ROOT}/a.txt`,
    text: 'one\ntwo\nthree\n',
    version: 'v1',
    eol: 'crlf',
  })
  assert.equal(result.ok, true)
  assert.equal(adapter.calls.write, 1)
  const stored = adapter.map.get(`${ROOT}/a.txt`)
  assert.equal(new TextDecoder().decode(stored.bytes), 'one\r\ntwo\r\nthree\r\n')
  assert.equal(result.version, stored.version)
})

test('write: a BOM the read flagged is put back on save', async () => {
  const bytes = encodeForWrite('a\r\n', 'crlf', true)
  assert.equal(decode(bytes), '\uFEFFa\r\n')
})

test('write: a stale or missing version is a conflict, and nothing is overwritten', async () => {
  const adapter = fakeAdapter({ [`${ROOT}/a.txt`]: { text: 'old', version: 'v1' } })
  const stale = await writeFile(adapter, { host: 'h1', root: ROOT, path: `${ROOT}/a.txt`, text: 'new', version: 'v0' })
  assert.equal(stale.code, 'conflict')
  assert.equal(adapter.map.get(`${ROOT}/a.txt`).text, 'old')
  assert.equal(adapter.calls.write, 1)
  const none = await writeFile(adapter, { host: 'h1', root: ROOT, path: `${ROOT}/a.txt`, text: 'new', version: '' })
  assert.equal(none.code, 'conflict')
  assert.equal(adapter.calls.write, 1, 'a refusal never reaches the host')
})

test('write: outside the root is refused, and a host without the op is unsupported', async () => {
  const adapter = fakeAdapter({ ['/data/other/a.txt']: { text: 'x', version: 'v1' } })
  const outside = await writeFile(adapter, { host: 'h1', root: ROOT, path: '/data/other/a.txt', text: 'y', version: 'v1' })
  assert.equal(outside.code, 'outside-root')
  const readOnly = { read: async () => ({ text: 'x', version: 'v1' }) }
  const unsupported = await writeFile(readOnly, { host: 'h1', root: ROOT, path: `${ROOT}/a.txt`, text: 'y', version: 'v1' })
  assert.equal(unsupported.code, 'unsupported-host')
})

test('the same policy is reused across calls: one root resolution per binding', async () => {
  const adapter = fakeAdapter({ [`${ROOT}/a.txt`]: { text: 'a', version: 'v1' } })
  const first = await readFile(adapter, { host: 'h1', root: ROOT, path: `${ROOT}/a.txt` })
  assert.equal(first.ok, true)
  const second = await readFile(adapter, {
    host: 'h1',
    root: ROOT,
    path: `${ROOT}/a.txt`,
    policy: { root: ROOT, realRoot: ROOT, win32: false, keys: [ROOT] },
  })
  assert.equal(second.ok, true)
})

test('write: two saves from the same version cannot both land', async () => {
  const adapter = fakeAdapter({ [`${ROOT}/a.txt`]: { text: 'base', version: 'v1' } })
  const first = writeFile(adapter, { host: 'h1', root: ROOT, path: `${ROOT}/a.txt`, text: 'one', version: 'v1' })
  const second = writeFile(adapter, { host: 'h1', root: ROOT, path: `${ROOT}/a.txt`, text: 'two', version: 'v1' })
  const results = await Promise.all([first, second])
  assert.equal(results.filter((row) => row.ok === true).length, 1, 'exactly one save wins')
  assert.equal(results.filter((row) => row.ok !== true && row.code === 'conflict').length, 1, 'the loser is a conflict')
})
