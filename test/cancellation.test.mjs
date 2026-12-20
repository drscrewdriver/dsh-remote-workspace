// cancellation.test.mjs -- the two ways a Remote wait ends, and why they differ.
//
// A cancel is the CALLER leaving; a timeout is OUR patience ending. The second one
// must never be dressed up as the first, and never claim the remote command was
// terminated -- it was not. These assertions pin that wording, the no-dispatch rule
// for an already-cancelled caller, and the fact that a timed-out call caches nothing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gateFailure, openGate } from '../src/remote-gate.ts'
import { browse } from '../src/browse.ts'
import { readFile } from '../src/files.ts'

const ROOT = '/data/proj'
const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// --- the gate itself ---------------------------------------------------------

test('gate: an idle wait claims neither side', () => {
  const gate = openGate()
  assert.equal(gate.end(), 'open')
  assert.equal(gate.signal.aborted, false)
  gate.dispose()
  gate.dispose()
})

test('gate: the caller leaving is a cancel', () => {
  const controller = new AbortController()
  const gate = openGate({ signal: controller.signal })
  controller.abort()
  assert.equal(gate.end(), 'cancelled')
  assert.equal(gate.signal.aborted, true)
  gate.dispose()
})

test('gate: an already-cancelled caller is cancelled with no timer armed', () => {
  const controller = new AbortController()
  controller.abort()
  const gate = openGate({ signal: controller.signal, timeoutMs: 10 })
  assert.equal(gate.end(), 'cancelled')
  gate.dispose()
})

test('gate: our patience ending is a timeout, and it outranks a later cancel', async () => {
  const controller = new AbortController()
  const gate = openGate({ signal: controller.signal, timeoutMs: 10 })
  await settle(30)
  assert.equal(gate.end(), 'timed-out')
  assert.equal(gate.signal.aborted, true)
  controller.abort()
  assert.equal(gate.end(), 'timed-out')
  gate.dispose()
})

test('gate: the two endings get different codes, and only one admits a kill', () => {
  const cancelled = gateFailure('cancelled', 'browse')
  const timedOut = gateFailure('timed-out', 'browse', 900)
  assert.equal(cancelled.code, 'cancelled')
  assert.equal(timedOut.code, 'unavailable')
  assert.match(timedOut.message, /not terminated/)
  assert.match(timedOut.message, /900ms/)
  assert.doesNotMatch(timedOut.message, /cancelled/)
})

// --- browse: no dispatch after a cancel, no cache after a timeout ------------

function slowBrowse(ms) {
  const calls = []
  const adapter = {
    home: () => '/home/u',
    list: async (path, options) => {
      calls.push({ path, signal: options?.signal })
      await settle(ms)
      return { isDir: true, entries: [{ name: 'a', dir: true }] }
    },
  }
  return { calls, adapter, lookup: () => adapter }
}

test('browse: a caller that already left never dispatches a host command', async () => {
  const { calls, lookup } = slowBrowse(0)
  const controller = new AbortController()
  controller.abort()
  const result = await browse(lookup, { host: 'box', path: '/data', signal: controller.signal }, { timeoutMs: 200 })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'cancelled')
  assert.equal(calls.length, 0)
})

test('browse: a timeout is unavailable, says so, and caches nothing', async () => {
  const { calls, lookup } = slowBrowse(60)
  const cache = {
    rows: new Map(),
    read(key) { return this.rows.get(key) ?? null },
    write(key, value) { this.rows.set(key, value) },
    size() { return this.rows.size },
  }
  const result = await browse(lookup, { host: 'box', path: '/data' }, { cache, timeoutMs: 10 })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'unavailable')
  assert.match(result.message, /not terminated/)
  assert.equal(calls.length, 1)
  assert.equal(cache.size(), 0)
  await settle(80)
  assert.equal(cache.size(), 0)
})

// --- files: the same two endings ---------------------------------------------

function slowFiles(ms) {
  const calls = []
  const adapter = {
    read: async (path, options) => {
      calls.push({ path, signal: options?.signal })
      await settle(ms)
      return { text: 'hello', version: 'v1' }
    },
  }
  return { calls, adapter }
}

test('read: a caller that already left never reads the host file', async () => {
  const { calls, adapter } = slowFiles(0)
  const controller = new AbortController()
  controller.abort()
  const result = await readFile(adapter, { host: 'box', root: ROOT, path: ROOT + '/notes.txt', signal: controller.signal, timeoutMs: 200 })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'cancelled')
  assert.equal(calls.length, 0)
})

test('read: a timeout is a local wait ending, not a remote kill', async () => {
  const { calls, adapter } = slowFiles(60)
  const result = await readFile(adapter, { host: 'box', root: ROOT, path: ROOT + '/notes.txt', timeoutMs: 10 })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'unavailable')
  assert.match(result.message, /not terminated/)
  assert.equal(calls.length, 1)
})

test('read: without a deadline the wait is unchanged (regression)', async () => {
  const { adapter } = slowFiles(0)
  const result = await readFile(adapter, { host: 'box', root: ROOT, path: ROOT + '/notes.txt' })
  assert.equal(result.ok, true)
  assert.equal(result.text, 'hello')
})
