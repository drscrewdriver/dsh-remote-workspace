// git-read.test.mjs -- a git read names one repository, reports facts, and never writes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  createSshGitRead,
  decideRepoPath,
  GIT_DIFF_SCRIPT,
  GIT_STATUS_SCRIPT,
  GIT_WORKTREES_SCRIPT,
  parseStatus,
  parseWorktreeList,
} from '../src/git-read.ts'

const NUL = String.fromCharCode(0)
const NL = String.fromCharCode(10)

function runner(result) {
  const calls = []
  const run = async (spec) => {
    calls.push(spec)
    return typeof result === 'function' ? result(spec) : result
  }
  return { run, calls }
}

test('every script is a constant: no substitution, no command, no splice', () => {
  for (const script of [GIT_STATUS_SCRIPT, GIT_WORKTREES_SCRIPT, GIT_DIFF_SCRIPT]) {
    assert.equal(script.includes('$('), false)
    assert.equal(script.includes('${'), false)
    assert.equal(script.includes(String.fromCharCode(96)), false, 'no backtick')
  }
  assert.match(GIT_STATUS_SCRIPT, /--porcelain=v1 -z --branch/)
  assert.match(GIT_STATUS_SCRIPT, /rev-parse --is-inside-work-tree/)
  assert.match(GIT_DIFF_SCRIPT, /--no-color/)
  assert.match(GIT_DIFF_SCRIPT, /--no-ext-diff/)
  assert.match(GIT_WORKTREES_SCRIPT, /worktree list --porcelain/)
})

test('the reads are read-only: no index, no history, no remote', async () => {
  // Only the scripts speak to git; the prose around them may name what is refused.
  const file = await readFile(new URL('../src/git-read.ts', import.meta.url), 'utf8')
  const scripts = file.slice(file.indexOf('GIT_STATUS_SCRIPT'), file.indexOf('export interface GitEntry'))
  for (const forbidden of ['git add', 'git commit', 'git checkout', 'git reset', 'git push', 'git fetch', 'git stash', 'git clean']) {
    assert.equal(scripts.includes(forbidden), false, forbidden + ' never appears in a script: a changes tab reports')
  }
  assert.match(scripts, /git status/)
  assert.match(scripts, /git diff/)
})

test('parseStatus reads the branch header: plain, tracking, ahead/behind, detached', () => {
  const plain = parseStatus('## main' + NUL + ' M src/a.ts' + NUL)
  assert.deepEqual(plain, { branch: 'main', upstream: '', ahead: 0, behind: 0, entries: [{ status: ' M', path: 'src/a.ts' }], truncated: false })
  const tracking = parseStatus('## feat...origin/feat [ahead 2, behind 1]' + NUL)
  assert.equal(tracking.branch, 'feat')
  assert.equal(tracking.upstream, 'origin/feat')
  assert.equal(tracking.ahead, 2)
  assert.equal(tracking.behind, 1)
  const bare = parseStatus('## HEAD (no branch)' + NUL)
  assert.equal(bare.branch, 'HEAD')
  const unborn = parseStatus('## No commits yet on main' + NUL)
  assert.equal(unborn.branch, 'main')
})

test('parseStatus: untracked, rename keeps its origin, a short record is skipped', () => {
  const text = ['## main', '?? notes.md', 'x', 'R  src/new.ts', 'src/old.ts', 'MM src/both.ts', ''].join(NUL)
  const view = parseStatus(text)
  assert.deepEqual(view.entries, [
    { status: '??', path: 'notes.md' },
    { status: 'R ', path: 'src/new.ts', original: 'src/old.ts' },
    { status: 'MM', path: 'src/both.ts' },
  ])
})

test('parseStatus stops at the ceiling and says so', () => {
  const text = ['## main', ' M a', ' M b', ' M c'].join(NUL)
  const view = parseStatus(text, 2)
  assert.equal(view.entries.length, 2)
  assert.equal(view.truncated, true)
  assert.equal(parseStatus(text).truncated, false)
})

test('parseWorktreeList: one path per worktree line, other lines ignored', () => {
  const text = ['worktree /data/proj', 'HEAD 1111', 'branch refs/heads/main', '', 'worktree /data/proj-feature', 'HEAD 2222', 'branch refs/heads/feature', ''].join(NL)
  assert.deepEqual(parseWorktreeList(text), ['/data/proj', '/data/proj-feature'])
})

test('decideRepoPath: the root, a path under it, and a registered worktree are admitted', () => {
  assert.equal(decideRepoPath('/data/proj', { root: '/data/proj' }).ok, true)
  assert.equal(decideRepoPath('/data/proj/src/a.ts', { root: '/data/proj' }).ok, true)
  const underWorktree = decideRepoPath('/data/proj-feature/src', { root: '/data/proj', worktrees: ['/data/proj-feature'] })
  assert.equal(underWorktree.ok, true)
  assert.equal(underWorktree.path, '/data/proj-feature/src')
})

