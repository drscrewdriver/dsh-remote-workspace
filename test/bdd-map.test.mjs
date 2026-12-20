// bdd-map.test.mjs — the reverse check between behavioural features and tests.
//
// bdd/acceptance/*.feature names each Must Pass scenario with @REQ-Rx and
// @MP-n. This test is the other direction: the tag sets must match, every
// scenario must name an owner task, and once that owner task is checked in the
// plan, its test must exist and carry the same tag. Claiming a task without its
// test therefore turns this gate red.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const ACCEPTANCE = join(ROOT, 'bdd', 'acceptance')
const TASKS = join(ROOT, '..', '..', '.agents', 'plans', 'dsh-remote-workspace', 'tasks.md')

/** Requirement → the task that lands its executable test. */
const MAP = [
  { req: 'REQ-R1', mp: 'MP-1', owner: 'task_28', test: 'test/e2e/add-workspace.mjs' },
  { req: 'REQ-R2', mp: 'MP-2', owner: 'task_23', test: 'test/bindings.test.mjs' },
  { req: 'REQ-R3', mp: 'MP-3', owner: 'task_34', test: 'test/session-binding.integration.test.mjs' },
  { req: 'REQ-R4', mp: 'MP-4', owner: 'task_45', test: 'test/e2e/remote-files.mjs' },
  { req: 'REQ-R5', mp: 'MP-5', owner: 'task_57', test: 'test/e2e/remote-terminal.mjs' },
  { req: 'REQ-R6', mp: 'MP-6', owner: 'task_44', test: 'test/local-isolation.test.mjs' },
]

function featureFiles() {
  if (!existsSync(ACCEPTANCE)) return []
  return readdirSync(ACCEPTANCE).filter((n) => n.endsWith('.feature')).map((n) => join(ACCEPTANCE, n))
}

/** Tag sets per Scenario block (a tag line applies to the statement right after it). */
function scenarioTags(files) {
  const out = []
  for (const file of files) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/)
    let pending = []
    for (const line of lines) {
      const t = line.trim()
      if (/^@[\w-]+(\s+@[\w-]+)*$/.test(t)) { pending = t.split(/\s+/); continue }
      if (/^(Scenario|Scenario Outline):/.test(t)) {
        out.push({ file, title: t, tags: pending })
        pending = []
      }
    }
  }
  return out
}

const tagsOf = (list, prefix) => list.filter((t) => t.startsWith(prefix)).map((t) => t.slice(1))

test('every scenario carries one @REQ-Rx and one @MP-n', () => {
  const scenarios = scenarioTags(featureFiles())
  assert.ok(scenarios.length > 0, 'no acceptance scenario found under bdd/acceptance')
  for (const s of scenarios) {
    assert.equal(tagsOf(s.tags, '@REQ-R').length, 1, `${s.file}: ${s.title} needs exactly one @REQ-Rx`)
    assert.equal(tagsOf(s.tags, '@MP-').length, 1, `${s.file}: ${s.title} needs exactly one @MP-n`)
  }
})

test('the feature tag sets equal the map tag sets', () => {
  const scenarios = scenarioTags(featureFiles())
  const reqs = new Set()
  const mps = new Set()
  for (const s of scenarios) {
    for (const r of tagsOf(s.tags, '@REQ-R')) reqs.add(r)
    for (const m of tagsOf(s.tags, '@MP-')) mps.add(m)
  }
  assert.deepEqual([...reqs].sort(), MAP.map((m) => m.req).sort())
  assert.deepEqual([...mps].sort(), MAP.map((m) => m.mp).sort())
  assert.equal(new Set(MAP.map((m) => m.owner)).size, MAP.length, 'two requirements share one owner task')
})

test('a checked owner task must already carry its tagged test', () => {
  const registered = MAP.map((m) => m.owner)
  assert.equal(new Set(registered).size, registered.length)
  if (!existsSync(TASKS)) return // plan file is not shipped with the repo; nothing to tighten against
  const plan = readFileSync(TASKS, 'utf8')
  for (const entry of MAP) {
    const line = plan.split(/\r?\n/).find((l) => l.includes(entry.owner + ':'))
    assert.ok(line, `tasks.md has no ${entry.owner}`)
    if (!/^- \[x\]/i.test(line.trim())) continue
    const testPath = join(ROOT, entry.test)
    assert.ok(existsSync(testPath), `${entry.owner} is checked but ${entry.test} does not exist`)
    assert.ok(
      readFileSync(testPath, 'utf8').includes(entry.mp),
      `${entry.owner} is checked but ${entry.test} never mentions @${entry.mp}`
    )
  }
})
