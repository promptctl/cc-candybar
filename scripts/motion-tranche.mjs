import assert from 'node:assert/strict'
import { constants } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { parseAllDocuments } from 'yaml'
import { behaviorNames, checkCycle, checkDesign, checkSignoff, records } from './motion-evidence.mjs'

const heading = '## Candidate contents'
const notes = '\n\n## Implementation notes\n'
// [LAW:locality-or-seam] Keep the approved scope attached to these IDs even after a move or missing index.
const lantern = 'candybar-lantern-relay-kbdj'
const fracture = 'candybar-break-room-4tjb'
const foundry = 'candybar-signal-foundry-qrnd'
const mvp = [
  foundry, 'candybar-night-shift-6qg2', fracture, 'candybar-whole-bar-g58j'
]
const tranches = ['candybar-motion-interactions-j9av', 'candybar-motion-glasswing-u3mg', lantern, ...mvp]
const targets = 'design-docs/motion-v2/MVP.md'
const moved = new Map([
  ['candybar-motion-assemblies-gdu0.i0w', lantern],
  ['candybar-motion-assemblies-gdu0.plc', lantern],
  ['candybar-motion-assemblies-gdu0.gbz', fracture],
  ['candybar-motion-assemblies-gdu0.ni0', fracture],
  ['candybar-motion-assemblies-gdu0.h15', fracture]
])
const digest = text => createHash('sha256').update(text).digest('hex')
const root = fileURLToPath(new URL('..', import.meta.url))

// [LAW:effects-at-boundaries] Read the authored fields separately from the workflow state.
export const lit = (...args) => execFileSync('lit', args, { encoding: 'utf8' }).trim()
const siblings = id => ['--parent', id, '--status', 'open,in_progress,closed', '--sort', 'rank:asc']

function tickets(...args) {
  return parseAllDocuments(lit('ls', '--format', 'yaml', ...args)).map(doc => {
    assert(!doc.errors.length, doc.errors.join('\n'))
    return doc.toJS()
  })
}

function readEpic(id) {
  const [epic] = tickets('--ids', id)
  assert(epic?.id === id && epic.type === 'epic', 'Expected an epic for ' + id)
  return epic
}

function readTranche(epic, path) {
  const performance = mvp.includes(epic.id) ? readFileSync(resolve(root, targets)) : undefined
  return { epic, children: tickets(...siblings(epic.id)), path, bytes: readFileSync(resolve(root, path)), performance }
}

function authored({ title, description, prompt }, plan) {
  return digest(JSON.stringify([title, description, prompt, plan]))
}

function checkBuild({ labels, id }) {
  assert(labels.includes('motion-v2') && labels.includes('motion-build') && !labels.includes('motion-spec'),
    'Expected only the build workflow on ' + id)
}

function sharedContract(epic, bytes) {
  const revision = digest(bytes)
  const prefix = 'Shared ' + targets + '  '
  // These existing indexes predate the combined schedule and demo edit.
  // Match that exact roadmap before retaining either historical digest.
  if (mvp.includes(epic.id) && revision === '67450bd72b058e507748b5a85f4ac5c361bccafd71c458680004781f42111912') {
    const previous = prefix + (epic.id === mvp[0]
      ? '3cc51ec72f62b529b73de46037f084b38bdea36cf42a503d402f793964bac3f4'
      : '8a49c9c3149a888606e871b46da5448b826e99f466c8017f4eda07283493f909')
    if (epic.plan.includes('\n' + previous + '\n')) return previous
  }
  return prefix + revision
}

// [LAW:one-source-of-truth] The epic plan pins its own prose through Lit's digest.
// Its index binds every other reviewed input, including the order of the tickets.
function index({ epic, children, path, bytes, performance }) {
  assert(path, 'Missing contract in the candidate index for ' + epic.id)
  assert(children.length, 'Missing implementation tickets for ' + epic.id)
  const lines = children.map(child => {
    const { id, lane, parent, plan } = child
    // Signal Foundry can schedule independent implementation lanes. Their
    // reviewed IDs, order, contracts and behavior checks remain the same.
    const parallel = epic.id === foundry && /^candymotion-[a-z0-9]+$/.test(lane)
    assert(parent === epic.id && (lane === 'candymotion' || parallel), 'Wrong parent or lane on ' + id)
    checkBuild(child)
    checkCycle(plan, [], 'build')
    assert.doesNotMatch(plan, /^Behavior:.*\|/m, 'Remove the field separator from behavior names on ' + id)
    assert(!plan.includes(notes), 'Reserve Implementation notes for after tranche approval on ' + id)
    return '- ' + id + '  ' + authored(child, plan)
  })
  return [heading, '', 'Contract ' + path + '  ' + digest(bytes),
    ...(performance ? [sharedContract(epic, performance)] : []),
    'Epic ' + epic.id + '  ' + authored(epic, ''), '', ...lines].join('\n')
}

