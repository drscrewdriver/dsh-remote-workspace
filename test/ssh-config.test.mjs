// ssh-config.test.mjs -- which aliases a person's ssh config may put in a picker.
//
// Two rules meet here: task_15 (a host entry is a name and nothing else, file order wins,
// no preselection) and findings 14 (a stock 0.3 cell registers no host service, so the
// user's own ssh config is the only honest source the picker can offer).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultSshConfigPath, parseSshConfig, readSshConfig } from '../src/ssh-config.ts'

const NL = String.fromCharCode(10)
const SCRATCH = 'ssh-cfg-'

test('parseSshConfig: literal aliases in file order, duplicates collapsed', () => {
  const text = ['Host build-box', '  HostName 10.0.0.4', 'Host alpha beta', 'Host build-box', 'Host gamma'].join(NL)
  assert.deepEqual(parseSshConfig(text), ['build-box', 'alpha', 'beta', 'gamma'])
})

test('parseSshConfig: a wildcard is not a host a user can pick', () => {
  const text = ['Host *', 'Host web-*', 'Host box-?', 'Host real'].join(NL)
  assert.deepEqual(parseSshConfig(text), ['real'])
})

test('parseSshConfig: a negation names what the user does NOT want offered', () => {
  const text = ['Host !secret keep', 'Host !also-secret'].join(NL)
  assert.deepEqual(parseSshConfig(text), ['keep'])
})

test('parseSshConfig: comments are never hosts, at line start or after a blank', () => {
  const comment = '# Host commented-out'
  const indented = '   # Host indented-comment'
  const quoted = 'Host "quoted-box"'
  const trailing = 'Host real # trailing note'
  assert.deepEqual(parseSshConfig([comment, quoted, trailing, indented].join(NL)), ['quoted-box', 'real'])
})

test('parseSshConfig: a keyword other than Host contributes nothing', () => {
  const match = 'Match host box exec "true"'
  const text = [match, 'HostName ignored.example', 'User ignored', 'Host after-match'].join(NL)
  assert.deepEqual(parseSshConfig(text), ['after-match'], 'a Match line is not a Host line')
})

test('parseSshConfig: only the alias survives -- no HostName, User, Port or key path', () => {
  const text = ['Host box', '  HostName 10.0.0.4', '  User deploy', '  Port 2222', '  IdentityFile ~/.ssh/id_box'].join(NL)
  assert.deepEqual(parseSshConfig(text), ['box'])
})

test('parseSshConfig: CRLF and blank lines are tolerated', () => {
  const text = ['Host a', '', 'Host b'].join(String.fromCharCode(13) + NL)
  assert.deepEqual(parseSshConfig(text), ['a', 'b'])
})

test('readSshConfig: a missing file is an empty list, never an error', () => {
  const dir = mkdtempSync(join(tmpdir(), SCRATCH))
  try {
    assert.deepEqual(readSshConfig(join(dir, 'absent')), { hosts: [] })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readSshConfig: a real file yields its aliases and drops the wildcard', () => {
  const dir = mkdtempSync(join(tmpdir(), SCRATCH))
  try {
    const file = join(dir, 'config')
    writeFileSync(file, ['Host wslremote', '  Port 2222', 'Host *'].join(NL))
    assert.deepEqual(readSshConfig(file), { hosts: ['wslremote'] })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readSshConfig: an unreadable path reports why, and still answers an empty list', () => {
  const dir = mkdtempSync(join(tmpdir(), SCRATCH))
  try {
    const answer = readSshConfig(dir)
    assert.deepEqual(answer.hosts, [])
    assert.equal(typeof answer.error, 'string')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('defaultSshConfigPath: the file ssh itself reads, under the user home', () => {
  assert.match(defaultSshConfigPath(), /\.ssh[\\/]config$/)
})