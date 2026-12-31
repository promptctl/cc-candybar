import { Buffer } from 'node:buffer'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { URL } from 'node:url'
import { checkCycle, checkDesign, checkPhase, checkSignoff, records } from './motion-evidence.mjs'
import { checkCandidate, historicalWorkPlans, implementationPlan } from './motion-tranche.mjs'
import { pageStamp } from '../site/asset-version.mjs'
import { checkRevision, destinations } from './check-motion-pages.mjs'

test('a main manifest cannot certify a stale catalogue or mixed study assets', () => {
  const deployed = 'f'.repeat(40)
  const url = 'https://promptctl.github.io/cc-candybar/main/studies.html'
  const current = pageStamp('studies.html', deployed) + '<link rel="stylesheet" href="./style.css?v=ffffffffffff">'
  checkRevision(current, url, deployed)
  assert.throws(() => checkRevision('<a href="./view.html">Study</a>', url, deployed), /Missing production/)
  assert.throws(() => checkRevision(current.replace('v=ffffffffffff', 'v=bbbbbbbbbbbb'), url, deployed), /Outdated/)
  const mixed = current + '<script src="../../live.js?lang=en&amp;v=bbbbbbbbbbbb"></script>'
  assert.throws(() => checkRevision(mixed, url, deployed), /Outdated/)
})

test('a standalone study must be the requested page from the full deployed revision', () => {
  const deployed = 'f'.repeat(40)
  const file = 'landscape/index.html'
  const body = '<!doctype html><title>Explorer</title><script>start()</script>'
  const current = pageStamp(file, deployed) + body
  checkRevision(current, file, deployed)
  for (const invalid of [
    body, '<p>Wrong document</p>', current + current, pageStamp(file, deployed),
    pageStamp(file, 'f'.repeat(39) + '0') + body,
    pageStamp('other/index.html', deployed) + body,
  ]) assert.throws(() => checkRevision(invalid, file, deployed), /Missing production/)
})

test('the Pages metadata before a standalone sketch preserves its one page identity', () => {
  const deployed = 'a'.repeat(40)
  const file = 'studies/colour-demo.html'
  const head = '<head><!-- gh-pages-multiplexer:noindex --><meta name="robots" content="noindex,nofollow"></head>'
  const page = pageStamp(file, deployed) + '<!doctype html><title>Colour</title>'
  checkRevision(head + page, file, deployed)
  assert.throws(() => checkRevision(head + page + page, file, deployed), /Missing production/)
  assert.throws(() => checkRevision(head + pageStamp('other.html', deployed) + page, file, deployed), /Missing production/)
  assert.throws(() => checkRevision(head + page + pageStamp('other.html', deployed), file, deployed), /Missing production/)
})

test('a study directory and its explicit index select the same file, retaining exact links', () => {
  const deployed = 'f'.repeat(40)
  const index = 'studies/night-shift/index.html'
  const page = pageStamp(index, deployed) + '<title>Light</title>'
  checkRevision(page, 'studies/night-shift/?sources', deployed)
  checkRevision(page, index + '#stage', deployed)
  const guide = pageStamp('index.html', deployed) + '<title>Guide</title>'
  checkRevision(guide, '?inspect#demo', deployed)
  assert.throws(() => checkRevision(guide, 'studies/night-shift/?sources', deployed), /Missing production/)
  checkRevision('{"version":2}', 'recording.cast', deployed)
  assert.throws(() => checkRevision('', 'recording.cast', deployed), /Empty study/)
})

test('a new missing public study fails even when the other views share a working page', () => {
  const gallery = '<a href="./?inspect#demo">Bar</a><a href="./view.html?study&amp;ink=red">Red ink</a>'
  const shipped = ['?inspect#demo', 'view.html?study&ink=red']
  assert.equal(destinations(gallery, shipped).size, 2)
  assert.throws(() => destinations(gallery, [...shipped, 'view.html?part']), /Missing production/)
  assert.throws(() => destinations('<a href="../pr-1/view.html">Preview</a>', ['../pr-1/view.html']), /Missing production/)
})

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

