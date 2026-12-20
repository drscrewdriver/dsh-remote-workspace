// dir-model.test.mjs -- the directory page decides as values.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  DEBOUNCE_MS,
  DIR_CACHE_LIMIT,
  Generation,
  RemoteDirCache,
  TypeAhead,
  breadcrumbs,
  chooseDir,
  dirErrorView,
  entriesView,
  isSafeDirName,
  joinRemote,
  normalizeEntries,
  normalizeRemotePath,
  parentOf,
  pathKey,
} from '../src/client/dir-model.ts'

test('a typed path is one listing after 900ms of quiet, not one per keystroke', () => {
  assert.equal(DEBOUNCE_MS, 900)
  const ahead = new TypeAhead()
  assert.equal(ahead.due(0), null)
  for (const at of [0, 200, 400, 800]) {
    ahead.input('/srv', at)
    assert.equal(ahead.due(at + 1), null)
  }
  assert.equal(ahead.due(1699), null)
  assert.equal(ahead.due(1700), '/srv')
  assert.equal(ahead.due(5000), null)
})

test('cancelling the page drops what was typed, so a late timer cannot fire', () => {
  const ahead = new TypeAhead()
  ahead.input('/etc', 0)
  ahead.cancel()
  assert.equal(ahead.due(2000), null)
})

test('breadcrumbs are the path components, and the root is one click away', () => {
  assert.deepEqual(breadcrumbs('/srv/app/src'), [
    { label: '/', path: '/' },
    { label: 'srv', path: '/srv' },
    { label: 'app', path: '/srv/app' },
    { label: 'src', path: '/srv/app/src' },
  ])
  assert.deepEqual(breadcrumbs('/'), [{ label: '/', path: '/' }])
})

test('a windows drive is its own root and keeps single separators', () => {
  const want = [
    { label: 'C:/', path: 'C:/' },
    { label: 'data', path: 'C:/data' },
    { label: 'proj', path: 'C:/data/proj' },
  ]
  assert.deepEqual(breadcrumbs('C:/data/proj'), want)
  assert.deepEqual(breadcrumbs('C:\\data\\proj'), want)
})

test('up is one component, and the root has no further up', () => {
  assert.equal(parentOf('/srv/app/src'), '/srv/app')
  assert.equal(parentOf('/srv'), '/')
  assert.equal(parentOf('/'), null)
  assert.equal(parentOf('C:/data'), 'C:/')
  assert.equal(parentOf('C:/'), null)
})

test('normalising a typed path folds separators and trailing slashes but keeps the root', () => {
  assert.equal(normalizeRemotePath('  /srv//app/  '), '/srv/app')
  assert.equal(normalizeRemotePath('/'), '/')
  assert.equal(normalizeRemotePath('C:\\data\\'), 'C:/data')
  assert.equal(normalizeRemotePath('C:/'), 'C:/')
  assert.equal(normalizeRemotePath(''), null)
  assert.equal(normalizeRemotePath('srv/app'), null)
})

test('a new directory name never leaves its parent', () => {
  for (const bad of ['', '.', '..', 'a/b', 'a\\b', ' lead', 'trail ', 'x' + String.fromCharCode(0) + 'y']) {
    assert.equal(isSafeDirName(bad), false, JSON.stringify(bad))
  }
  for (const good of ['app', 'a.b', 'v1-2_3', '\u4e2d\u6587\u76ee\u5f55']) assert.equal(isSafeDirName(good), true, good)
  assert.equal(joinRemote('/srv', 'app'), '/srv/app')
  assert.equal(joinRemote('/', 'app'), '/app')
  assert.equal(joinRemote('/srv/', 'app'), '/srv/app')
  assert.equal(joinRemote('/srv', '..'), null)
  assert.equal(joinRemote('/srv', 'a/b'), null)
})

