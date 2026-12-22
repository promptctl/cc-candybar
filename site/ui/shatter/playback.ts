import { assemble, scramble, shatter, stage, tickAt, waitForEffects, type Item, type Operation, type Stage } from "./sequence";
import { holds, step } from "./matter";

export type Example = "shatter" | "assemble" | "chain";
export interface Demo<T extends Item & { reading: number }> {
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
export function playback<T extends Item & { reading: number }>(demo: Demo<T>, initialInk: boolean) {
  const { example, next, source } = demo;
  const history: { at: number; command: Command }[] = [];
  const lines: Operation<T>[][] = [];
  let cursor = 0, reading = demo.reading;
  let ink = initialInk ? scramble() : undefined;
  const incoming = () => assemble(next, { ink });
  function play(world: Stage<T>, ops: Operation<T>[]) {
    const replaced = world.play(...ops);
    // [LAW:nothing-unseen] The visible recipe omits an unstarted tail
    // once the viewer has replaced it with a fresh command.
    if (replaced) lines.at(-1)!.splice(-replaced);
    lines.push(ops);
  }
  function begin() {
    cursor = 0;
    lines.length = 0;
    ink = initialInk ? scramble() : undefined;
    reading = demo.reading;
    const world = stage<T>(example === "assemble" ? null : source, demo.seed,
      (item) => ({ ...item, reading }));
    world.gravity = demo.gravity;
    const recipe: Operation<T>[] = [];
    if (example !== "assemble") recipe.push(shatter());
    if (example === "chain" && demo.wait) recipe.push(waitForEffects());
    if (example !== "shatter") recipe.push(incoming());
    play(world, recipe);
    return world;
  }
  let world = begin();
  function apply(command: Command) {
    switch (command.kind) {
      case "gravity": world.gravity = command.value; break;
      case "lettering": {
        ink = command.value ? scramble() : undefined;
        world.setInk(ink);
        const ops = lines.at(-1)!;
        if (ops.at(-1)?.kind === "enter") ops[ops.length - 1] = incoming();
        break;
      }
      case "depart":
        reading = command.reading;
        play(world, [shatter()]);
        break;
      case "introduce": play(world, [incoming()]); break;
    }
  }
  function seek(at: number) {
    // The UI and replay use the same ticks. A sub-tick slider change
    // must not undo a command issued on that frame.
    at = tickAt(at) * step;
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
    get lettering() { return !!ink; },
    get idle() { return cursor === history.length && world.idle; },
    issue(command: Command) {
      apply(command);
      history.splice(cursor, history.length - cursor, { at: world.time, command });
      cursor++;
    },
    code() { return lines.map(call).join("\n"); },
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
  return world.idle ? "Ready" : "Settling";
}
