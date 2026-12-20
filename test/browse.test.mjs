// browse.test.mjs -- listing a remote directory, and the facts a listing owes.
//
// Phase 2 rules: a browse needs a host the host service offered, a path is absolute
// and component-bounded, a listing never follows a link, and an unreachable host is
// a code with a message -- never a retry, never a cached failure, and never a late
// response written after the caller cancelled.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { browse, createBrowseCache, isListableName, normalizeRemotePath } from '../src/browse.ts'

function adapterWith(list, { home = '/home/u' } = {}) {
  const calls = []
  return {
    calls,
    adapter: {
      home: () => home,
      list: async (path, options) => {
        calls.push({ path, signal: options?.signal })
        return list(path, options)
      },
    },
  }
}

const TREE = {
  '/data': [
    { name: 'proj', dir: true },
    { name: 'proj2', dir: true },
    { name: 'notes.txt', dir: false },
    { name: '中文 名', dir: false },
  ],
  '/data/proj': [{ name: 'src', dir: true }],
  '/data/proj2': [{ name: 'other', dir: true }],
  '/empty': [],
}

function treeAdapter() {
  return adapterWith((path) => {
    const rows = TREE[path]
    if (rows === undefined) {
      const error = new Error(`ENOENT: no such directory, list '${path}'`)
      error.code = 'ENOENT'
      throw error
    }
    return { isDir: true, entries: rows.map((r) => ({ name: r.name, isDir: r.dir, isSymlink: false })) }
  })
}

test('an omitted path lists home, and the result names the path it listed', async () => {
  const { adapter, calls } = treeAdapter()
  TREE['/home/u'] = [{ name: 'docs', dir: true }]
  const result = await browse(() => adapter, { host: 'box' })
  assert.equal(calls[0].path, '/home/u')
  assert.equal(result.ok, true)
  assert.equal(result.host, 'box')
  assert.equal(result.path, '/home/u')
  assert.deepEqual(result.entries.map((e) => e.name), ['docs'])
})

test('an entry carries name, path, isDir and isSymlink -- nothing else', async () => {
  const { adapter } = treeAdapter()
  const result = await browse(() => adapter, { host: 'box', path: '/data/proj' })
  assert.equal(result.ok, true)
  assert.deepEqual(Object.keys(result.entries[0]), ['name', 'path', 'isDir', 'isSymlink'])
  assert.equal(result.entries[0].path, '/data/proj/src')
})

test('a child path is joined to the listed path, never to a prefix neighbour', async () => {
  const { adapter } = treeAdapter()
  const result = await browse(() => adapter, { host: 'box', path: '/data/proj' })
  assert.equal(result.ok, true)
  for (const entry of result.entries) {
    assert.ok(entry.path.startsWith('/data/proj/'), `a child of /data/proj cannot be ${entry.path}`)
    assert.equal(entry.path, `/data/proj/${entry.name}`)
  }
})

test('names with a separator, a dot segment or a control character are refused', async () => {
  const { adapter } = adapterWith(() => ({
    isDir: true,
    entries: [
      { name: '..', isDir: true },
      { name: '.', isDir: true },
      { name: 'a/b', isDir: false },
      { name: 'a\\b', isDir: false },
      { name: 'ok', isDir: false },
      { name: '', isDir: false },
      { name: 'nul\u0000byte', isDir: false },
    ],
  }))
  const result = await browse(() => adapter, { host: 'box', path: '/data' })
  assert.equal(result.ok, true)
  assert.deepEqual(result.entries.map((e) => e.name), ['ok'])
  assert.equal(isListableName('..'), false)
  assert.equal(isListableName('a/b'), false)
  assert.equal(isListableName('中文 名'), true)
})

