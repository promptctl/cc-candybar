import { Timeline } from "@promptctl/rich-js";
import type { SwitchAnimation } from "../../src/config/animation-settings";
import { switchMotion } from "../../src/render/animation-examples";
import type { Choreography } from "../../src/render/choreography";
import type { Impulse, Particle } from "../../src/render/metal";
import { mountImpact } from "../../src/window-app/impact";
import { terminalProjection } from "../../src/window-app/terminal";
import type { Entrance } from "../guide-api";
import type { Fit } from "./motion-fit";

export const EVENTS = {
  startup: "Juiced startup",
  juiced: "WebKit → Juiced",
  web: "Juiced → WebKit",
};
export type EventName = keyof typeof EVENTS;
export interface Sequence {
  readonly plan: Choreography;
  readonly duration: number;
  draw(ms: number): readonly Particle[];
  remove(): void;
}

export function mount(
  stage: HTMLElement,
  fit: Fit,
  event: EventName,
  entrance: Entrance | undefined,
  choice: SwitchAnimation,
  seed: number,
  impulseAt?: number,
): Sequence {
  function direct() {
    const picture = event === "web" ? fit.web : fit.juiced;
    stage.replaceChildren(picture.element);
    return {
      plan: { duration: 0, held: [], cues: [] },
      duration: 0,
      draw: () => [],
      remove: () => stage.replaceChildren(),
    };
  }
  if (event === "startup") {
    if (!entrance) return direct();
    return {
      plan: entrance.plan,
      duration: entrance.plan.duration,
      draw(ms) {
        stage.replaceChildren(terminalProjection(stage, entrance.rows(ms), fit.cell).element);
        return [];
      },
      remove: () => stage.replaceChildren(),
    };
  }

  const intoTerminal = event === "juiced";
  const motion = switchMotion(choice, intoTerminal);
  if (!motion) return direct();
  const [before, after] = intoTerminal ? [fit.web, fit.juiced] : [fit.juiced, fit.web];
  const view = { x: 0, y: -100, w: fit.size.w, h: fit.size.h + 100 };
  const attach = (impulses?: Impulse[]) => mountImpact(stage, before, after, view, { motion, seed, impulses });
  let change = attach();
  if (impulseAt !== undefined) {
    // [LAW:no-ambient-temporal-coupling] Choose the same airborne swarm
    // at the same instant even when replay starts past the impulse.
    const target = airborne(change.at(impulseAt).particles);
    change.remove();
    if (!target) throw Error("There is no airborne swarm here. Clear the impulse or choose an earlier frame.");
    change = attach([{ swarm: target.launch.swarm, at: impulseAt, vx: 420, vy: -180 }]);
  }
  return {
    plan: change.plan,
    duration: change.duration,
    draw(ms) {
      const frame = change.at(ms);
      change.draw(frame);
      return frame.particles;
    },
    remove: change.remove,
  };
}

export const airborne = (particles: readonly Particle[]) => particles.find((p) => !p.contact?.sliding);

// [LAW:single-enforcer] The same elapsed time drives the drawing,
// inspection, loop boundary and exported moment. A seek pauses playback.
export function playhead(
  sequence: Sequence,
  at: number,
  rate: number,
  update: (ms: number, particles: readonly Particle[], playing: boolean) => void,
) {
  const end = sequence.duration;
  let clock: Timeline = { playing: false, time: Math.min(at, end), rate };
  let loop = false;
  let next = 0;
  function show(now: number) {
    cancelAnimationFrame(next);
    let ms = Timeline.at(clock, now);
    if (clock.playing && ms >= end) {
      ms = loop ? ms % end : end;
      clock = Timeline.seek(clock, now, ms);
      if (!loop) clock = Timeline.pause(clock, now);
    }
    update(ms, sequence.draw(ms), clock.playing);
    if (clock.playing) next = requestAnimationFrame(show);
  }
  show(performance.now());
  return {
    toggle() {
      if (!end) return;
      const now = performance.now();
      if (clock.playing) clock = Timeline.pause(clock, now);
      else {
        if (clock.time >= end) clock = Timeline.seek(clock, now, 0);
        clock = Timeline.resume(clock, now);
      }
      show(now);
    },
    seek(time: number) {
      const now = performance.now();
      clock = Timeline.seek(Timeline.pause(clock, now), now, Math.max(0, Math.min(time, end)));
      show(now);
    },
    speed(speed: number) {
      clock = Timeline.withRate(clock, performance.now(), speed);
    },
    repeat(value: boolean) {
      loop = value;
    },
    dispose() {
      cancelAnimationFrame(next);
      sequence.remove();
    },
  };
}
