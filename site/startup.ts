import { panelRows } from "../src/bar-window/panel-rows";
import type { EntranceName } from "../src/config/animation-settings";
import { MOVING_FPS } from "../src/config/lanes";
import { entrances } from "../src/render/animation-examples";
import { encodeAnsi, type Frame } from "../src/render/frame";
import { fitEntrance } from "../src/render/glyph-frame";
import type { Entrance } from "./guide-api";

// Keep the signed frame and its placement symbols on the renderer side.
// The interactive bar keeps its links. An asciicast travels independently.
export function fitStartup(frame: Frame<string>, name: EntranceName, seed: number, width: number): Entrance {
  const { plan, at } = fitEntrance(frame, entrances[name].motion, seed);
  return {
    plan,
    rows: (ms) => panelRows(at(ms).frame),
    recording(rate) {
      const lines = [
        JSON.stringify({ version: 2, width, height: frame.rows.length, duration: plan.duration / rate / 1000 }),
      ];
      function add(ms: number) {
        const rows = at(ms).frame.rows.map((row) => row.runs.map(({ link, region, ...paint }) => paint));
        const ink = encodeAnsi(rows, frame.depth).replaceAll("\n", "\r\n");
        lines.push(JSON.stringify([ms / rate / 1000, "o", "\x1b[H\x1b[J" + ink + "\x1b[0m"]));
      }
      for (let n = 0; (n * 1000) / MOVING_FPS < plan.duration; n++) add((n * 1000) / MOVING_FPS);
      add(plan.duration);
      return {
        filename: "juiced-" + name + "-" + seed + ".cast",
        bytes: new TextEncoder().encode(lines.join("\n") + "\n").buffer,
        type: "application/x-asciicast",
      };
    },
  };
}
