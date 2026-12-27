import { choreograph } from "../../../src/render/choreography";
import type { artwork } from "./fit";
import { assemble, scramble, shatter, stage, tickAt, waitForEffects, waitForLastBreak, type Item, type Operation, type Scramble, type Stage } from "./sequence";
import { holds, step } from "./matter";

export type Handoff = "first" | "last" | "cold";
type Bar = Pick<ReturnType<typeof artwork>, "picture" | "sections" | "sites">;

interface Demo<T extends Bar> {
  source: T;
  next: T;
  seed: number;
  gravity: number;
  handoff: Handoff;
  shatterSpeed?: number;
  shatterStagger?: number;
  energy?: number;
  assembleSpeed?: number;
  assembleStagger?: number;
  ink?: Scramble;
}

// [LAW:one-source-of-truth] Use Candybar's actual strike and stagger. A
// section key identifies a beat within one fit. The other fit may split
// that space across several sections, so clearance still uses the cuts.
function timing({ source, next, seed, handoff, shatterStagger = 1, assembleStagger = 1 }: Demo<Bar>) {
  const { cues } = choreograph(source.picture, next.picture, seed);
  const exits = new Map<string | null, number>(), entrances = new Map<string | null, number>();
  for (const { kind, section, start } of cues)
    (kind === "exit" ? exits : entrances).set(section.key, start / 1000);
  const first = Math.min(...entrances.values());
  // Scale the gaps from each wave's first start. A zero stagger still
  // respects the handoff and the actual clearance of each incoming site.
  const opening = handoff === "first" ? first : 0;
  return {
    exit: (i: number) => exits.get(source.sections[i]!.key)! * shatterStagger,
    enter: (i: number) => opening + (entrances.get(next.sections[i]!.key)! - first) * assembleStagger,
  };
}

function call(demo: Demo<Bar>, gravity: number, ink: Scramble) {
  function options(...entries: string[]) {
    const values = entries.filter(Boolean);
    return values.length ? "{ " + values.join(", ") + " }" : "";
  }
  const defaults = scramble();
  const tuning = options(
    ink.rate === defaults.rate ? "" : "rate: " + ink.rate,
    ink.speedEase === defaults.speedEase ? "" : "speedEase: " + ink.speedEase,
    ink.letterEase === defaults.letterEase ? "" : "letterEase: " + ink.letterEase);
  const args = tuning ? ink.seconds + ", " + tuning : ink.seconds === defaults.seconds ? "" : ink.seconds;
  return "playback(" + options(
    "source", "next", "seed: " + demo.seed, "gravity: " + gravity, 'handoff: "' + demo.handoff + '"',
    ...(["shatterSpeed", "shatterStagger", "energy", "assembleSpeed", "assembleStagger"] as const)
      .map((key) => (demo[key] ?? 1) === 1 ? "" : key + ": " + demo[key]),
    ink.seconds ? "ink: scramble(" + args + ")" : "") + ")";
}

// [LAW:one-source-of-truth] Every pass and every seek use the current
// settings. Only the simulation clock rewinds.
export function playback<T extends Bar>(demo: Demo<T>) {
  const delay = timing(demo);
  const ink = { ...(demo.ink ?? scramble(0)) };
  const ops: Operation<T>[] = [shatter({ speed: demo.shatterSpeed, energy: demo.energy, delay: delay.exit })];
  if (demo.handoff === "last") ops.push(waitForLastBreak());
  if (demo.handoff === "cold") ops.push(waitForEffects());
  ops.push(assemble(demo.next, { speed: demo.assembleSpeed, ink, delay: delay.enter }));

  function begin() {
    const world = stage(demo.source, demo.seed);
    world.gravity = demo.gravity;
    world.play(...ops);
    return world;
  }
  let world = begin();
  return {
    seek(at: number) {
      if (tickAt(at) * step < world.time) world = begin();
      world.advanceTo(at);
      return world;
    },
    tuneInk(settings?: Scramble) { Object.assign(ink, settings ?? scramble(0)); },
    get world() { return world; },
    get idle() { return world.idle; },
    code() { return call(demo, world.gravity, ink); },
  };
}

export function status(world: Pick<Stage<Item>, "current" | "layers" | "idle">) {
  const outgoing = world.layers.filter((l) => l.retired);
  const breaking = outgoing.some((l) => l.supports.some(holds));
  const arriving = world.current?.supports.some((s) => s.arrival && s.arrival.seatedAt === undefined);
  if (arriving && breaking) return "Handoff";
  if (arriving) return "Assembling";
  if (breaking) return "Shattering";
  if (outgoing.length) return "Cooling";
  if (!world.current) return "Empty";
  return world.idle ? "Ready" : "Settling";
}