function verify(epic, history, step, contents) {
  assert.equal(history.digest, digest(epic.plan), 'Expected the current plan digest for ' + epic.id)
  assert(epic.plan.endsWith('\n\n' + contents) || epic.plan === contents,
    'Candidate contents changed on ' + epic.id + '. Check the contract, authored fields and ordered plans.')
  checkDesign(history.steps, step, history.digest, epic.id)
}

export function checkCandidate(tranche, step, state, history) {
  const contents = index(tranche)
  const { epic, children } = tranche
  assert(children[0].labels.includes('needs-design'), 'Hold the lead ticket with needs-design')
  assert.equal(state, children.map(({ id }) => id + ' | open | blocked').join('\n'),
    'Keep every implementation ticket open and blocked for review')
  if (step === 'index') return contents
  verify(epic, history, step, contents)
  const count = children.reduce((n, child) => n + child.plan.match(/^Behavior: /gm).length, 0)
  return `${step} ${history.digest} · ${children.length} tickets, ${count} behaviors, held for review`
}

export function candidate(step, id, path) {
  const tranche = readTranche(readEpic(id), path)
  const state = lit('ls', '--columns', 'id,state,blocked', ...siblings(id))
  return checkCandidate(tranche, step, state, records(lit('show', id)))
}

function checkApproval(tranche, history) {
  // [LAW:single-enforcer] Only later implementation details belong to child review alone.
  const plans = tranche.children.map(child => {
    const [plan, ...details] = child.plan.split(notes)
    assert(details.length <= 1 && !details.some(text => /^Behavior:/m.test(text)),
      'Keep behavior declarations outside Implementation notes on ' + child.id)
    return { ...child, plan }
  })
  verify(tranche.epic, history, 'approved', index({ ...tranche, children: plans }))
}

// Use the exact plan in effect at each retained work record when the current plan changed.
export function historicalWorkPlans(id, current, entries, archive) {
  const moment = ({ created_at }) => created_at.replace(/Z$/, '')
  const timeline = []
  for (const event of archive.events) {
    if (event.issue_id !== id) continue
    const change = event.changes.find(change => change.field === 'plan')
    if (change) timeline.push({ time: moment(event), from: change.from, to: change.to })
  }
  if (!timeline.length) return new Map()
  timeline.sort((a, b) => a.time.localeCompare(b.time))
  const initial = timeline[0]
  assert(initial && timeline.at(-1)?.to === current, 'Expected current plan in the Lit history for ' + id)
  const times = new Map(archive.comments.filter(comment => comment.issue_id === id)
    .map(comment => [comment.id, moment(comment)]))
  const expected = behaviorNames(current)
  const workPlans = new Map()
  for (const entry of entries) {
    if (entry.kind !== 'Motion' || !['build', 'pass'].includes(entry.fields[0])) continue
    const time = times.get(entry.id)
    assert(time, 'Missing Lit work record ' + entry.id)
    assert(!timeline.some(version => version.time === time), 'Ambiguous plan revision for work record ' + entry.id)
    const plan = timeline.findLast(version => version.time < time)?.to ?? initial.from
    assert.deepEqual(behaviorNames(plan), expected, 'Work record predates the current behavior sequence')
    workPlans.set(entry.id, digest(plan))
  }
  return workPlans
}

export function implementationPlan(tranche, history, id, ticket, author, archive = undefined) {
  const { epic, children } = tranche
  const current = children.find(child => child.id === id)
  assert(current, 'Expected ' + id + ' in the current tranche')
  const owner = moved.get(id) ?? tranches.find(key => id.startsWith(key + '.'))
  if (owner) assert.equal(epic?.id, owner, 'Expected the original parent for ' + id)
  if (tranche.path || tranches.includes(epic?.id)) checkApproval(tranche, history)
  else checkBuild(current)
  assert.equal(ticket.digest, digest(current.plan), 'Expected the current implementation plan for ' + id)
  const workPlans = archive && historicalWorkPlans(id, current.plan, ticket.entries, archive)
  checkSignoff({ ...ticket, workPlans }, author)
  return current.plan
}

export function activePlan(id, ticket, author) {
  const parent = lit('ls', '--ids', id, '--columns', 'parent')
  const epic = parent === '-' ? undefined : readEpic(parent)
  const path = epic?.plan.match(/^## Candidate contents\n\nContract (.+) {2}[a-f0-9]{64}$/m)?.[1]
  const work = path ? readTranche(epic, path) : { epic, children: tickets('--ids', id) }
  const archive = ticket.steps.length ? JSON.parse(execFileSync('lit', ['export'], {
    encoding: 'utf8', maxBuffer: constants.MAX_STRING_LENGTH,
  })) : undefined
  return implementationPlan(work, path && records(lit('show', parent)), id, ticket, author, archive)
}
