import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'
import { checkCycle, checkDesign, records } from './motion-evidence.mjs'

test('the exercised draft and the simplified revision are both identified before approval', () => {
  const design = [['design', 'first', 'model'], ['exercise', 'first', 'cases'], ['simplify', 'second', 'repeated cases']]
  const approved = [...design, ['approved', 'second', 'decision source']]
  checkDesign(design.slice(0, 1), 'exercise', 'first')
  checkDesign(design.slice(0, 2), 'simplify', 'first')
  checkDesign(design, 'candidate', 'second')
  checkDesign(approved, 'approved', 'second')
  assert.throws(() => checkDesign(design, 'approved', 'second'))
  assert.throws(() => checkDesign(approved, 'approved', 'third'))
  assert.throws(() => checkDesign(approved.slice(1), 'approved', 'second'))
  assert.throws(() => checkDesign(approved.toSpliced(1, 1), 'candidate', 'second'))
  assert.throws(() => checkDesign(approved.toSpliced(2, 1), 'approved', 'second'))
  assert.throws(() => checkDesign(approved.toSpliced(3, 1, ['approved', 'first', 'stale']), 'approved', 'second'))
  assert.throws(() => checkDesign([...approved, design[0]], 'approved', 'first'))
})

test('only Lit comment headers supply evidence, in delivery order', () => {
  const comments = records('description:\nMotion signoff\ncomments:\n- cmt-123 [user] Motion design | r | cases\n  Motion exercise\n- cmt-456 [user] Motion exercise | r | results')
  assert.deepEqual(comments, [['design', 'r', 'cases'], ['exercise', 'r', 'results']])
})

test('each planned behavior requires two independent reductions before the next behavior or review', () => {
  const plan = 'Behavior: wake\nBehavior: sleep'
  const steps = ['wake', 'sleep'].flatMap(name => [
    ['build', name, name + '1', '113', 'tests'],
    ['pass', name, name + '2', '101', 'tests', 'removed the duplicate clock'],
    ['pass', name, name + '3', '100', 'tests', 'removed the running flag']
  ])
  for (const [i, [action, name]] of steps.entries()) {
    const prior = steps.slice(0, i)
    assert.equal(checkCycle(plan, prior, action), name)
    assert.throws(() => checkCycle(plan, prior, 'review'))
    assert.throws(() => checkCycle(plan, prior, action === 'pass' ? 'build' : 'pass'))
  }
  assert.equal(checkCycle(plan, steps, 'review'), 'all behaviors')
  assert.throws(() => checkCycle(plan, steps.toSpliced(2, 1), 'review'))
  assert.throws(() => checkCycle('', [], 'review'))
  for (const change of [{ 2: 'wake2' }, { 3: '101' }, { 3: '102' }, { 3: '' }, { 4: '' }, { 5: '' }, { 5: 'removed the duplicate clock' }]) {
    const failed = steps.map((row, i) => i === 2 ? Object.assign([...row], change) : row)
    assert.throws(() => checkCycle(plan, failed, 'review'))
  }
})

// [LAW:behavior-not-structure] Use the installed Lit resolver, including its other layers.
function preview(labels, phase) {
  const text = execFileSync('lit', ['workflows', 'dry-run', '--issue', 'example',
    '--event', phase === 'plan' ? 'work_started' : 'phase_set', '--enter', phase,
    ...labels.flatMap(label => ['--label', label])], { encoding: 'utf8' })
  const fired = [...text.matchAll(/^  (motion-[\w-]+) "/gm)].map(m => m[1])
  return { fired, text }
}

test('only the requested CandyMotion workflow fires for every phase', () => {
  for (const [phase, design, code] of [
    ['plan', 'motion-design', 'motion-investigate'],
    ['impl', 'motion-spec', 'motion-plan'],
    ['review', 'motion-spec-review', 'motion-review'],
    ['merge', 'motion-spec-deliver', 'motion-deliver']
  ]) {
    for (const [kind, name] of [['motion-spec', design], ['motion-build', code]]) {
      const { fired, text } = preview(['motion-v2', kind], phase)
      assert.deepEqual(fired, [name])
      assert.doesNotMatch(text, /\/goal\b/)
    }
    assert.deepEqual(preview(['unrelated'], phase).fired, [])
  }
})

test('the resolved implementation loop stops after one behavior and preserves both identical passes', () => {
  const { text } = preview(['motion-v2', 'motion-build'], 'impl')
  const steps = text.split('\n').map(line => line.trim()).filter(line => line.startsWith('- '))
  assert.equal(steps.length, 3)
  assert.match(steps[0] ?? '', /Implement exactly one behavior.*check-motion\.mjs build example.*stop there/)
  assert.match(steps[1] ?? '', /Perform one full consistency pass.*check-motion\.mjs pass example.*entire CandyMotion codebase/)
  assert.equal(steps[1], steps[2])
  assert.match(text, /check-motion\.mjs review example/)
})
