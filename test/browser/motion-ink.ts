import type {
  Device,
  Ink,
  RichCommit,
  Setup,
} from "../../packages/motion/src/index";
import { frame } from "./motion-layout";
import { click, handClock, mouse, send } from "./runner";

declare const caller: Pick<
  typeof import("@promptctl/rich-js"),
  "FlexStrip" | "RichText" | "ColorDepth" | "SEPARATOR_STYLES"
> & {
  api: typeof import("../../packages/motion/src/index");
};

const { api, FlexStrip, RichText, ColorDepth, SEPARATOR_STYLES } = caller;
const {
  scramble,
  scrambleOut,
  material,
  free,
  follow,
  thermal,
  solid,
  point,
  impulse,
} = api;

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}

function stage() {
  const root = document.body.appendChild(document.createElement("div"));
  root.style.cssText =
    "position:fixed;top:0;left:0;width:320px;height:160px;z-index:5";
  return root;
}

function pixels(root: HTMLElement, x = 0, y = 0, w = 320, h = 160) {
  const canvas = root.querySelector("canvas")!;
  const d = devicePixelRatio;
  check(canvas.width === root.clientWidth * d, "Wrong ink density");
  return canvas.getContext("2d")!.getImageData(x * d, y * d, w * d, h * d).data;
}

function same(a: Uint8ClampedArray, b: Uint8ClampedArray) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function surface(device: Device, setup: (w: Setup<string>) => void = () => {}) {
  const root = stage();
  const clock = handClock(0);
  const commits = api.signal<RichCommit<string>>({ state: "pending" });
  const world = api.motion(api.rich(root, commits, clock.clock), device, setup);
  const actions: string[] = [];
  let revision = 0;
  function show(
    items: [string, string][],
    ink?: ReadonlyMap<string, Ink>,
    columns = 18,
    joined = false,
  ) {
    const fit = FlexStrip.fit(
      items.map(([key, label]) => ({
        key,
        content: new RichText(label, {
          style:
            key === "job"
              ? "bold italic #ffff88 on #724477"
              : "reverse #137358 on #ffffff",
          end: "",
        }),
      })),
      {
        maxWidth: columns,
        colorSystem: ColorDepth.TRUECOLOR,
        separator: joined ? SEPARATOR_STYLES.powerline : undefined,
      },
    );
    commits.set({
      state: "ready",
      selection: "jobs",
      revision: ++revision,
      fit,
      ink,
      geometry: { cellPx: [16, 32], originPx: [16, 16] },
      action: (key) => ({
        generation: revision,
        activate: () => actions.push(key),
      }),
    });
    clock.turn(0);
    return frame(world);
  }
  return {
    root,
    clock,
    world,
    actions,
    show,
    dispose() {
      world.dispose();
      root.remove();
    },
  };
}

// Hold a press through a replacement and all the way to the new resolved
// reading. The same pixel has become eligible again, with another meaning.
async function bar(device: Device) {
  const host = surface(device);
  const { root, clock, world, show, actions } = host;
  const jobs = (value: string): [string, string][] => [
    ["job", value],
    ["next", "ship"],
    ["last", "READY!"],
  ];
  const ink = new Map([
    ["job", scramble({ seconds: 0.4, speed: 2, seed: 23 })],
  ]);
  const at = { x: 40, y: 32 };
  try {
    const first = show(jobs("田éx"), undefined, 11, true);
    check(
      first.pieces.length === 3 &&
        first.pieces[2]!.centre[1] > first.pieces[1]!.centre[1],
      "Expected two rows",
    );
    const initial = pixels(root);
    const join = pixels(root, 96, 16, 16, 32);
    show(jobs("田éx"), ink, 11, true);
    check(
      !same(initial, pixels(root)) && same(join, pixels(root, 96, 16, 16, 32)),
      "Scramble missing or repainted Powerline",
    );
    clock.turn(70);
    const checkpoint = world.checkpoint();
    const partial = pixels(root);
    const resume = world.suspend();
    clock.elapse(400);
    resume();
    clock.turn(0);
    check(same(partial, pixels(root)), "Suspension advanced ink");
    clock.turn(60);
    world.restore(checkpoint);
    checkpoint.dispose();
    clock.turn(0);
    check(same(partial, pixels(root)), "Restore lost the active impression");
    const wide = show(jobs("本éz"), ink, 18, true);
    check(
      wide.pieces[2]!.centre[1] === wide.pieces[1]!.centre[1],
      "The second row did not reflow",
    );
    show(jobs("本éz"), ink, 12, true);
    clock.turn(100);
    check(
      clock.pending() === 1 && frame(world).simulatedSeconds === 0,
      "Ink woke physics or finished early",
    );
    clock.turn(30);
    const resolved = pixels(root);
    check(
      clock.pending() === 0,
      "A live reading restarted the run or the ink kept drawing",
    );
    show(jobs("本éz"), undefined, 12, true);
    check(
      same(resolved, pixels(root)) && !same(initial, resolved),
      "Latest fitted text did not resolve",
    );
    await mouse({ type: "mousePressed", ...at, button: "left", buttons: 1 });
    show(
      jobs("田éx"),
      new Map([["job", scramble({ seconds: 0.08 })]]),
      12,
      true,
    );
    clock.turn(80);
    await mouse({ type: "mouseReleased", ...at, button: "left", buttons: 0 });
    check(!actions.length, "A held press reached the replacement");
    await click(at);
    check(actions.join() === "job", "Resolved ink was not actionable");
    show(
      jobs("本éz"),
      new Map([["job", scrambleOut({ seconds: 0.1 })]]),
      12,
      true,
    );
    await click(at);
    clock.turn(100);
    await click(at);
    const cleared = pixels(root, 32, 16, 64, 32);
    check(
      !clock.pending() &&
        actions.length === 1 &&
        cleared.every((v, i) => v === cleared[i % 4]),
      "Erased ink still legible, eligible or awake",
    );
    show(jobs("本éz"), ink, 12, true);
    await click(at);
    check(actions.length === 1, "Unresolved ink was actionable");
    await click({ x: 124, y: 32 });
    check(actions.join() === "job,next", "Unrelated action blocked");
  } finally {
    host.dispose();
  }
  check(!clock.pending(), "Disposed scramble leaked a frame");
}

