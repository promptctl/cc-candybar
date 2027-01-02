import type { XY } from "./geometry.js";
import type { Finish } from "./finish.js";
import {
  arrowPosition,
  camera,
  onWorld,
  paint,
  pick,
  type Ink,
  type Scene,
} from "./paint.js";
import {
  duration,
  grainAngle,
  mountedSample,
  samples,
  strike,
  type Sample,
  type Preparation,
} from "./sheet.js";

type Tile = {
  sample: Sample;
  canvas: HTMLCanvasElement;
  hit?: Ink["hit"];
  frames: Scene[];
};
export function comparison(
  grid: HTMLElement,
  fork: Parameters<typeof mountedSample>[0],
  mesh: Parameters<typeof strike>[0],
  finish: (sample: Sample) => Finish,
  aim: (at: XY) => void,
  open: (sample: Sample) => void,
) {
  const tiles: Tile[] = [];
  const pending: Tile[] = [];
  let seconds = 0;
  let cursor: XY | undefined;
  let shot: { at: XY; energy: number; preparation: Preparation } | undefined;
  for (const sample of Object.keys(samples) as Sample[]) {
    const tile = document.createElement("div");
    const label = document.createElement("button");
    const canvas = document.createElement("canvas");
    const title = samples[sample].label;
    label.textContent = title + " ↗";
    label.setAttribute("aria-label", "Open " + title);
    label.onclick = () => open(sample);
    canvas.tabIndex = 0;
    canvas.setAttribute(
      "aria-label",
      title + ". Aim with arrows and strike every sheet with Space or Enter.",
    );
    const record: Tile = { sample, canvas, frames: [] };
    canvas.onclick = (e) => {
      if (!record.frames[0]) return;
      const point = pick(
        record.frames[0],
        camera(canvas, false, true).client(e),
      );
      if (point) aim(point.at);
    };
    canvas.onkeydown = (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const scene = record.frames[0]!;
      const at =
        cursor ?? (shot ? onWorld(scene.bodies[0]!, shot.at) : { x: 0, y: 0 });
      const move = arrowPosition(e, at, { x: 2, y: 1 });
      if (move) {
        cursor = move;
        draw();
      } else if (e.key === " " || e.key === "Enter") {
        const point = pick(scene, at);
        if (!e.repeat && point) aim(point.at);
      } else if (e.key === "Escape") {
        cursor = undefined;
        draw();
      } else return;
      e.preventDefault();
    };
    canvas.onblur = () => {
      if (!cursor) return;
      cursor = undefined;
      if (!grid.hidden) draw();
    };
    tile.append(label, canvas);
    grid.append(tile);
    tiles.push(record);
  }
  function start(at: XY | undefined, energy: number, preparation: Preparation) {
    cursor = undefined;
    const prior = shot;
    shot = at ? { at, energy, preparation } : undefined;
    seconds = 0;
    pending.length = 0;
    for (const tile of tiles) {
      const pattern = preparation.pattern ?? samples[tile.sample].pattern;
      // Replay the retained trajectory only when its actual input is
      // unchanged. Rotating plies leaves all isotropic sheets alone.
      if (
        tile.hit &&
        prior &&
        prior.at === at &&
        prior.energy === energy &&
        prior.preparation.pattern === preparation.pattern &&
        prior.preparation.scale === preparation.scale &&
        grainAngle(pattern, prior.preparation.grain) ===
          grainAngle(pattern, preparation.grain)
      )
        continue;
      tile.hit = undefined;
      if (at) pending.push(tile);
      if (tile.frames.length) {
        tile.frames.length = 1;
        continue;
      }
      const lab = mountedSample(fork, mesh, tile.sample);
      try {
        tile.frames = [lab.snapshot()];
      } finally {
        lab.dispose();
      }
    }
    draw();
  }
  // Prepare one sample per frame so a new strike can interrupt a comparison.
  // Retain just the first moments of separation for side-by-side inspection.
  function prepare(tile: Tile, hit: NonNullable<typeof shot>) {
    const { sample, frames } = tile;
    const { at, preparation, energy } = hit;
    const cut = strike(mesh, at, energy, sample, preparation);
    tile.hit = {
      at: onWorld(frames[0]!.bodies[0]!, at),
      mark: at,
      seconds: 0,
      cut,
    };
    if (!cut.separation) return;
    const lab = mountedSample(fork, mesh, sample);
    try {
      lab.detach(cut.separation);
      for (let i = 0; i < 4; i++) {
        const result = lab.advance(2);
        if (!result.accepted) throw result;
        frames.push({ ...lab.snapshot(), grains: [] });
      }
    } finally {
      lab.dispose();
    }
  }
  function draw() {
    const frame = Math.max(0, Math.floor((seconds / duration - 1) / 0.11));
    for (const { sample, canvas, frames, hit } of tiles) {
      const scene = frames[Math.min(frames.length - 1, frame)]!;
      paint(canvas, camera(canvas, false, true), finish(sample), scene, {
        hit: hit && { ...hit, seconds },
        held: [],
        reticle:
          cursor ??
          (!hit && shot ? onWorld(frames[0]!.bodies[0]!, shot.at) : undefined),
      });
    }
  }
  function tick(dt: number, redraw: boolean) {
    if (shot && pending.length) {
      prepare(pending.shift()!, shot);
      if (!pending.length) draw();
    } else if (shot && seconds < duration * 1.5 && dt > 0) {
      seconds += dt;
      draw();
    } else if (redraw) draw();
  }
  return {
    start,
    tick,
    get mark() {
      return shot?.at;
    },
  };
}
