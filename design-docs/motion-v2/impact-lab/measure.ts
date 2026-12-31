import assert from "node:assert/strict"
import {
  ballistic,
  createTimedWorld,
  type Outcome,
  type Point,
  type WorldVector,
} from "@promptctl/candymotion"

export function value<T>(result: Outcome<T>) {
  if (!result.accepted) throw Error(result.cause)
  return result.result
}

export function close(actual: number, expected: number, error = 1e-12) {
  assert.ok(
    Math.abs(actual - expected) <= error,
    `${actual} differs from ${expected} by more than ${error}`,
  )
}

export const host = (ms: number) => ({ unit: "host ms", value: ms }) as const
export const tick = (n: number) => ({ unit: "simulation tick", value: n }) as const
export const clock = (ms: number) => createTimedWorld(Symbol(), { unit: "simulation ms", value: ms })
export const world = (x: number, y = 0): Point<"world"> => ({ frame: "world", x, y })
export const vector = <U extends string>(unit: U, x: number, y = 0): WorldVector<U> => ({
  frame: "world",
  x: { unit, value: x },
  y: { unit, value: y },
})
export const gravity = (y: number) => ballistic(vector("m/s²", 0, y))
