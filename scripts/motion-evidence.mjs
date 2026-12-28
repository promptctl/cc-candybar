import assert from 'node:assert/strict'

// [LAW:parse-dont-validate] Read only dedicated first lines in Lit's chronological comment section.
export function records(ticket) {
  const comments = ticket.split(/^comments:\s*$/m)[1] ?? ''
  return [...comments.matchAll(/^- cmt-\S+ \[[^\n]*?\] Motion (.*)$/gm)]
    .map(([, line]) => line.split('|').map(field => field.trim()))
}

export function checkDesign(entries, step, revision) {
  const start = entries.findLastIndex(([action]) => action === 'design')
  const current = entries.slice(Math.max(0, start))
  const order = ['design', 'exercise', 'simplify', 'approved']
  const required = { exercise: 1, simplify: 2, candidate: 3, approved: 4 }[step]
  assert(required, 'Use exercise, simplify, candidate or approved')
  assert(current.length >= required, 'Missing ' + order[current.length] + ' evidence on the specification epic')
  for (const [i, [action, digest, evidence]] of current.entries()) {
    assert.equal(action, order[i], 'Expected ' + order[i] + ' before ' + action)
    assert(digest && evidence, 'Missing revision or evidence for ' + action)
  }
  assert(current.length === required || step === 'candidate' && current.length === 4,
    'Wrong design step. Check the latest Motion comments.')
  if (current.length >= 2) assert.equal(current[1][1], current[0][1], 'Exercise the proposed revision')
  if (current.length === 4) assert.equal(current[3][1], current[2][1], 'Approval must cover the simplified revision')
  if (revision !== undefined) assert.equal(current.at(-1)[1], revision, 'The specification changed. Check the revised proposal.')
}

// [LAW:one-source-of-truth] The plan supplies the behaviors. Each pass starts at the preceding measured result.
export function checkCycle(plan, entries, step) {
  const behaviors = [...plan.matchAll(/^Behavior: (.+)$/gm)].map(([, name]) => name.trim())
  assert(behaviors.length && behaviors.every(Boolean) && new Set(behaviors).size === behaviors.length,
    'Plan needs distinct Behavior: lines in execution order')
  const sequence = behaviors.flatMap(name => ['build', 'pass', 'pass'].map(action => [action, name]))
  for (const [i, row] of entries.entries()) {
    const [action, name, revision, count, checks, removed] = row
    assert.deepEqual([action, name], sequence[i], 'Unexpected step or behavior at record ' + (i + 1))
    assert(revision && /^\d+$/.test(count) && Number.isSafeInteger(Number(count)) && checks,
      'Supply a revision or diff, production line count and checks for ' + name)
    if (action === 'pass') {
      const prior = entries[i - 1]
      assert(removed, 'Name the dependency removed in this pass')
      assert(revision !== prior[2] && Number(count) < Number(prior[3]), 'Pass must reduce code from ' + prior[2])
      assert(removed !== prior[5], 'Each pass needs independent dependency evidence')
    }
  }
  const [expected, name] = sequence[entries.length] ?? ['review', 'all behaviors']
  assert.equal(step, expected, 'Expected ' + expected + ' for ' + name)
  return name
}