test('a delivery amendment retains work approved under the plan active at each record', () => {
  const from = 'Behavior: load\n\nVerify the component with a public page.'
  const current = 'Behavior: load\n\nVerify the component in a clean installation.'
  const first = '- cmt-a [R] Architecture plan | ' + hash(from) + ' | approved | check both ends'
  const next = '- cmt-c [R] Architecture plan | ' + hash(current) + ' | approved | keep the same behavior'
  const build = '- cmt-b [A] Motion build | load | first | checks'
  const pass = '- cmt-d [A] Motion pass | load | first | second | checks'
  const history = (updateTime = '2026-12-30T12:00:00.2Z', previous = from) => ({
    events: [{ issue_id: 'work', created_at: updateTime, changes: [{ field: 'plan', from: previous, to: current }] }],
    comments: [
      { id: 'cmt-b', issue_id: 'work', created_at: '2026-12-30T12:00:00.1Z' },
      { id: 'cmt-d', issue_id: 'work', created_at: '2026-12-30T12:00:00.3Z' },
    ],
  })
  function check(archive, ...lines) {
    const ticket = records('plan (v2, digest ' + hash(current) + '):\ncomments:\n' + lines.join('\n'))
    const workPlans = historicalWorkPlans('work', current, ticket.entries, archive)
    checkSignoff({ ...ticket, workPlans }, 'A')
  }

  check({ events: [], comments: [] }, next, build, pass)
  check(history(), first, build, next, pass)
  assert.throws(() => check(history(), first, build, pass, next), /approved before implementation/)
  assert.throws(() => check(history(), build, next, pass), /approved before implementation/)
  assert.throws(() => check(history(), first, build, next.replace('[R]', '[S]'), pass), /independent reviewer/)
  assert.throws(() => check(history(), first, build), /verify the current plan/)
  assert.throws(() => check(history('2026-12-30T12:00:00.09Z'), first, build, next), /approved before implementation/)
  assert.throws(() => check(history(undefined, 'Behavior: altered'), first, build, next), /behavior sequence/)
})

