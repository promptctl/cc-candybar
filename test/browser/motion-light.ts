import type { Device } from "../../packages/motion/src/index";
import { frame, host, pixel, settle } from "./motion-layout";
import { handClock, until } from "./runner";

declare const caller: {
  api: typeof import("../../packages/motion/src/index");
};
const {
  lamp,
  elevation,
  point,
  elements,
  motion,
  hold,
  heat,
  thermal,
  signal,
} = caller.api;

function check(condition: unknown, what: string): asserts condition {
  if (!condition) throw Error(what);
}

function stage(device: Device) {
  const root = host(320, 160);
  const clock = handClock(0);
  const layout = elements<string>(root, clock.clock);
  const world = motion(layout, device, () => {});
  function button(
    key: string,
    x: number,
    y: number,
    width: number,
    height: number,
    background = "#505050",
  ) {
    const node = root.appendChild(document.createElement("button"));
    node.textContent = " ";
    node.style.cssText = `appearance:none;position:absolute;left:${x - width / 2}px;top:${y - height / 2}px;
      width:${width}px;height:${height}px;border:0;border-radius:0;padding:0;
      white-space:pre;font:10px monospace;background:${background}`;
    const unbind = layout.bind(key, node);
    return { node, unbind };
  }
  function draw(ms = 0) {
    layout.commit("light");
    clock.turn(ms);
    return frame(world);
  }
  function dispose() {
    world.dispose();
    root.remove();
  }
  return { root, clock, world, layout, button, draw, dispose };
}

// At half height, the shadow falls at twice the vane position minus
// the lamp position. The receivers and the lamp remain fixed.
function shadows(device: Device) {
  const { root, clock, world, layout, button, draw, dispose } = stage(device);
  const mount = button("mount", 160, 20, 18, 12);
  mount.node.textContent = "A";
  const vane = button("vane", 130, 70, 18, 16);
  button("side", 50, 90, 12, 12);
  button("left", 100, 120, 100, 24);
  button("right", 220, 120, 100, 24);
  button("black", 160, 120, 12, 24, "#000");
  const candela = signal(0),
    side = signal(0),
    height = signal(0.06);
  const at = point(0.5, 0.5);
  world.use(
    hold("vane"),
    hold("mount"),
    elevation("vane", height),
    lamp({ key: "mount", at }, { height: 0.12, candela }),
    // This point lies exactly on the upper edge. Testing containment with
    // interpolated weights would reject it after the cut at 0.3.
    caller.api.material("side", { density: 2, cuts: [0.3] }),
    lamp({ key: "side", at: point(0.01, 0) }, { height: 0.12, candela: side }),
  );
  const red = (x: number) => pixel(root, x, 120)[0]!;
  const initial = draw();
  const dark = red(100);
  world.beforeFrame(() => candela.set(0.32));
  check(clock.pending() === 1, "Lamp did not schedule a redraw");
  const lit = draw();
  check(
    !clock.pending() &&
      lit.sample === initial.sample + 1 &&
      JSON.stringify(lit.pieces) === JSON.stringify(initial.pieces),
    "A lamp disturbed resting material",
  );
  // A pointer cannot activate unresolved ink, but its fitted support still
  // carries the same lamp.
  const brightness = red(220);
  layout.commit("light", new Map([["mount", caller.api.scramble()]]));
  clock.turn(0);
  check(
    clock.pending() && red(220) === brightness && brightness > dark,
    "Scrambling the support switched off its lamp",
  );
  draw();
  const gl = device.canvas.getContext("webgl2")!;
  const original = gl.bufferSubData;
  let uploads = 0;
  gl.bufferSubData = new Proxy(original, {
    apply(target, receiver, args) {
      uploads++;
      return Reflect.apply(target, receiver, args);
    },
  });
  try {
    candela.set(0.16);
    draw();
    check(
      !uploads && !clock.pending() && red(220) > dark,
      "Dimming a lamp reuploaded material or kept drawing",
    );
  } finally {
    gl.bufferSubData = original;
  }
  candela.set(0.32);
  draw();
  const first = [red(100), red(220)] as const;
  vane.node.style.left = "181px";
  draw(80);
  const next = [red(100), red(220)] as const;
  height.set(0);
  draw();
  const clear = [red(100), red(220)] as const;
  check(
    Math.abs(first[0] - dark) < 3 &&
      Math.abs(next[1] - dark) < 3 &&
      clear[0] - dark > 25 &&
      clear[1] - dark > 25 &&
      Math.abs(first[1] - clear[1]) < 3 &&
      Math.abs(next[0] - clear[0]) < 3,
    "Shadow did not follow its vane " +
      JSON.stringify({ dark, first, next, clear }),
  );
  check(
    red(160) === 0 && red(140) > red(60),
    "Missing absorption or distance falloff",
  );
  side.set(0.16);
  draw();
  const both = red(100);
  height.set(0.06);
  draw();
  check(
    red(220) > dark && Math.abs(red(100) - both) < 3,
    "A shadow suppressed the independent lamp",
  );
  candela.set(0);
  draw();
  const onlySide = red(100);
  const linear = (byte: number) => ((byte / 255 + 0.055) / 1.055) ** 2.4;
  check(
    onlySide > dark &&
      Math.abs(
        linear(both) - linear(onlySide) - linear(clear[0]) + linear(dark),
      ) < 0.01,
    "The lamps did not add in linear light",
  );
  side.set(0);
  candela.set(0.32);
  mount.node.style.left = "211px";
  draw(80);
  check(
    red(160) === 0 && red(220) > dark + 25 && red(100) < clear[0] - 10,
    "The lamp lost its moving anchor",
  );
  height.set(0.119);
  vane.node.style.left = "211px";
  vane.node.style.top = "12px";
  draw(80);
  check(
    Math.abs(red(220) - dark) < 3,
    "The shadow camera clipped a vane 1 mm below the lamp",
  );
  dispose();
}

