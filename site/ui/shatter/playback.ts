import { assemble, scramble, shatter, stage, tickAt, waitForEffects, waitForLastBreak, type Item, type Operation, type Stage } from "./sequence";
import { holds, step } from "./matter";

export type Example = "shatter" | "assemble" | "chain";
export type Handoff = "first" | "last" | "cold";
export interface Demo<T extends Item & { reading: number }> {
  example: Example;
  source: T;
  next: T;
  seed: number;
  gravity: number;
  handoff: Handoff;
  shatterSpeed?: number;
  energy?: number;
  assembleSpeed?: number;
  scrambleSeconds?: number;
}

type Command =
  | { kind: "gravity"; value: number }
  | { kind: "lettering"; value: boolean }
  | { kind: "reading"; value: number }
  | { kind: "depart" }
  | { kind: "introduce" };

function call(ops: readonly Operation<Item>[]) {
  function options(...entries: string[]) {
    const values = entries.filter(Boolean);
    return values.length ? "{ " + values.join(", ") + " }" : "";
  }
  const actions = ops.map((op) => {
    switch (op.kind) {
      case "enter": {
        const seconds = op.ink?.seconds;
        const args = options(op.speed === 1 ? "" : "speed: " + op.speed,
          seconds ? "ink: scramble(" + (seconds === scramble().seconds ? "" : seconds) + ")" : "");
        return args ? "assemble(next, " + args + ")" : "assemble(next)";
      }
      case "exit": return "shatter(" + options(op.speed === 1 ? "" : "speed: " + op.speed,
        op.energy === 1 ? "" : "energy: " + op.energy) + ")";
      case "last-break": return "waitForLastBreak()";
      case "settle": return "waitForEffects()";
    }
  });
  return "stage.play(" + actions.join(", ") + ")";
}

// [LAW:effects-at-boundaries] A play is an immutable request. Editing a
// live input can change the picture but cannot change which call ran.
export function playback<T extends Item & { reading: number }>(demo: Demo<T>, initialInk: boolean) {
  const { example, next, source } = demo;
  const history: { at: number; command: Command }[] = [];
  let cursor = 0;
  const effect = scramble(demo.scrambleSeconds);
  function valueAt<K extends "lettering" | "reading">(kind: K, end: number, fallback: boolean | number) {
    for (let i = end - 1; i >= 0; i--) {
      const entry = history[i]!.command;
      if (entry.kind === kind) return entry.value;
    }
    return fallback;
  }
  const reading = () => Number(valueAt("reading", cursor, source.reading));
  const enabled = (end: number) => !!valueAt("lettering", end, initialInk);
  // The stage samples this binding like any other host value and takes
  // its own impression on exit. The duration itself never changes.
  const binding = { get seconds() { return enabled(cursor) ? effect.seconds : 0; } };
  const outgoing = shatter({ speed: demo.shatterSpeed, energy: demo.energy });
  type Request = Example | "depart" | "introduce";
  function operations(request: Request, ink?: typeof effect): Operation<T>[] {
    const incoming = assemble(next, { speed: demo.assembleSpeed, ink });
    switch (request) {
      case "depart":
      case "shatter": return [outgoing];
      case "introduce":
      case "assemble": return [incoming];
      case "chain": {
        if (demo.handoff === "last") return [outgoing, waitForLastBreak(), incoming];
        if (demo.handoff === "cold") return [outgoing, waitForEffects(), incoming];
        return [outgoing, incoming];
      }
    }
  }

  function begin() {
    cursor = 0;
    const world = stage<T>(example === "assemble" ? null : source, demo.seed,
      (item) => ({ ...item, reading: reading() }));
    world.gravity = demo.gravity;
    world.play(...operations(example, binding));
    return world;
  }
  let world = begin();

  function apply(command: Command) {
    if (command.kind === "gravity") world.gravity = command.value;
    if (command.kind === "depart" || command.kind === "introduce")
      world.play(...operations(command.kind, binding));
  }

  function seek(at: number) {
    at = tickAt(at) * step;
    if (at < world.time) world = begin();
    while (cursor < history.length && history[cursor]!.at <= at) {
      const event = history[cursor]!;
      world.advanceTo(event.at);
      apply(event.command);
      cursor++;
    }
    world.advanceTo(at);
    return world;
  }
  return {
    seek,
    get world() { return world; },
    get reading() { return reading(); },
    get lettering() { return enabled(cursor); },
    get idle() { return cursor === history.length && world.idle; },
    issue(command: Command) {
      apply(command);
      history.splice(cursor, history.length - cursor, { at: world.time, command });
      cursor++;
    },
    code() {
      // [LAW:one-source-of-truth] Project the last request from the same
      // timeline as replay. A replacement owns the whole pending sequence.
      for (let i = cursor - 1; i >= 0; i--) {
        const { kind } = history[i]!.command;
        if (kind === "introduce" || kind === "depart")
          return call(operations(kind, enabled(i) ? effect : undefined));
      }
      return call(operations(example, initialInk ? effect : undefined));
    },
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