test('order is preserved, duplicates collapse to the first, and an empty directory is ok', async () => {
  const dup = adapterWith(() => ({
    isDir: true,
    entries: [{ name: 'b', isDir: true }, { name: 'a', isDir: false }, { name: 'b', isDir: true }],
  }))
  const listed = await browse(() => dup.adapter, { host: 'box', path: '/data' })
  assert.deepEqual(listed.entries.map((e) => e.name), ['b', 'a'])
  const empty = await browse(() => treeAdapter().adapter, { host: 'box', path: '/empty' })
  assert.equal(empty.ok, true)
  assert.deepEqual(empty.entries, [])
})

test('a parent segment never reaches the adapter: it is outside-root', async () => {
  const { adapter, calls } = treeAdapter()
  const result = await browse(() => adapter, { host: 'box', path: '/data/../etc' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'outside-root')
  assert.equal(calls.length, 0, 'an escaping path must not be sent to a host')
})

test('a relative, blank or control-carrying path is refused before the host is asked', async () => {
  const { adapter, calls } = treeAdapter()
  for (const path of ['data/proj', '', '   ', '/data/\u0007bell']) {
    const result = await browse(() => adapter, { host: 'box', path })
    assert.equal(result.ok, false, `${JSON.stringify(path)} must be refused`)
    assert.equal(result.code, 'refused')
  }
  assert.equal(calls.length, 0)
})

test('normalizeRemotePath folds . and duplicate separators and keeps a drive letter upper-case', () => {
  assert.deepEqual(normalizeRemotePath('/data//proj/./src'), { ok: true, path: '/data/proj/src' })
  assert.deepEqual(normalizeRemotePath('C:\\Users\\me'), { ok: true, path: 'C:/Users/me' })
  assert.equal(normalizeRemotePath('c:/users').path, 'C:/users')
  assert.equal(normalizeRemotePath('/').path, '/')
  assert.equal(normalizeRemotePath('/data/').path, '/data')
})

test('the listed path itself is never followed when it is a link', async () => {
  const link = adapterWith(() => ({ isDir: true, isSymlink: true, entries: [{ name: 'x', isDir: false }] }))
  const result = await browse(() => link.adapter, { host: 'box', path: '/data/link' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'refused')
})

test('a file that is not a directory is not-a-directory', async () => {
  const file = adapterWith(() => ({ isDir: false, entries: [] }))
  const result = await browse(() => file.adapter, { host: 'box', path: '/data/notes.txt' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'not-a-directory')
})

test('symlinked entries are reported as links and never as directories', async () => {
  const { adapter } = adapterWith(() => ({
    isDir: true,
    entries: [{ name: 'link', isDir: false, isSymlink: true }, { name: 'real', isDir: true, isSymlink: false }],
  }))
  const result = await browse(() => adapter, { host: 'box', path: '/data' })
  assert.deepEqual(result.entries.map((e) => [e.name, e.isSymlink, e.isDir]), [['link', true, false], ['real', false, true]])
})

test('an unknown host is unknown-host and never reaches an adapter', async () => {
  const result = await browse(() => null, { host: 'ghost', path: '/data' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'unknown-host')
  assert.equal(result.host, 'ghost')
})

test('adapter failures map to the plan codes: ENOTDIR/EACCES/ECONNREFUSED/ENOENT', async () => {
  const cases = [
    ['ENOTDIR', 'not-a-directory'],
    ['EACCES', 'refused'],
    ['EPERM', 'refused'],
    ['ECONNREFUSED', 'unavailable'],
    ['EHOSTUNREACH', 'unavailable'],
    ['ENOENT', 'unavailable'],
  ]
  for (const [errno, code] of cases) {
    const failing = adapterWith(() => {
      const error = new Error(`${errno}: the host said no`)
      error.code = errno
      throw error
    })
    const result = await browse(() => failing.adapter, { host: 'box', path: '/data' })
    assert.equal(result.ok, false, errno)
    assert.equal(result.code, code, errno)
    assert.match(result.message, new RegExp(errno))
  }
})

test('a canonical code from the adapter passes through unchanged', async () => {
  const failing = adapterWith(() => {
    const error = new Error('the family owns no files adapter')
    error.code = 'unsupported-host'
    throw error
  })
  const result = await browse(() => failing.adapter, { host: 'box', path: '/data' })
  assert.equal(result.code, 'unsupported-host')
})

test('a failure is never cached: the next call asks the host again', async () => {
  let attempts = 0
  const cache = createBrowseCache()
  const { adapter } = adapterWith(() => {
    attempts += 1
    const error = new Error('ECONNREFUSED: down')
    error.code = 'ECONNREFUSED'
    throw error
  })
  const options = { cache }
  const first = await browse(() => adapter, { host: 'box', path: '/data' }, options)
  const second = await browse(() => adapter, { host: 'box', path: '/data' }, options)
  assert.equal(first.code, 'unavailable')
  assert.equal(second.code, 'unavailable')
  assert.equal(attempts, 2, 'a cached failure would hide a recovered host')
  assert.equal(cache.size(), 0)
})

test('a successful listing is cached within the ttl, and re-asked once it expires', async () => {
  let now = 1000
  const cache = createBrowseCache({ ttlMs: 500, now: () => now })
  const { adapter, calls } = treeAdapter()
  const options = { cache }
  await browse(() => adapter, { host: 'box', path: '/data' }, options)
  await browse(() => adapter, { host: 'box', path: '/data' }, options)
  assert.equal(calls.length, 1, 'a second identical call rides the cache')
  now += 501
  await browse(() => adapter, { host: 'box', path: '/data' }, options)
  assert.equal(calls.length, 2, 'past the ttl the host is asked again')
  assert.equal(cache.size(), 1)
})

test('two hosts never share a cache row', async () => {
  const cache = createBrowseCache()
  const seen = []
  const { adapter } = adapterWith((path) => {
    seen.push(path)
    return { isDir: true, entries: [] }
  })
  await browse(() => adapter, { host: 'a', path: '/data' }, { cache })
  await browse(() => adapter, { host: 'b', path: '/data' }, { cache })
  assert.equal(seen.length, 2)
})

test('an already-cancelled signal is cancelled before any host call', async () => {
  const { adapter, calls } = treeAdapter()
  const controller = new AbortController()
  controller.abort()
  const result = await browse(() => adapter, { host: 'box', path: '/data', signal: controller.signal })
  assert.equal(result.code, 'cancelled')
  assert.equal(calls.length, 0)
})

test('a late response after the caller cancelled is discarded, not cached', async () => {
  const cache = createBrowseCache()
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const { adapter } = adapterWith(async () => {
    await gate
    return { isDir: true, entries: [{ name: 'late', isDir: false }] }
  })
  const controller = new AbortController()
  const pending = browse(() => adapter, { host: 'box', path: '/data', signal: controller.signal }, { cache })
  controller.abort()
  release()
  const result = await pending
  assert.equal(result.code, 'cancelled')
  assert.equal(cache.size(), 0, 'a late listing must not seed the cache')
})

test('consecutive failures do not amplify: one host call per browse, no retry', async () => {
  let attempts = 0
  const { adapter } = adapterWith(() => {
    attempts += 1
    const error = new Error('ETIMEDOUT: still nothing')
    error.code = 'ETIMEDOUT'
    throw error
  })
  for (let i = 0; i < 3; i += 1) {
    const result = await browse(() => adapter, { host: 'box', path: '/data' })
    assert.equal(result.code, 'unavailable')
  }
  assert.equal(attempts, 3, 'three browses are three attempts: no retry, no backoff loop')
})

test('a thrown non-error value still produces a code, not a crash', async () => {
  const { adapter } = adapterWith(() => {
    throw 'plain string failure'
  })
  const result = await browse(() => adapter, { host: 'box', path: '/data' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'unavailable')
  assert.match(result.message, /plain string failure/)
})