function restoreFreshInk(device: Device) {
  const host = surface(device);
  const { root, clock, world, show } = host;
  try {
    show([["job", "SHIP"]]);
    const settled = pixels(root);
    clock.elapse(90);
    const checkpoint = world.checkpoint();
    show([["job", "SHIP"]], new Map([["job", scramble({ seconds: 0.08 })]]));
    const initial = pixels(root);
    world.restore(checkpoint);
    checkpoint.dispose();
    clock.turn(0);
    check(
      same(initial, pixels(root)) && !same(initial, settled),
      "A fresh run inherited time from before the checkpoint",
    );
    clock.turn(80);
    check(
      !clock.pending() && same(settled, pixels(root)),
      "Fresh ink did not finish on the restored clock",
    );
  } finally {
    host.dispose();
  }
}

function split(device: Device) {
  const host = surface(device, (w) =>
    w.use(follow("job"), material("job", { density: 1, cuts: [0.5] })),
  );
  const { root, clock, world, show } = host;
  const gl = device.canvas.getContext("webgl2")!;
  const upload = gl.texSubImage2D;
  let uploads = 0;
  gl.texSubImage2D = (...args: unknown[]) => {
    // Ink uses byte channels. The light grid uploads floats separately.
    if (args.at(-2) === gl.UNSIGNED_BYTE) uploads++;
    Reflect.apply(upload, gl, args);
  };
  try {
    const ink = new Map([["job", scramble({ seconds: 0.3 })]]);
    show([["job", " 田 "]], ink);
    world.impulse("job", point(0.75, 0.5), impulse(0.0015, 0));
    const start = uploads;
    clock.turn(10);
    check(
      start === 1 && uploads === start,
      "Uploaded per fragment or unchanged frame: " + uploads,
    );
    clock.turn(40);
    const before = frame(world);
    show([["job", " 本 "]], ink);
    const after = frame(world);
    check(
      uploads === start + 1 &&
        after.revision === 2 &&
        JSON.stringify(before.pieces) === JSON.stringify(after.pieces),
      "Changed glyph refit the pieces or failed to share ink",
    );
    const right = Math.round(after.pieces[1]!.centre[0] * 1000 - 16);
    check(
      right > 66 && !pixels(root, 52, 16, 10, 32).some((v) => v),
      "Paint crossed an open seam",
    );
    for (const x of [32, right])
      check(
        pixels(root, x, 16, 16, 32).some((v, i) => i % 4 === 0 && v > 190),
        "Missing scrambled half",
      );
    clock.turn(25);
    check(
      uploads === start + 2 && frame(world).revision === 2,
      "Flicker caused layout or redundant uploads",
    );
  } finally {
    gl.texSubImage2D = upload;
    host.dispose();
  }
}

// At the boundary just before completion, release one control. Two ms
// later the other reading resolves while gravity still owes its first tick.
function release(device: Device) {
  const host = surface(device, (w) => w.use(follow("old")));
  const { root, clock, world, show } = host;
  const run = scramble({ seconds: 0.08 });
  const ink = new Map([
    ["old", run],
    ["live", run],
  ]);
  try {
    show(
      [
        ["live", "田田"],
        ["old", "田田"],
      ],
      ink,
    );
    clock.turn(79);
    const impression = pixels(root, 80, 16, 64, 32);
    check(
      same(impression, pixels(root, 16, 16, 64, 32)),
      "Inconsistent partial impressions",
    );
    show([["live", "本本"]], ink);
    clock.turn(2);
    check(
      frame(world).pieces.some((p) => p.status === "retiring"),
      "Old reading did not coast",
    );
    check(
      same(impression, pixels(root, 80, 16, 64, 32)) &&
        !same(impression, pixels(root, 16, 16, 64, 32)),
      "Retirement failed to freeze the partial reading",
    );
    const live = pixels(root, 16, 16, 64, 32);
    show([["live", "本本"]]);
    check(
      same(live, pixels(root, 16, 16, 64, 32)),
      "Current reading did not resolve",
    );
    clock.turn(100);
    clock.turn(80);
    check(
      !clock.pending() && frame(world).pieces.length === 1,
      "Coasting ink did not expire",
    );
  } finally {
    host.dispose();
  }
}