function arrivingSupport(device: Device) {
  const { root, clock, world, button, draw, dispose } = stage(device);
  button("mount", 120, 32, 40, 16);
  button("plate", 120, 120, 80, 16);
  world.use(
    caller.api.solid("mount", { friction: 0.25, restitution: 0.1 }),
    caller.api.gather("mount", {
      supply: { from: "stock", offset: [0, 0.056] },
    }),
    lamp(
      { key: "mount", at: point(0.5, 0.5) },
      { height: 0.12, candela: 0.32 },
    ),
  );
  const incoming = draw();
  const receiver = () => pixel(root, 120, 120)[0]!;
  check(
    incoming.pieces.some((p) => p.key === "mount" && p.status === "detached") &&
      receiver() === 80,
    "A loose piece carried a lamp before reaching its support",
  );
  settle(clock, "lamp assembly");
  check(receiver() > 110, "Seating the support did not turn on its lamp");
  dispose();
}

function raisedLamp(device: Device) {
  const { root, world, button, draw, dispose } = stage(device);
  button("mount", 40, 80, 8, 8);
  button("vane", 150, 80, 8, 12);
  button("plate", 160, 80, 10, 16);
  const height = signal(0);
  world.use(
    elevation("mount", 0.11),
    lamp(
      { key: "mount", at: point(0.5, 0.5) },
      { height: 0.01, candela: 0.32 },
    ),
    elevation("vane", height),
  );
  draw();
  const clear = pixel(root, 160, 80)[0]!;
  // The lamp is 120 mm above the plate. Its ray to x=160 passes through
  // x=150 at 10 mm, well clear of the raised mount itself.
  height.set(0.01);
  draw();
  const shadow = pixel(root, 160, 80)[0]!;
  check(
    clear - shadow > 20,
    "A low vane lost its shadow under a raised lamp " +
      JSON.stringify({ clear, shadow }),
  );
  dispose();
}

function incandescence(device: Device) {
  const { root, world, button, draw, dispose } = stage(device);
  const chip = button("chip", 70, 42, 18, 18, "#101010");
  button("plate", 130, 68, 240, 24);
  button("vane", 70, 51, 12, 4);
  const height = signal(0.005),
    convection = signal(0);
  world.use(
    hold("chip"),
    elevation("vane", height),
    thermal("chip", { specificHeat: 400, emissivity: 1, convection }),
  );
  const red = (x: number) => pixel(root, x, 60)[0]!;
  draw();
  const dark = red(70);
  world.commit(heat("chip", { kelvin: 2700 }));
  draw();
  const blocked = red(70);
  const white = pixel(root, 70, 42);
  height.set(0);
  draw();
  const clear = red(70);
  check(
    white[2]! > 240 &&
      Math.abs(blocked - dark) < 2 &&
      clear - dark > 20 &&
      red(130) < clear - 15,
    "Expected local heat and an opaque shadow " +
      JSON.stringify({ dark, blocked, clear, white }),
  );
  chip.node.style.left = "121px";
  draw(75);
  check(
    red(130) > red(70) + 12 && pixel(root, 106, 52)[3] === 0,
    "Glow missed the plate or painted empty space",
  );
  convection.set(3500);
  const cooled = draw(75).thermal.bodies[0]!.kelvin;
  const ember = pixel(root, 130, 42);
  check(
    cooled < 1400 &&
      ember[0]! > ember[1]! + 60 &&
      ember[2]! < 50 &&
      red(130) < clear - 15,
    "Missing red heat as the chip cooled " + JSON.stringify({ cooled, ember }),
  );
  convection.set(0);
  world.commit(heat("chip", { kelvin: 2700 }));
  chip.unbind();
  button("next", 154, 42, 18, 18);
  const departing = draw();
  const neighbor = () => pixel(root, 154, 42)[0]!;
  check(
    departing.pieces.some((p) => p.key === "chip" && p.status === "retiring") &&
      neighbor() > dark + 15,
    "Withdrawing a moving control extinguished it beside its successor",
  );
  draw(100);
  const after = draw(100);
  check(
    !after.pieces.some((p) => p.key === "chip") && neighbor() === dark,
    "An expired control kept lighting its successor",
  );
  dispose();
}

