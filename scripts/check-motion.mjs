import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { checkCycle, checkDesign, checkSignoff, records } from './motion-evidence.mjs'

const spec = 'candybar-motion-contracts-21t5'
const foundation = 'candybar-motion-foundation-lejn'
const root = fileURLToPath(new URL('../design-docs/motion-v2/', import.meta.url))
const lit = (...args) => execFileSync('lit', args, { encoding: 'utf8' }).trim()
const read = file => readFileSync(root + file, 'utf8')

// [LAW:verifiable-goals] Derive the coverage targets from the approved tables.
function table(text, header, width = 3) {
  const rows = text.split('| ' + header + ' |')[1]?.split('\n\n')[0].split('\n').slice(2)
  assert(rows?.length, 'Missing table for ' + header)
  return rows.map(row => {
    const fields = row.split('|').slice(1, -1).map(cell => cell.trim())
    assert(fields.length === width && fields.every(Boolean), 'Incomplete row ' + row)
    return fields[0].replaceAll('**', '')
  }).sort()
}

function checkSpecification() {
  // [LAW:one-source-of-truth] The checked tables are the ones in the review digest.
  const docs = {
    core: read('CORE.DESIGN.md'),
    model: read('MODEL.md'),
    participation: read('PARTICIPATION.md'),
    examples: read('authoring.ts'),
    conformance: read('CONFORMANCE.md')
  }
  const revision = createHash('sha256').update(JSON.stringify(Object.values(docs))).digest('hex').slice(0, 16)
  const roles = table(docs.core, 'Participant')
  const scenarios = table(docs.core, 'Scenario', 2)
  const sections = docs.participation.split(/^### \d+\. /m).slice(1)
  assert.deepEqual(sections.map(s => s.split('\n')[0]).sort(), roles)
  for (const section of sections) {
    for (const label of ['Provides', 'World provides', 'Check.']) {
      assert(section.includes('**' + label + '** '), 'Missing ' + label + ' for ' + section.split('\n')[0])
    }
  }
  assert.deepEqual(table(docs.conformance, 'Scenario'), scenarios)
  checkExamples()
  console.log('Checked', roles.length, 'roles,', scenarios.length, 'scenarios and TypeScript examples. Revision', revision)
  return revision
}

function checkExamples() {
  const options = { strict: true, noEmit: true, types: [], lib: ['lib.es2022.d.ts'], target: ts.ScriptTarget.ES2022 }
  const program = ts.createProgram([root + 'authoring.ts'], options)
  const errors = ts.getPreEmitDiagnostics(program)
  assert(!errors.length, ts.formatDiagnostics(errors, ts.createCompilerHost(options)))
}

function check(step, id) {
  const revision = checkSpecification()
  if (!step) return
  const history = records(lit('show', spec))
  if (!id) return checkDesign(history, step, revision)
  assert(['plan', 'build', 'pass', 'review', 'merge'].includes(step), 'Use plan, build, pass, review or merge with a ticket')
  const [state, blocked, tags] = lit('ls', '--ids', id, '--columns', 'state,blocked,labels').split(' | ')
  assert(state === 'in_progress' && blocked === '-', 'Expected an active, unblocked ticket')
  assert(tags, 'Expected workflow labels on ' + id)
  const labels = tags.split(',')
  assert(labels.includes('motion-v2') && labels.includes('motion-build') && !labels.includes('motion-spec'),
    'Expected only the build workflow for this CandyMotion ticket')
  assert.equal(lit('show', spec, '--field', 'status'), 'closed', 'Specification review is still open')
  if (step === 'build' || step === 'pass') assert.equal(lit('show', id, '--field', 'phase'), 'impl', 'Enter implementation first')
  // [LAW:locality-or-seam] Approval pins the initial model. Later counterexamples can refine the current specification.
  const ticket = lit('show', id)
  const results = records(ticket)
  const starting = !results.length && !lit('ls', '--parent', foundation, '--status', 'closed', '--columns', 'id')
  checkDesign(history, 'approved', starting ? revision : undefined)
  const author = lit('show', id, '--field', 'assignee')
  checkSignoff(ticket, author)
  const action = step === 'plan' ? 'build' : step === 'merge' ? 'review' : step
  const item = checkCycle(lit('show', id, '--field', 'plan'), results, action)
  if (step === 'merge') checkSignoff(ticket, author, execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim())
  console.log(step, item)
}

try {
  assert(process.argv.length <= 4, 'Use check-motion.mjs [step [ticket]]')
  check(...process.argv.slice(2))
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
