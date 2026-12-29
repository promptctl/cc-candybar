import assert from 'node:assert/strict'
import { candidate } from './motion-tranche.mjs'

try {
  const [step, epic, contract] = process.argv.slice(2)
  assert(process.argv.length === 5 && step && epic && contract && ['index', 'exercise', 'simplify', 'candidate'].includes(step),
    'Use check-tranche.mjs index|exercise|simplify|candidate <epic> <contract.md>')
  console.log(candidate(step, epic, contract))
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
