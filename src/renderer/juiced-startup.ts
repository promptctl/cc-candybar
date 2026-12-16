import { assemble, sample, type Cue } from "../render/choreography.js";
import type { Frame } from "../render/frame.js";
import { hasLabel, juicedPicture } from "../render/juiced-glyphs.js";
import type { Picture } from "../render/picture.js";
import { changingSections, type Section } from "../render/sections.js";
import type { Readings, Tick } from "../utils/instant.js";

const EMPTY: Picture<"cells"> = { units: "cells", lines: [] };

// [LAW:types-are-the-program] The host's admission creates one startup.
// Its feed holds timings while it runs, never a snapshot of the live bar.
type Startup =
  | { readonly kind: "ready" }
  | {
      readonly kind: "playing";
      readonly start: Tick;
      readonly timing: ReadonlyMap<Section["key"], Omit<Cue, "section">>;
    }
  | { readonly kind: "finished" };

export class JuicedStartup {
  private state: Startup = { kind: "ready" };

  constructor(private readonly seed: number) {}

  finish(): void {
    this.state = { kind: "finished" };
  }

  draw(frame: Frame, readings: Readings): Frame {
    if (this.state.kind === "finished") return frame;
    const scene = juicedPicture(frame);
    const { incoming } = changingSections(EMPTY, scene.picture, "all");
    if (this.state.kind === "ready") {
      this.state = {
        kind: "playing",
        start: readings.tick,
        timing: new Map(
          assemble(incoming.filter(hasLabel), this.seed).map(
            ({ section, ...timing }) => [section.key, timing],
          ),
        ),
      };
    }
    // [LAW:no-ambient-temporal-coupling] A resize or reading update changes
    // the cells, not when their original placement was due to settle.
    const { start, timing } = this.state;
    const elapsed = (readings.tick - start) * 1000;
    const held: Section[] = [];
    const cues: Cue[] = [];
    let duration = 0;
    for (const section of incoming) {
      const cue = timing.get(section.key);
      if (cue && elapsed < cue.end && hasLabel(section)) {
        cues.push({ ...cue, section });
        duration = Math.max(duration, cue.end);
      } else {
        held.push(section);
      }
    }
    if (cues.length === 0) {
      this.finish();
      return frame;
    }
    // [LAW:effects-at-boundaries] A continuous sample asks the existing feed
    // for its next allowed frame. Settling returns the live frame's deadline.
    return {
      ...scene.paint(sample({ cues, held, duration }, elapsed).solids),
      motion: "moves",
      nextChange: readings.at,
    };
  }
}
