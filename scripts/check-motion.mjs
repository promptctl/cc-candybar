import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { checkCycle, checkDesign, checkPhase, checkSignoff, records } from './motion-evidence.mjs'
import { activePlan, lit } from './motion-tranche.mjs'

const spec = 'candybar-motion-contracts-21t5'
const foundation = 'candybar-motion-foundation-lejn'
const root = fileURLToPath(new URL('../design-docs/motion-v2/', import.meta.url))
const read = file => readFileSync(root + file, 'utf8')

function specificationRevision() {
  // Keep the file order used by the original approval.
  const files = ['CORE.DESIGN.md', 'MODEL.md', 'PARTICIPATION.md', 'authoring.ts', 'CONFORMANCE.md']
  return createHash('sha256').update(JSON.stringify(files.map(read))).digest('hex').slice(0, 16)
}

function checkExamples() {
  const options = { strict: true, noEmit: true, types: [], lib: ['lib.es2022.d.ts'], target: ts.ScriptTarget.ES2022 }
  const program = ts.createProgram([root + 'authoring.ts'], options)
  const errors = ts.getPreEmitDiagnostics(program)
  assert(!errors.length, ts.formatDiagnostics(errors, ts.createCompilerHost(options)))
}

function check(step, id) {
  checkExamples()
  const revision = specificationRevision()
  console.log('Checked TypeScript examples. Revision', revision)
  if (!step) return
  const history = records(lit('show', spec)).steps
  if (!id) return checkDesign(history, step, revision)
  const [state, blocked] = lit('ls', '--ids', id, '--columns', 'state,blocked').split(' | ')
  assert(state === 'in_progress' && blocked === '-', 'Expected an active, unblocked ticket')
  assert.equal(lit('show', spec, '--field', 'status'), 'closed', 'Specification review is still open')
  checkPhase(step, lit('show', id, '--field', 'phase'))
  // [LAW:locality-or-seam] Approval pins the initial model. Later counterexamples can refine the current specification.
  const ticket = records(lit('show', id))
  const starting = !ticket.steps.length && !lit('ls', '--parent', foundation, '--status', 'closed', '--columns', 'id')
  checkDesign(history, 'approved', starting ? revision : undefined)
  const author = lit('show', id, '--field', 'assignee')
  const plan = activePlan(id, ticket, author)
  const action = step === 'plan' ? 'build' : step === 'merge' ? 'review' : step
  const item = checkCycle(plan, ticket.steps, action)
  if (step === 'merge') {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    checkSignoff(ticket, author, head)
    console.log('Verified commit', head)
  } else console.log(step, item)
}

try {
  assert(process.argv.length <= 4, 'Use check-motion.mjs [step [ticket]]')
  check(...process.argv.slice(2))
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
