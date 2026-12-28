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
  // [LAW:locality-or-seam] The first approval at e031de88c included EVOLUTION.md.
  // Compare its five design files so editing workflow guidance cannot change the model.
  const recorded = current.at(-1)[1]
  const model = current.length === 4 && recorded === '6c4dd219dff4ff37' ? '77ceebe644581655' : recorded
  if (revision !== undefined) assert.equal(model, revision, 'The specification changed. Check the revised proposal.')
}

// [LAW:one-source-of-truth] The plan supplies the behaviors. Each pass starts at the preceding result.
export function checkCycle(plan, entries, step) {
  const behaviors = [...plan.matchAll(/^Behavior: (.+)$/gm)].map(([, name]) => name.trim())
  assert(behaviors.length && behaviors.every(Boolean) && new Set(behaviors).size === behaviors.length,
    'Plan needs distinct Behavior: lines in execution order')
  const sequence = behaviors.flatMap(name => ['build', 'pass', 'pass'].map(action => [action, name]))
  const results = new Set()
  for (const [i, row] of entries.entries()) {
    const [action, name] = row
    assert.deepEqual([action, name], sequence[i], 'Unexpected step or behavior at record ' + (i + 1))
    assert(row.length === (action === 'pass' ? 5 : 4) && row.every(Boolean),
      'Supply the revision and checks in the Motion ' + action + ' format for ' + name)
    if (action === 'pass') assert.equal(row[2], entries[i - 1].at(-2), 'Start from the preceding result')
    const result = row.at(-2)
    assert(!results.has(result), 'Repeated result ' + result)
    results.add(result)
  }
  const [expected, name] = sequence[entries.length] ?? ['review', 'all behaviors']
  assert.equal(step, expected, 'Expected ' + expected + ' for ' + name)
  return name
}