test('reverting a plan cannot hide work done under an unapproved amendment', t => {
  const dir = mkdtempSync(join(tmpdir(), 'motion-plan-history-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const plan = 'Behavior: load\n\nUse two owners.'
  const amendment = 'Behavior: load\n\nUse one owner.'
  const digest = hash(plan)
  const subject = 'consumer'
  const fixture = {
    ticket: { id: subject, labels: ['motion-v2', 'motion-build'], plan },
    archive: {
      events: [
        { issue_id: subject, created_at: '2026-12-30T12:00:00.1Z', changes: [{ field: 'plan', from: plan, to: amendment }] },
        { issue_id: subject, created_at: '2026-12-30T12:00:00.3Z', changes: [{ field: 'plan', from: amendment, to: plan }] },
      ],
      comments: [{ id: 'cmt-b', issue_id: subject, created_at: '2026-12-30T12:00:00.2Z' }],
    },
  }
  writeFileSync(join(dir, 'lit'), `#!/usr/bin/env node
const { ticket, archive } = JSON.parse(process.env.MOTION_LIT_FIXTURE)
if (process.argv.includes('--columns')) console.log('-')
else if (process.argv[2] === 'ls') console.log(JSON.stringify(ticket))
else if (process.argv[2] === 'export') console.log(JSON.stringify(archive))
else process.exit(1)
`, { mode: 0o755 })

  const evidence = [
    'plan (v1, digest ' + digest + '):',
    'comments:',
    '- cmt-a [R] Architecture plan | ' + digest + ' | approved | original edges',
    '- cmt-b [A] Motion build | load | first | checks',
    '- cmt-c [R] Architecture plan | ' + digest + ' | approved | original edges',
  ].join('\n')
  const script = `import { activePlan } from ${JSON.stringify(new URL('./motion-tranche.mjs', import.meta.url).href)}
import { records } from ${JSON.stringify(new URL('./motion-evidence.mjs', import.meta.url).href)}
activePlan(${JSON.stringify(subject)}, records(${JSON.stringify(evidence)}), 'A')`
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    env: { ...process.env, PATH: dir + delimiter + process.env.PATH, MOTION_LIT_FIXTURE: JSON.stringify(fixture) },
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Get the current plan approved before implementation/)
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

// [LAW:behavior-not-structure] Exercise the two independent Lit histories without releasing a live hold.
const hash = text => createHash('sha256').update(text).digest('hex')

function proposal() {
  const epic = { id: 'rigid', title: 'Moving joints', description: 'Free carriage', prompt: '', plan: '' }
  const child = (id, plan, ...labels) => ({
    id, parent: epic.id, lane: 'candymotion', labels: ['motion-v2', 'motion-build', ...labels],
    title: id, description: 'The carriage is free', prompt: 'Verify its velocity', plan
  })
  const first = child('fixed', 'Behavior: Attach the plate', 'needs-design')
  const second = child('pin', 'Behavior: Swing the plate')
  const tranche = { epic, children: [first, second], path: 'rigid.md', bytes: Buffer.from('Two free bodies\n') }
  const state = 'fixed | open | blocked\npin | open | blocked'
  epic.plan = 'Joint proposal\n\n' + checkCandidate(tranche, 'index', state)
  return { epic, first, second, tranche, state }
}

function design(plan, length = 4) {
  const digest = hash(plan)
  const comments = ['design', 'exercise', 'simplify', 'approved'].slice(0, length)
    .map(step => `- cmt-${step} [owner] Motion ${step} | ${digest} | free carriage`)
  return records(`plan (v1, digest ${digest}):\ncomments:\n` + comments.join('\n'))
}

function reviewed(plan, verdict = plan) {
  return records(`plan (v1, digest ${hash(plan)}):\ncomments:\n- cmt-a [R] Architecture plan | ${hash(verdict)} | approved | velocity`)
}

test('each proposal stage requires the exact held draft and matching evidence', () => {
  const { epic, tranche, first, second, state } = proposal()
  for (const [i, step] of ['exercise', 'simplify', 'candidate'].entries()) {
    const history = design(epic.plan, i + 1)
    assert(checkCandidate(tranche, step, state, history).includes(hash(epic.plan)))
    assert.throws(() => checkCandidate(tranche, step, state, design(epic.plan, i)), /Missing/)
    assert.throws(() => checkCandidate(tranche, step, state, design('previous', i + 1)), /digest/)
  }
  assert.throws(() => checkCandidate(tranche, 'index', state.replace('blocked', '-')), /open and blocked/)
  assert.throws(() => checkCandidate(tranche, 'index', state.replace('open', 'closed')), /open and blocked/)
  for (const change of [
    { lane: 'elsewhere' }, { parent: 'elsewhere' }, { labels: ['motion-v2'] }, { labels: ['motion-build'] },
    { labels: [...second.labels, 'motion-spec'] }, { plan: 'Behavior: path | other' },
    { plan: 'Behavior: swing\nBehavior: swing' }
  ]) {
    const invalid = { ...tranche, children: [first, { ...second, ...change }] }
    assert.throws(() => checkCandidate(invalid, 'index', state))
  }
  first.labels.pop()
  assert.throws(() => checkCandidate(tranche, 'candidate', state, design(epic.plan, 3)), /needs-design/)
})

test('Signal Foundry schedules parallel work without changing the approved behaviors', () => {
  const { epic, first, second, tranche, state } = proposal()
  epic.id = 'candybar-signal-foundry-qrnd'
  first.parent = second.parent = epic.id
  epic.plan = checkCandidate(tranche, 'index', state)
  const approved = design(epic.plan)
  const ticket = reviewed(first.plan)
  first.lane = 'candymotion-retained'
  second.lane = 'candymotion-display'
  const start = () => implementationPlan(tranche, approved, first.id, ticket, 'A')
  assert.equal(start(), first.plan)
  second.lane = 'elsewhere'
  assert.throws(start, /Wrong parent or lane/)
  second.lane = 'candymotion-display'
  second.plan += '\nBehavior: Replace a promise'
  assert.throws(start, /contents changed/)
})

test('lifting the hold and approving a child cannot bypass the current parent decision', () => {
  const { epic, tranche, first } = proposal()
  first.labels.pop()
  const ticket = reviewed(first.plan)
  const start = history => implementationPlan(tranche, history, first.id, ticket, 'A')
  assert.throws(() => start(design(epic.plan, 3)), /Missing approved evidence on rigid/)
  const prior = design(epic.plan)
  assert.equal(start(prior), first.plan)
  assert.throws(() => implementationPlan(tranche, prior, 'other', ticket, 'A'), /current tranche/)
  epic.plan = 'Changed scope\n\n' + epic.plan
  assert.throws(() => start({ ...prior, digest: hash(epic.plan) }), /changed/)
  const current = design(epic.plan, 3)
  assert.throws(() => start({ ...current, steps: [...prior.steps, ...current.steps] }), /approved/)
  assert.equal(start(design(epic.plan)), first.plan)
})

test('a consumer keeps independent review while a tranche child cannot lose its decision by moving', () => {
  const { first } = proposal()
  const application = { id: 'bar', plan: 'Run on an installed package' }
  const consumer = { ...first, id: 'bar.study', parent: 'bar', lane: 'shatter-consumer', labels: ['motion-build', 'motion-v2'] }
  const start = (child, parent, verdict = first.plan) =>
    implementationPlan({ epic: parent, children: [child] }, records(''), child.id, reviewed(child.plan, verdict), 'A')
  assert.equal(start(consumer, application), first.plan)
  assert.throws(() => start(consumer, application, 'previous'), /current plan/)
  assert.throws(() => start({ ...consumer, labels: [] }, application), /build workflow/)
  for (const [key, id] of [
    ['candybar-motion-interactions-j9av.bwv', 'candybar-motion-interactions-j9av'],
    ['candybar-motion-glasswing-u3mg.szl', 'candybar-motion-glasswing-u3mg'],
    ['candybar-lantern-relay-kbdj.dpx', 'candybar-lantern-relay-kbdj'],
    ['candybar-motion-assemblies-gdu0.i0w', 'candybar-lantern-relay-kbdj'],
    ['candybar-motion-assemblies-gdu0.plc', 'candybar-lantern-relay-kbdj'],
    ['candybar-signal-foundry-qrnd.0yb', 'candybar-signal-foundry-qrnd'],
    ['candybar-night-shift-6qg2.o1o', 'candybar-night-shift-6qg2'],
    ['candybar-break-room-4tjb.8ux', 'candybar-break-room-4tjb'],
    ['candybar-motion-assemblies-gdu0.gbz', 'candybar-break-room-4tjb'],
    ['candybar-motion-assemblies-gdu0.ni0', 'candybar-break-room-4tjb'],
    ['candybar-motion-assemblies-gdu0.h15', 'candybar-break-room-4tjb'],
    ['candybar-whole-bar-g58j.0pe', 'candybar-whole-bar-g58j']
  ]) {
    const managed = { ...first, id: key, parent: id }
    assert.throws(() => start(managed, { id, plan: 'Lost the contract' }), /Missing contract/)
    assert.throws(() => start({ ...managed, parent: application.id }, application), /original parent/)
  }
})

test('both gates detect a changed promise, even with an independently approved child plan', () => {
  const { epic, first, second, tranche, state } = proposal()
  for (const field of ['title', 'description', 'prompt', 'plan']) {
    const change = { ...second, [field]: second[field] + '\nWeld the carriage to world space' }
    const altered = { ...tranche, children: [first, change] }
    assert.throws(() => checkCandidate(altered, 'candidate', state, design(epic.plan, 3)), /contents changed/)
    assert.throws(() => implementationPlan(altered, design(epic.plan), second.id, reviewed(change.plan), 'A'), /contents changed/)
  }
  for (const change of [
    { bytes: Buffer.from('Two free bodies') }, { path: 'alias.md' }, { children: [second, first] }, { children: [first] },
    { epic: { ...epic, title: 'New proposal' } }, { epic: { ...epic, description: 'Static' } },
    { epic: { ...epic, prompt: 'Static' } }
  ]) {
    assert.throws(() => implementationPlan({ ...tranche, ...change }, design(epic.plan), first.id, reviewed(first.plan), 'A'),
      /contents changed/)
  }
})

test('the shared visible performance floor cannot change between review and implementation', () => {
  const { epic, first, tranche, state } = proposal()
  const planned = { ...tranche, performance: Buffer.from('60 new presentations') }
  epic.plan = checkCandidate(planned, 'index', state)
  const changed = { ...planned, performance: Buffer.from('60 callbacks') }
  assert.throws(() => checkCandidate(changed, 'candidate', state, design(epic.plan, 3)), /contents changed/)
  assert.throws(() => implementationPlan(changed, design(epic.plan), first.id, reviewed(first.plan), 'A'), /contents changed/)
})

test('appended implementation notes require current child signoff and cannot change the behavior list', () => {
  const { tranche, epic, first, state } = proposal()
  const prior = first.plan
  first.plan += '\n\n## Implementation notes\nMeasure velocity in the world frame.'
  assert.throws(() => checkCandidate(tranche, 'candidate', state, design(epic.plan, 3)), /Implementation notes/)
  const start = ticket => implementationPlan(tranche, design(epic.plan), first.id, ticket, 'A')
  assert.throws(() => start(reviewed(first.plan, prior)), /current plan/)
  assert.equal(start(reviewed(first.plan)), first.plan)
  const valid = first.plan
  first.plan = valid + '\nBehavior: Add an unreviewed spring'
  assert.throws(() => start(reviewed(first.plan)), /behavior declarations/)
  first.plan = valid.replace('Attach', 'Remove')
  assert.throws(() => start(reviewed(first.plan)), /contents changed/)
})

// [LAW:behavior-not-structure] Use the installed Lit resolver, including its other layers.
function preview(labels, phase) {
  const text = execFileSync('lit', ['workflows', 'dry-run', '--issue', 'example',
    '--event', phase === 'plan' ? 'work_started' : 'phase_set', '--enter', phase,
    ...labels.flatMap(label => ['--label', label])], { encoding: 'utf8' })
  const fired = [...text.matchAll(/^ {2}(motion-[\w-]+) "/gm)].map(m => m[1])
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

test('public library demos require production verification and keep engineering proofs in installed tests', () => {
  const labels = ['motion-v2', 'motion-build']
  const plan = preview(labels, 'plan').text
  assert.match(plan, /Plan public demos under EVOLUTION.md → Public delivery/)
  assert.match(plan, /visitor['’]s goal.*action.*visible result.*second choice.*changes the outcome/)
  assert.match(plan, /public library operations/)
  assert.match(plan, /fault injection.*diagnostics.*separate tests/)
  assert.match(plan, /capability ticket.*reproducible installed examples and tests/)

  const review = preview(labels, 'review').text
  assert.match(review, /When `example` ships or changes a tranche demo.*guide.*GitHub Pages preview.*before approving/)
  assert.match(review, /first-time visitor.*action.*vary the input.*visible result changes.*public library/)
  assert.match(review, /failure and recovery.*separately.*installed tests/)

  const delivery = preview(labels, 'merge').text
  assert.match(delivery, /Verify the delivered result for `example`.*documented entry point after merge/)
  assert.match(delivery, /When `example` ships or changes a tranche demo.*node scripts\/check-motion-pages\.mjs <merged-sha> <public-route>/)
  assert.match(delivery, /guide on production.*desktop and phone/)
  assert.match(delivery, /action.*second choice.*record both visible results.*deployed SHA.*public link/)
  assert.match(delivery, /tranche stays open until.*demos pass.*in production/)
})
