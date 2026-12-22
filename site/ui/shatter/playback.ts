import { assemble, scramble, shatter, stage, waitForEffects, type Item, type Layer, type Operation, type Stage } from "./sequence";
import { holds, step } from "./matter";

export type Example = "shatter" | "assemble" | "chain";
export interface Demo<T extends Item> {
  example: Example;
  source: T;
  next: T;
  seed: number;
  gravity: number;
  wait: boolean;
  reading: number;
}

type Command =
  | { kind: "gravity"; value: number }
  | { kind: "lettering"; value: boolean }
  | { kind: "depart"; reading: number }
  | { kind: "introduce" };

function call(ops: readonly Operation<Item>[]) {
  const actions = ops.map((op) => {
    switch (op.kind) {
      case "enter": return op.ink?.seconds ? "assemble(next, { ink: scramble() })" : "assemble(next)";
      case "exit": return "shatter()";
      case "settle": return "waitForEffects()";
    }
  });
  return "stage.play(" + actions.join(", ") + ")";
}

// [LAW:effects-at-boundaries] Scrubbing belongs to the player. Keep dated
// control inputs, never sampled positions or an extra render loop.
export function playback<T extends Item>(demo: Demo<T>, lettering: boolean) {
  const { example, next, source } = demo;
  const ink = scramble();
  const incoming = assemble(next, { ink });
  const retired = new WeakMap<Layer<T>, number>();
  const history: { at: number; command: Command }[] = [];
  const recipe: Operation<T>[] = [];
  if (example !== "assemble") recipe.push(shatter());
  if (example === "chain" && demo.wait) recipe.push(waitForEffects());
  if (example !== "shatter") recipe.push(incoming);
  let cursor = 0;
  let lines: string[] = [];
  function play(world: Stage<T>, ops: Operation<T>[], reading?: number) {
    const previous = world.current;
    world.play(...ops);
    if (previous && reading !== undefined) retired.set(previous, reading);
    lines.push(call(ops));
  }
  function setInk(enabled: boolean) {
    ink.seconds = enabled ? scramble().seconds : 0;
  }
  function begin() {
    cursor = 0;
    lines = [];
    setInk(lettering);
    const world = stage(example === "assemble" ? null : source, demo.seed);
    world.gravity = demo.gravity;
    play(world, recipe, demo.reading);
    return world;
  }
  let world = begin();
  function apply(command: Command) {
    switch (command.kind) {
      case "gravity": world.gravity = command.value; break;
      case "lettering": setInk(command.value); break;
      case "depart": play(world, [shatter()], command.reading); break;
      case "introduce": play(world, [incoming]); break;
    }
  }
  function seek(at: number) {
    // The UI and replay use the same ticks. A sub-tick slider change
    // must not undo a command issued on that frame.
    at = Math.round(at / step) * step;
    if (at < world.time) world = begin();
    while (cursor < history.length && history[cursor]!.at <= at) {
      const event = history[cursor++]!;
      world.advanceTo(event.at);
      apply(event.command);
    }
    world.advanceTo(at);
    return world;
  }
  return {
    seek,
    get world() { return world; },
    get lettering() { return ink.seconds > 0; },
    get idle() { return cursor === history.length && world.idle; },
    tokensAt(layer: Layer<T>, live: number) {
      if (!layer.retired) return live;
      const reading = retired.get(layer);
      if (reading === undefined) throw Error("Missing reading for a retired layer");
      return reading;
    },
    issue(command: Command) {
      apply(command);
      history.splice(cursor, history.length - cursor, { at: world.time, command });
      cursor++;
    },
    code() { return lines.join("\n"); },
  };
}

export function status(world: Pick<Stage<Item>, "current" | "layers" | "idle">) {
  const outgoing = world.layers.filter((l) => l.retired);
  const breaking = outgoing.some((l) => l.supports.some(holds));
  const arriving = world.current?.supports.some((s) =>
    s.start !== undefined && s.chips.some((p) => p.state !== "bonded"));
  if (arriving && breaking) return "Handoff";
  if (arriving) return "Assembling";
  if (breaking) return "Shattering";
  if (outgoing.length) return "Cooling";
  if (!world.current) return "Empty";
  return world.idle ? "Ready" : "Assembling";
}