test('decideRepoPath: a prefix sibling, a climb, and a relative path are all refused', () => {
  const sibling = decideRepoPath('/data/proj2', { root: '/data/proj' })
  assert.equal(sibling.ok, false)
  assert.equal(sibling.code, 'outside-root')
  const climb = decideRepoPath('/data/proj/../../etc', { root: '/data/proj' })
  assert.equal(climb.ok, false)
  assert.equal(climb.code, 'outside-root')
  const relative = decideRepoPath('proj', { root: '/data/proj' })
  assert.equal(relative.ok, false)
  assert.equal(relative.code, 'refused')
  const notString = decideRepoPath(undefined, { root: '/data/proj' })
  assert.equal(notString.ok, false)
})

test('a cross-repo read is refused BEFORE any ssh call: no round trip, no leak', async () => {
  const { run, calls } = runner({ code: 0, stdout: '', stderr: '', cancelled: false })
  const git = createSshGitRead('host.example', { runner: run })
  await assert.rejects(
    () => git.status('/data/proj2', { root: '/data/proj' }),
    (error) => error.code === 'outside-root',
    'a sibling repository is not this workspace',
  )
  assert.equal(calls.length, 0, 'the refusal costs nothing on the wire')
})

test('status runs the constant script with the path as an argv, and parses the answer', async () => {
  const { run, calls } = runner({ code: 0, stdout: '## main' + NUL + ' M src/a.ts' + NUL, stderr: '', cancelled: false })
  const git = createSshGitRead('host.example', { runner: run })
  const view = await git.status('/data/proj/src/a.ts', { root: '/data/proj' })
  assert.equal(view.branch, 'main')
  assert.deepEqual(view.entries, [{ status: ' M', path: 'src/a.ts' }])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].host, 'host.example')
  assert.equal(calls[0].script, GIT_STATUS_SCRIPT)
  assert.deepEqual(calls[0].args, ['/data/proj/src/a.ts'])
})

test('each wall is its own code: not a repo, missing, cancelled, git refused', async () => {
  const notRepo = createSshGitRead('h', { runner: runner({ code: 7, stdout: '', stderr: 'not a worktree', cancelled: false }).run })
  await assert.rejects(() => notRepo.status('/data/proj', { root: '/data/proj' }), (e) => e.code === 'not-repo')
  const gone = createSshGitRead('h', { runner: runner({ code: 3, stdout: '', stderr: 'cd: no such directory', cancelled: false }).run })
  await assert.rejects(() => gone.diff('/data/proj', { root: '/data/proj' }), (e) => e.code === 'ENOENT')
  const left = createSshGitRead('h', { runner: runner({ code: 130, stdout: '', stderr: '', cancelled: true }).run })
  await assert.rejects(() => left.status('/data/proj', { root: '/data/proj' }), (e) => e.code === 'cancelled')
  const refused = createSshGitRead('h', { runner: runner({ code: 8, stdout: '', stderr: 'fatal: bad revision', cancelled: false }).run })
  await assert.rejects(() => refused.status('/data/proj', { root: '/data/proj' }), (e) => e.code === 'unavailable')
})

test('a diff past the ceiling is flagged truncated instead of quietly short', async () => {
  const big = 'y'.repeat(200)
  const { run } = runner({ code: 0, stdout: big, stderr: '', cancelled: false })
  const git = createSshGitRead('h', { runner: run, maxDiffBytes: 50 })
  const view = await git.diff('/data/proj', { root: '/data/proj' })
  assert.equal(view.truncated, true)
  assert.equal(view.text.length, 50)
  const small = createSshGitRead('h', { runner: runner({ code: 0, stdout: 'diff', stderr: '', cancelled: false }).run })
  assert.deepEqual(await small.diff('/data/proj', { root: '/data/proj' }), { text: 'diff', truncated: false })
})

test('worktrees(): the list comes back as paths, and a non-repo is a code', async () => {
  const text = ['worktree /data/proj', 'HEAD 1', 'branch refs/heads/main', '', 'worktree /data/proj-w', 'HEAD 2', ''].join(NL)
  const { run, calls } = runner({ code: 0, stdout: text, stderr: '', cancelled: false })
  const git = createSshGitRead('h', { runner: run })
  assert.deepEqual(await git.worktrees('/data/proj'), ['/data/proj', '/data/proj-w'])
  assert.equal(calls[0].script, GIT_WORKTREES_SCRIPT)
  const bad = createSshGitRead('h', { runner: runner({ code: 7, stdout: '', stderr: 'no', cancelled: false }).run })
  await assert.rejects(() => bad.worktrees('/data/proj'), (e) => e.code === 'not-repo')
})

test('an admitted path never throws from the decision itself', () => {
  let code = 'no-throw'
  let verdict
  try {
    verdict = decideRepoPath('/data/proj', { root: '/data/proj' })
  } catch (error) {
    code = error.code
  }
  assert.equal(code, 'no-throw')
  assert.equal(verdict.ok, true)
})
