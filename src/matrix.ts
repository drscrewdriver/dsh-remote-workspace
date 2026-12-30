/*
 * matrix.ts -- the version matrix: which host versions this plugin has actually
 * been proven on, and which ones are merely claimed.
 *
 * Rules the shape enforces:
 *   1. A cell is a list of NAMED steps. A missing step, or an extra required
 *      step that never ran, makes the cell unverified -- a skip is never a pass.
 *   2. `verified` is DERIVED, never declared: only cells whose every step passed
 *      appear in it, so a failing version cannot be listed as verified.
 *   3. Evidence is parsed defensively: corrupt JSON is an error naming the path,
 *      and an evidence file that claims a version its own cells did not pass is
 *      rejected rather than trusted.
 */

export const MATRIX_SCHEMA_VERSION = 1

/** The steps every cell must run, in order. The names are the contract. */
export const REQUIRED_STEPS = ['doctor', 'create', 'bind', 'read', 'write'] as const
export type StepName = (typeof REQUIRED_STEPS)[number]

export interface CellStep {
  readonly name: StepName
  readonly ok: boolean
  readonly detail: string
}

export type Family = 'modern' | 'compat-0.2'

export interface MatrixRow {
  readonly version: string
  readonly family: Family
}

export interface Cell {
  readonly version: string
  readonly family: Family
  readonly steps: readonly CellStep[]
  readonly ok: boolean
}

export interface CellRunner {
  run(row: MatrixRow): readonly CellStep[]
}

export interface Evidence {
  readonly schemaVersion: typeof MATRIX_SCHEMA_VERSION
  readonly plugin: string
  readonly ranAt: string
  readonly cells: readonly Cell[]
  readonly verified: readonly string[]
}

const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/

/** The host version a row names, and the family it lands on. Unknown shapes are refused, not guessed. */
export function familyOf(version: string): Family {
  if (typeof version !== 'string' || !VERSION.test(version)) {
    throw new Error(`not a host version: ${JSON.stringify(version)}`)
  }
  const [majorText, minorText, patchText] = version.split('-', 1)[0].split('.')
  const key = Number(majorText) * 1_000_000 + Number(minorText) * 1_000 + Number(patchText)
  // The modern line stops short of 0.5: a host that far ahead is unmapped, not "modern".
  if (key >= 5_000) throw new Error(`${version} is past the modern line (<0.5.0-0): this build does not claim it`)
  if (key >= 3_000) return 'modern'
  if (key >= 2_003) return 'compat-0.2'
  throw new Error(`no family covers ${version}: modern needs >=0.3.0-alpha.1 <0.5.0-0, compat-0.2 needs >=0.2.3-alpha.4 <0.3.0-0`)
}

/** One row per version, in the order given. A duplicate is refused by name instead of quietly collapsing. */
export function planMatrix(versions: readonly string[]): MatrixRow[] {
  if (!Array.isArray(versions) || versions.length === 0) throw new Error('the matrix needs at least one host version')
  const seen = new Set<string>()
  const rows: MatrixRow[] = []
  for (const version of versions) {
    const family = familyOf(version)
    if (seen.has(version)) throw new Error(`the same host version is listed twice: ${version}`)
    seen.add(version)
    rows.push({ version, family })
  }
  return rows
}

/** The step list a cell is judged from: named order, missing steps failed, extra steps ignored. */
function orderedSteps(row: MatrixRow, steps: readonly CellStep[] | undefined): Cell {
  const byName = new Map<StepName, CellStep>()
  for (const step of steps ?? []) {
    if (REQUIRED_STEPS.includes(step.name)) byName.set(step.name, step)
  }
  const ordered: CellStep[] = REQUIRED_STEPS.map((name) => {
    const found = byName.get(name)
    if (!found) return { name, ok: false, detail: 'this step never ran' }
    return { name, ok: found.ok === true, detail: typeof found.detail === 'string' ? found.detail : '' }
  })
  const ok = ordered.every((step) => step.ok)
  return { version: row.version, family: row.family, steps: ordered, ok }
}