async function debris(device: Device, releaseLargeFirst: boolean) {
  const { root, world, clock, button, draw, dispose } = stage(device);
  const { free, material, solid, strike, impulse } = caller.api;
  const beam = button("beam", 130, 42, 132, 24);
  button("floor", 130, 82, 208, 36);
  const surface = {
    friction: 0.38,
    restitution: 0.12,
    fragmentContacts: "scene" as const,
  };
  const power = signal(0);
  world.use(
    free("beam"),
    solid("beam", surface),
    hold("floor"),
    solid("floor", surface),
    lamp(
      { key: "floor", at: point(0.8, 0.5) },
      { height: 0.1, candela: power },
    ),
    material("beam", {
      density: 2,
      cuts: [],
      elastic: { depth: 0.008, modulus: 45000, drag: 4, maxStrain: 0.16 },
      fracture: { strength: 24000, toughness: 0.45 },
    }),
    thermal("beam", { specificHeat: 220, kelvin: 300, emissivity: 0.75 }),
  );
  const small = host(260, 120),
    large = host(640, 320);
  const bar = world.view(small),
    panel = world.view(large, 2);
  const [first, second] = releaseLargeFirst
    ? ([panel, bar] as const)
    : ([bar, panel] as const);
  const baseline = draw();
  const floor = (target: HTMLElement, scale: number) => {
    const canvas = target.querySelector("canvas")!;
    const s = (scale * canvas.width) / target.clientWidth;
    const bytes = canvas
      .getContext("2d")!
      .getImageData(40 * s, 65 * s, 180 * s, 4 * s).data;
    let peak = 0;
    for (let i = 0; i < bytes.length; i += 4) peak = Math.max(peak, bytes[i]!);
    return peak;
  };
  const cold = floor(root, 1);
  const gl = device.canvas.getContext("webgl2")!;
  const submit = gl.drawElementsInstanced,
    link = gl.linkProgram;
  let draws = 0,
    links = 0;
  gl.drawElementsInstanced = (...args) => {
    draws++;
    submit.apply(gl, args);
  };
  gl.linkProgram = (program) => {
    links++;
    link.call(gl, program);
  };
  try {
    world.commit(
      heat("beam", { kelvin: 2700 }),
      strike("beam", point(0.55, 0.5), impulse(0, 0.048)),
    );
    const split = draw();
    check(
      split.fractures.length > 0 && split.thermal.convertedJoules > 0,
      "Strike did not heat and fracture material",
    );
    draws = links = 0;
    const busy = draw(25);
    const pieces = busy.pieces.filter((p) => p.status === "detached").length;
    check(
      pieces >= 25 &&
        !links &&
        draws <= 9 &&
        frame(first).pieces === busy.pieces &&
        frame(second).pieces === busy.pieces,
      "Batched debris lost its shared sample or recompiled " +
        JSON.stringify({ draws, links, pieces }),
    );
    const peaks = [floor(root, 1), floor(small, 1), floor(large, 2)];
    check(
      peaks.every((n) => n > cold + 10),
      "No light reached the floor " + JSON.stringify({ cold, peaks, pieces }),
    );
    beam.unbind();
    draw();
    button("beam", 130, 122, 132, 24, "#103010");
    const replacement = draw();
    const live = pixel(root, 130, 122);
    check(
      replacement.thermal.bodies.some(
        (b) => b.status === "detached" && b.kelvin > 1600,
      ) &&
        replacement.thermal.bodies.some(
          (b) => b.key === "beam" && b.status === "fitted" && b.kelvin === 300,
        ) &&
        live[1]! > live[0]! &&
        floor(root, 1) > cold + 10,
      "Reusing a key lost the hot debris or heated the new ink",
    );
    first.dispose();
    const before = floor(root, 1);
    links = 0;
    power.set(0.05);
    draw();
    check(
      !links,
      "Turning on a fitted lamp over a flat scene recompiled the shader",
    );
    check(
      frame(second).sample > baseline.sample && floor(root, 1) > before,
      "A camera release dimmed a surviving view",
    );
    if (releaseLargeFirst) {
      const extension = gl.getExtension("WEBGL_lose_context")!;
      const lit = floor(root, 1);
      extension.loseContext();
      await until(
        "hot views to lose graphics",
        () => world.presentation.get().state === "stale",
      );
      extension.restoreContext();
      await until("hot views to recover", () => clock.pending() === 1);
      draw();
      check(
        Math.abs(lit - floor(root, 1)) < 3 &&
          frame(second).sample === frame(world).sample,
        "Recovery lost the lamp or hot surfaces",
      );
    }
    second.dispose();
    draw(10);
    check(
      !small.querySelector("canvas") &&
        !large.querySelector("canvas") &&
        frame(world).pieces.some((p) => p.status === "detached"),
      "A camera kept its surface or took the world with it",
    );
  } finally {
    gl.drawElementsInstanced = submit;
    gl.linkProgram = link;
    dispose();
    small.remove();
    large.remove();
  }
  check(
    gl.getError() === gl.NO_ERROR,
    "Resources escaped their graphics context",
  );
}

export async function illumination(device: Device) {
  shadows(device);
  arrivingSupport(device);
  raisedLamp(device);
  incandescence(device);
  await debris(device, true);
  await debris(device, false);
}