function buttonInk(device: Device) {
  const root = stage(),
    clock = handClock(0);
  const button = root.appendChild(document.createElement("button"));
  button.style.cssText =
    "appearance:none;border:0;border-radius:0;box-shadow:none;outline:none;background:#116244;color:white;font: bold 16px/1 monospace;white-space:pre;width:160px;height:48px";
  button.textContent = "Ready";
  const layout = api.elements<"job">(root, clock.clock);
  const world = api.motion(layout, device, () => {
    layout.bind("job", button);
  });
  try {
    layout.commit("panel");
    clock.turn(0);
    const stable = pixels(root);
    const ink = new Map([["job" as const, scramble({ seconds: 0.15 })]]);
    layout.commit("panel", ink);
    clock.turn(70);
    check(!same(stable, pixels(root)), "Button did not scramble");
    button.textContent = "Build 42";
    layout.commit("panel", ink);
    clock.turn(80);
    const resolved = pixels(root);
    check(
      !clock.pending() && !same(stable, resolved),
      "DOM label update reset ink or kept stale text",
    );
    layout.commit("panel");
    clock.turn(0);
    check(
      same(resolved, pixels(root)),
      "Final button differed from the fitted glyphs",
    );
    button.style.font = "italic 48px/1 Georgia, serif";
    button.style.height = "80px";
    button.textContent = "f";
    layout.commit("panel");
    clock.turn(0);
    const italic = pixels(root);
    layout.commit("panel", new Map([["job", scrambleOut({ seconds: 0.08 })]]));
    clock.turn(0);
    check(
      same(italic, pixels(root)),
      "Scramble out clipped the original italic glyph",
    );
    clock.turn(80);
    const blank = pixels(root, 1, 1, 158, 78);
    check(
      blank.every((v, i) => v === blank[i % 4]),
      "Erasing an italic button left overhanging strokes in its padding",
    );
  } finally {
    world.dispose();
    root.remove();
  }
}

function reclaim(device: Device) {
  const root = stage(),
    clock = handClock(0);
  const button = root.appendChild(document.createElement("button"));
  button.style.cssText =
    "position:absolute;left:0;top:0;appearance:none;border:0;border-radius:0;box-shadow:none;outline:none;background:#116244;color:white;font:16px/1 monospace;white-space:pre;width:160px;height:48px";
  button.textContent = "Build";
  const layout = api.elements<"job">(root, clock.clock);
  const world = api.motion(layout, device, (w) => w.use(api.hold("job")));
  const ink = new Map([["job" as const, scramble()]]);
  const commit = () => {
    layout.commit("panel", ink);
    clock.turn(0);
    return frame(world).pieces[0]!;
  };
  try {
    const unbind = layout.bind("job", button);
    commit();
    button.style.left = "20px";
    commit();
    unbind();
    check(commit().status === "retiring", "Moved button did not retire");
    layout.bind("job", button);
    const reclaimed = commit();
    check(
      reclaimed.status === "fitted" && reclaimed.velocity[0] === 0,
      "Reclaiming a cached impression replayed an earlier layout move",
    );
  } finally {
    world.dispose();
    root.remove();
  }
}

function collision(device: Device) {
  const configure = (w: Setup<string>) => {
    const contact = { friction: 0.3, restitution: 0.2 };
    w.use(
      free("job"),
      solid("job", contact),
      solid("floor", contact),
      thermal("job", { specificHeat: 100, kelvin: 520, convection: 40 }),
      thermal("floor", { specificHeat: 200, kelvin: 300 }),
    );
  };
  const still = surface(device, configure),
    moving = surface(device, configure);
  let collided = false;
  try {
    for (const host of [still, moving]) {
      host.show(
        [
          ["job", "GO"],
          ["floor", "FLOOR"],
        ],
        host === moving ? new Map([["job", scramble()]]) : undefined,
        5,
      );
    }
    for (const ms of [28, 40, 30, 23]) {
      const samples = [still, moving].map(({ clock, world }) => {
        clock.turn(ms);
        const { pieces, contacts, thermal, simulatedSeconds } = frame(world);
        collided ||= contacts.length > 0;
        return JSON.stringify({ pieces, contacts, thermal, simulatedSeconds });
      });
      check(
        samples[0] === samples[1],
        "Ink changed motion, heat or contact timing",
      );
    }
    check(collided, "No contact in comparison");
  } finally {
    still.dispose();
    moving.dispose();
  }
}

export async function animatedInk(device: Device) {
  for (const deviceScaleFactor of [1, 2]) {
    await send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 700,
      deviceScaleFactor,
      mobile: false,
    });
    try {
      await bar(device);
      split(device);
    } finally {
      await send("Emulation.clearDeviceMetricsOverride", {});
    }
  }
  release(device);
  restoreFreshInk(device);
  buttonInk(device);
  reclaim(device);
  collision(device);
}