/** The detail a throw becomes: one failed step that says why, never a crashed run. */
function threw(error: unknown): CellStep[] {
  const detail = error instanceof Error ? error.message : String(error)
  return [{ name: 'doctor', ok: false, detail: `the runner threw before naming a step: ${detail}` }]
}

/** A cell is verified only when every required step ran and passed. A throw is a failed step, not a crashed run. */
export function runCell(row: MatrixRow, runner: CellRunner): Cell {
  let steps: readonly CellStep[]
  try {
    steps = runner.run(row)
  } catch (error) {
    steps = threw(error)
  }
  return orderedSteps(row, steps)
}

/** A runner that talks to a real cell does IO: its answer is awaited, never coerced. */
export interface AsyncCellRunner {
  run(row: MatrixRow): Promise<readonly CellStep[]> | readonly CellStep[]
}

/** The awaited twin of runCell: a rejected promise is one failed step, exactly like a throw. */
export async function runCellAsync(row: MatrixRow, runner: AsyncCellRunner): Promise<Cell> {
  let steps: readonly CellStep[]
  try {
    steps = await runner.run(row)
  } catch (error) {
    steps = threw(error)
  }
  return orderedSteps(row, steps)
}

/** Every row, even after a failure: one wall must never hide the versions behind it. */
export function runMatrix(rows: readonly MatrixRow[], runner: CellRunner): Cell[] {
  return rows.map((row) => runCell(row, runner))
}

/** The awaited twin of runMatrix: rows run in order, so two cells never share one farm port. */
export async function runMatrixAsync(rows: readonly MatrixRow[], runner: AsyncCellRunner): Promise<Cell[]> {
  const cells: Cell[] = []
  for (const row of rows) cells.push(await runCellAsync(row, runner))
  return cells
}

/** Derived, never declared: only a cell whose every step passed counts as verified. */
export function verifiedOf(cells: readonly Cell[]): string[] {
  return cells.filter((cell) => cell.ok === true).map((cell) => cell.version)
}

export function serialize(input: {
  readonly plugin: string
  readonly ranAt: string
  readonly cells: readonly Cell[]
}): Evidence {
  return {
    schemaVersion: MATRIX_SCHEMA_VERSION,
    plugin: input.plugin,
    ranAt: input.ranAt,
    cells: input.cells,
    verified: verifiedOf(input.cells),
  }
}

/**
 * Read evidence back. Corrupt JSON names the path; an unknown schema is refused;
 * and a `verified` list that names a version its own cells did not pass is
 * rejected -- trusting it would let one bad run promote a version forever.
 */
export function parseEvidence(text: string, path = 'evidence/matrix.json'): Evidence {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`${path} is not JSON: ${detail}`)
  }
  const doc = raw as Partial<Evidence>
  if (!doc || typeof doc !== 'object' || doc.schemaVersion !== MATRIX_SCHEMA_VERSION) {
    throw new Error(`${path} carries schemaVersion ${JSON.stringify(doc?.schemaVersion)}; this build reads ${MATRIX_SCHEMA_VERSION}`)
  }
  const cells = Array.isArray(doc.cells) ? (doc.cells as Cell[]) : []
  const derived = new Set(verifiedOf(cells))
  const claimed = Array.isArray(doc.verified) ? (doc.verified as string[]) : []
  const invented = claimed.filter((version) => !derived.has(version))
  if (invented.length > 0) {
    throw new Error(`${path} claims unverified host version(s): ${invented.join(', ')}`)
  }
  return {
    schemaVersion: MATRIX_SCHEMA_VERSION,
    plugin: typeof doc.plugin === 'string' ? doc.plugin : 'unknown',
    ranAt: typeof doc.ranAt === 'string' ? doc.ranAt : '',
    cells,
    verified: claimed,
  }
}
