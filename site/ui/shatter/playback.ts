import { assemble, scramble, shatter, stage, waitForEffects, type Layer, type Operation, type Stage } from "./sequence";
import type { Surface } from "./art";
import { holds, step } from "./matter";

export type Example = "shatter" | "assemble" | "chain";
export interface Demo {
  example: Example;
  source: Surface;
  next: Surface;
  seed: number;
  gravity: number;
  wait: boolean;
  reading: number;
}

type Command =
  | { kind: "gravity"; value: number }
  | { kind: "depart"; reading: number }
  | { kind: "introduce" };

// [LAW:effects-at-boundaries] Scrubbing is a capability of the player.
// Keep dated user inputs, never sampled positions or an extra render loop.
export function playback(demo: Demo, lettering: boolean) {
  const { example, next, source } = demo;
  const effect = scramble();
  const ink = { get seconds() { return lettering ? effect.seconds : 0; } };
  const incoming = assemble(next, { ink });
  const retired = new WeakMap<Layer<Surface>, number>();
  const history: { at: number; command: Command }[] = [];
  const ops: Operation<Surface>[] = [];
  if (example !== "assemble") ops.push(shatter());
  if (example === "chain" && demo.wait) ops.push(waitForEffects());
  if (example !== "shatter") ops.push(incoming);
  let cursor = 0;
  function begin() {
    cursor = 0;
    const world = stage(example === "assemble" ? null : source, demo.seed);
    world.gravity = demo.gravity;
    if (world.current) retired.set(world.current, demo.reading);
    world.play(...ops);
    return world;
  }
  let world = begin();
  function apply(command: Command) {
    switch (command.kind) {
      case "gravity": world.gravity = command.value; break;
      case "depart":
        retired.set(world.current!, command.reading);
        world.play(shatter());
        break;
      case "introduce": world.play(incoming); break;
    }
  }
  function seek(at: number) {
    // Commands are issued at the same 120 Hz boundary as the world.
    // A sub-tick slider change must not undo a command on that frame.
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
    get idle() { return cursor === history.length && world.idle; },
    tokensAt(layer: Layer<Surface>, live: number) { return retired.get(layer) ?? live; },
    showLetters(enabled: boolean) { lettering = enabled; },
    issue(command: Command) {
      history.splice(cursor, history.length - cursor, { at: world.time, command });
      cursor++;
      apply(command);
    },
    code() {
      const enter = lettering ? "assemble(next, { ink: scramble() })" : "assemble(next)";
      const actions = ops.map((op) => {
        switch (op.kind) {
          case "enter": return enter;
          case "exit": return "shatter()";
          case "settle": return "waitForEffects()";
        }
      });
      const lines = ["stage.play(" + actions.join(", ") + ")"];
      for (const { command } of history.slice(0, cursor)) {
        if (command.kind === "depart") lines.push("stage.play(shatter())");
        if (command.kind === "introduce") lines.push("stage.play(" + enter + ")");
      }
      return lines.join("\n");
    },
  };
}

export function status(world: Stage<Surface>) {
  const outgoing = world.layers.filter((l) => l.retired !== undefined);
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