test('entries are directories first, then by name, without doubles or unsafe names', () => {
  const raw = [
    { name: 'z.txt', path: '/srv/z.txt', isDir: false },
    { name: 'b', path: '/srv/b', isDir: true },
    { name: 'a', path: '/srv/a', isDir: true },
    { name: 'a', path: '/srv/a', isDir: true },
    { name: 'a/b', path: '/srv/a/b', isDir: true },
    { name: '..', path: '/srv/..', isDir: true },
    7,
    null,
  ]
  assert.deepEqual(normalizeEntries(raw), [
    { name: 'a', path: '/srv/a', isDir: true, isSymlink: false },
    { name: 'b', path: '/srv/b', isDir: true, isSymlink: false },
    { name: 'z.txt', path: '/srv/z.txt', isDir: false, isSymlink: false },
  ])
  const linked = normalizeEntries([{ name: 'ln', path: '/srv/ln', isDir: false, isSymlink: true }])
  assert.equal(linked[0].isSymlink, true)
})

test('an empty directory is the empty fact, a failure is a message with no entries', () => {
  assert.equal(entriesView([], 'h', '/srv').phase, 'empty')
  assert.equal(entriesView([{ name: 'a', path: '/srv/a', isDir: true }], 'h', '/srv').phase, 'ready')
  const failed = dirErrorView('h', '/srv', 'ssh: unreachable')
  assert.equal(failed.phase, 'error')
  assert.deepEqual(failed.entries, [])
  assert.equal(failed.message, 'ssh: unreachable')
  assert.ok(dirErrorView('h', '/srv', '').message.length > 0)
})

test('only a directory inside the current listing can be chosen as the root', () => {
  const view = entriesView([{ name: 'a', path: '/srv/a', isDir: true }, { name: 'f.txt', path: '/srv/f.txt', isDir: false }], 'h', '/srv')
  assert.equal(chooseDir(view, '/srv/a').chosen, '/srv/a')
  assert.equal(chooseDir(view, '/srv/nope').chosen, null)
  assert.equal(chooseDir(view, '/elsewhere').chosen, null)
  assert.equal(chooseDir(view, '/srv/f.txt').chosen, null)
})

test('a listing is cached by host+path, and mkdir drops the parent', () => {
  assert.equal(DIR_CACHE_LIMIT >= 1, true)
  const cache = new RemoteDirCache({ limit: 2 })
  assert.equal(cache.get('h1', '/srv'), null)
  cache.set('h1', '/srv', [{ name: 'a', path: '/srv/a', isDir: true, isSymlink: false }])
  assert.equal(cache.get('h1', '/srv')?.length, 1)
  assert.equal(cache.get('h2', '/srv'), null)
  assert.equal(cache.get('h1', '/srv/')?.length, 1)
  cache.set('h1', '/srv/other', [])
  assert.equal(cache.get('h1', '/srv/other')?.length, 0)
  cache.invalidate('h1', '/srv')
  assert.equal(cache.get('h1', '/srv'), null)
  assert.equal(pathKey('h', '/srv//app/'), 'h' + String.fromCharCode(0) + '/srv/app')
})

test('a stale reply is discarded by generation, not by arrival order', () => {
  const gen = new Generation()
  const first = gen.next()
  const second = gen.next()
  assert.equal(gen.current(first), false)
  assert.equal(gen.current(second), true)
  gen.bump()
  assert.equal(gen.current(second), false)
})

test('the page wires the directory model: debounce, cache, breadcrumbs, dropped late reply', () => {
  const page = readFileSync(new URL('../src/client/directory-flow.tsx', import.meta.url), 'utf8')
  assert.match(page, /DEBOUNCE_MS/)
  assert.match(page, /RemoteDirCache/)
  assert.match(page, /breadcrumbs/)
  assert.match(page, /parentOf/)
  assert.match(page, /data-role': 'breadcrumbs'/)
  assert.match(page, /data-role': 'entries'/)
  const model = readFileSync(new URL('../src/client/dir-model.ts', import.meta.url), 'utf8')
  assert.match(model, /export const DEBOUNCE_MS = 900/)
})
