import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'
import { checkCycle, checkDesign, checkPhase, checkSignoff, records } from './motion-evidence.mjs'

test('the current plan needs its own independent decision before the first build', () => {
  const digest = 'a'.repeat(64)
  const ticket = `plan (v2, digest ${digest}):\n  Behavior: load\ncomments:\n`
  const approval = `- cmt-a [R] Architecture plan | ${digest} | approved | remove only the required endpoint`
  const build = '- cmt-b [A] Motion build | load | first | checks'
  const check = (...lines) => checkSignoff(records(ticket + lines.join('\n')), 'A')
  for (const invalid of [
    [], [approval.replace('[R]', '[A]')], [approval.replace('[R]', '[unknown]')],
    [approval.replace(digest, 'b'.repeat(64))], [approval, approval.replace('approved', 'changes')],
    [approval, '- cmt-c [A] Motion restart | discarded'], [build, approval],
    [approval.replace(digest, 'b'.repeat(64)), build, approval],
    [approval, build.replace('[A]', '[R]')], [approval, build.replace('[A]', '[unknown]')]
  ]) assert.throws(() => check(...invalid))
  check(approval)
  check(approval, build)
  check(approval, build, '- cmt-c [A] Motion restart | discarded', approval.replace('[R]', '[S]'))
})

test('only the independent reviewer can approve the candidate after both passes', () => {
  const report = (who, decision) => `- cmt-5 [${who}] Architecture review | sha | ${decision} | A storage change left the solver idle, a changed width woke it`
  const build = 'comments:\n- cmt-1 [X] Motion pass | old\n- cmt-2 [A] Motion restart | new\n- cmt-3 [B] Motion build | input'
  assert.deepEqual(records(build).steps, [['build', 'input']])
  const check = (text, revision = 'sha') => checkSignoff(records(build + '\n' + text), 'A', revision)
  for (const actor of ['A', 'B', 'unknown']) assert.throws(() => check(report(actor, 'approved')))
  const blocked = report('R', 'changes') + '\n- cmt-6 [A] Resolved and checked'
  const changed = blocked + '\n- cmt-7 [A] Motion pass | input'
  assert.throws(() => check(''))
  assert.throws(() => check(blocked))
  assert.throws(() => check(changed + '\n' + report('S', 'approved')))
  const cleared = changed + '\n' + report('R', 'approved')
  check(cleared)
  assert.throws(() => check(cleared, 'new'))
  assert.throws(() => check(cleared + '\n- cmt-8 [A] Motion pass | input'))
})

test('every counted pass affects both review chronology and author identity after a handoff', () => {
  const build = '- cmt-1 [A] Motion  build | width | a | checks'
  const first = '- cmt-2 [A] Motion  pass | width | a | b | checks'
  const second = '- cmt-3 [A] Motion  pass| width | b | c | checks'
  const approved = '- cmt-4 [R] Architecture review | head | approved | case'
  const changes = '- cmt-5 [R] Architecture review| head | changes | blocker'
  const check = (...end) => {
    const ticket = records(['comments:', build, first, ...end].join('\n'))
    checkCycle('Behavior: width', ticket.steps, 'review')
    checkSignoff(ticket, 'B', 'head')
  }
  check(second, approved)
  assert.throws(() => check(approved, second), /independent/)
  assert.throws(() => check(second, approved.replace('[R]', '[A]')), /independent/)
  assert.throws(() => check(second, approved, changes), /outstanding/)
})

test('review and merge checks cover only the adjacent workflow phases', () => {
  for (const phase of ['', 'plan', 'impl', 'review', 'merge']) {
    for (const [step, phases] of Object.entries({ review: ['impl', 'review'], merge: ['review', 'merge'] })) {
      if (phases.includes(phase)) checkPhase(step, phase)
      else assert.throws(() => checkPhase(step, phase))
    }
  }
})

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
  assert.deepEqual(comments.steps, [['design', 'r', 'cases'], ['exercise', 'r', 'results']])
})

test('each behavior needs two passes starting from the result actually received', () => {
  const plan = 'Behavior: wake\nBehavior: sleep'
  const steps = ['wake', 'sleep'].flatMap(name => [
    ['build', name, name + '1', 'two sources and an idle control'],
    ['pass', name, name + '1', name + '2', 'change the source without changing the host'],
    ['pass', name, name + '2', name + '3', 'vary playback without changing the source']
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
  for (const invalid of [
    ['pass', 'wake', 'wake1', 'wake3', 'skipped the first result'],
    ['pass', 'wake', 'wake2', 'wake2', 'same revision'],
    ['pass', 'wake', 'wake2', 'wake1', 'recycled build'],
    ['pass', 'wake', 'wake2', 'wake3', ''],
    ['pass', 'wake', 'wake3', '100', 'checks', 'removed an import']
  ]) assert.throws(() => checkCycle(plan, steps.toSpliced(2, 1, invalid), 'review'))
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
  const plan = preview(['motion-v2', 'motion-build'], 'plan').text
  assert.match(plan, /Architecture plan \|/)
  assert.match(plan, /check-motion\.mjs plan example/)
  const { text } = preview(['motion-v2', 'motion-build'], 'impl')
  const steps = text.split('\n').map(line => line.trim()).filter(line => line.startsWith('- '))
  assert.equal(steps.length, 3)
  assert.match(steps[0] ?? '', /Implement exactly one behavior.*check-motion\.mjs build example.*stop there/)
  assert.match(steps[1] ?? '', /Perform one full consistency pass.*check-motion\.mjs pass example.*entire CandyMotion codebase/)
  assert.match(steps[1] ?? '', /consistency-pass/)
  assert.equal(steps[1], steps[2])
  assert.match(text, /check-motion\.mjs review example/)
})

test('the independent reviewer judges both passes before a motion merge', () => {
  const labels = ['motion-v2', 'motion-build']
  const { text } = preview(labels, 'review')
  assert.match(text, /Assign a fresh reviewer/)
  assert.match(text, /both full consistency passes/)
  assert.match(text, /Architecture review \|/)
  for (const phase of ['review', 'merge']) {
    assert.match(preview(labels, phase).text, /check-motion\.mjs merge example.*gh pr merge --match-head-commit/)
  }
})
