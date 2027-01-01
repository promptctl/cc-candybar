import { destination } from "./links";
import { ballistic, pointVelocity, worldPoint, type RigidMotion } from "@promptctl/candymotion";
import { library } from "./curve-library";
import { draws } from "../../../src/utils/seed";
import type { Frame, Instrument } from "./instrument";

const turn = 2 * Math.PI,
  pixels = 100,
  hz = 120,
  preRoll = 2.2,
  sparkLife = 1.7;
const wheel = Symbol("wheel"),
  pen = Symbol("pen");
const palettes = [
  ["#b688ff", "#ff70cd", "#ff9653", "#fb65ad", "#7c86ff", "#49ebff"],
  ["#ff5575", "#ff893b", "#ffe47d", "#ff5879", "#ffb158", "#ffd391"],
  ["#74ffe5", "#43bdff", "#7c77ff", "#51eeaa", "#5ceaff", "#9564ff"],
  ["#fbf8ff", "#9ba4ff", "#ce82ff", "#ffe8fd", "#8489ff", "#fb97e0"],
];
const phases = Array.from({ length: 6 }, (_, n) => ({
  cos: Math.cos((n * turn) / 6),
  sin: Math.sin((n * turn) / 6),
}));

// An extending arm adds radial speed to the velocity of its rotating mount.
// snippet
function tip(rotor: RigidMotion & { id: symbol }, length: number, extension: number) {
  const nozzle = { frame: { local: rotor.id }, x: length, y: 0 };
  const { x, y } = worldPoint(rotor, nozzle);
  const speed = pointVelocity(rotor, nozzle);
  const vx = speed.xPerSecond + extension * Math.cos(rotor.angle);
  const vy = speed.yPerSecond + extension * Math.sin(rotor.angle);
  return { x, y, vx, vy };
}
// end-snippet
type Motion = ReturnType<typeof tip>;
type Angles = { wheel: number; pen: number };
type Canvas = CanvasRenderingContext2D;

function gravity(g: number) {
  return ballistic({
    frame: "world",
    x: { unit: "m/s²", value: 0 },
    y: { unit: "m/s²", value: -g },
  });
}

// [LAW:no-ambient-temporal-coupling] Integrate the two gears on the emission grid.
// Partial steps (the live head and burst times) never become integration checkpoints.
function take(frame: Frame) {
  const read = (key: string, time: number) => frame.sample(key, time);
  const speed = (t: number) => (read("rpm", t) * turn) / 60;
  const noise = draws(frame.seed);
  const wheelAtZero = speed(0) * preRoll;
  const initial = { wheel: wheelAtZero, pen: wheelAtZero * read("gear", 0) };
  const checkpoints = [initial];

  function turnBy(a: Angles, from: number, to: number) {
    const mid = (from + to) / 2;
    const delta = speed(mid) * (to - from);
    return { wheel: a.wheel + delta, pen: a.pen + delta * read("gear", mid) };
  }

  function angles(time: number) {
    if (time <= 0) return turnBy(initial, 0, time);
    const step = Math.floor(time * hz);
    while (checkpoints.length <= step) {
      const n = checkpoints.length;
      checkpoints.push(turnBy(checkpoints[n - 1]!, (n - 1) / hz, n / hz));
    }
    return turnBy(checkpoints[step]!, step / hz, time);
  }

  function release(time: number) {
    const get = (key: string) => read(key, time);
    const metres = (key: string) => get(key) / 100;
    const rate = (key: string) => ((get(key) - read(key, time - 1 / hz)) * hz) / 100;
    const hub = { x: metres("x"), y: metres("y"), vx: rate("x"), vy: rate("y") };
    const angle = angles(time),
      spin = speed(time);
    const radius = metres("reach"),
      extension = rate("reach");

    // Solve the linked joints once. The other five share this motion rotated about the hub.
    const elbow = tip({ ...hub, id: wheel, angle: angle.wheel, spin }, radius, extension);
    const nib = tip(
      { ...elbow, id: pen, angle: angle.pen, spin: spin * get("gear") },
      radius / 4,
      extension / 4,
    );
    const carry = get("inherit") / 100;
    const jets = phases.map(({ cos, sin }) => {
      function rotate(p: Motion) {
        const dx = p.x - hub.x,
          dy = p.y - hub.y,
          u = p.vx - hub.vx,
          v = p.vy - hub.vy;
        return {
          x: hub.x + cos * dx - sin * dy,
          y: hub.y + sin * dx + cos * dy,
          vx: hub.vx + cos * u - sin * v,
          vy: hub.vy + sin * u + cos * v,
        };
      }
      const point = rotate(nib);
      return { joint: rotate(elbow), point, vx: point.vx * carry, vy: point.vy * carry };
    });
    const spread = metres("spread");
    return {
      time,
      hub,
      jets,
      angle: angle.wheel,
      flight: gravity(get("gravity")),
      dx: spread * Math.cos(angle.wheel * 4),
      dy: spread * Math.sin(angle.wheel * 4),
      phase: noise("spray@" + time) * turn,
    };
  }

  // [LAW:one-source-of-truth] Keep only the current take's regularly spaced births.
  // Button presses are separate events. Scrubbing never appends them to the stream.
  const births = new Map<number, ReturnType<typeof release>>();
  function at(step: number) {
    const previous = births.get(step);
    if (previous) return previous;
    const birth = release(step / hz);
    births.set(step, birth);
    return birth;
  }
  return { at, release, sample: frame.sample };
}
type Birth = ReturnType<ReturnType<typeof take>["release"]>;

function dot(c: Canvas, x: number, y: number, radius: number, fill: string) {
  c.fillStyle = fill;
  c.beginPath();
  c.arc(x, y, radius, 0, turn);
  c.fill();
}

function line(c: Canvas, path: Path2D, colour: string, width: number) {
  c.strokeStyle = colour;
  c.lineWidth = width;
  c.stroke(path);
}

// Each thread joins neighboring droplets in the same stream at the requested time.
function ribbon(
  c: Canvas,
  history: Birth[],
  t: number,
  tipIndex: number,
  ink: string,
  glow: number,
) {
  const bands = 10;
  for (let strand = -2; strand <= 2; strand++) {
    let lastX = 0,
      lastY = 0;
    for (let band = 0; band < bands; band++) {
      const path = new Path2D();
      const start = Math.floor((band * (history.length - 1)) / bands);
      const end = Math.floor(((band + 1) * (history.length - 1)) / bands);
      for (let j = start; j <= end; j++) {
        const b = history[j]!,
          { point, vx, vy } = b.jets[tipIndex]!;
        // sample lends a single scratch reading. Use both components before sampling again.
        const { x, y } = b.flight.sample(
          t - b.time,
          point.x,
          point.y,
          vx + strand * b.dx,
          vy + strand * b.dy,
        );
        // Break stretched threads at the canvas rather than connecting distant drops.
        if (j === start || Math.hypot(x - lastX, y - lastY) > 0.48)
          path.moveTo(x * pixels, y * pixels);
        else path.lineTo(x * pixels, y * pixels);
        lastX = x;
        lastY = y;
      }
      const alpha = (band + 1) / bands;
      if (strand === 0 && glow > 0) {
        c.globalAlpha = alpha * glow * 0.055;
        line(c, path, ink, 32);
        c.globalAlpha = alpha * glow * 0.18;
        line(c, path, ink, 11);
      }
      c.globalAlpha = alpha * (strand === 0 ? 0.92 : 0.56);
      line(c, path, ink, strand === 0 ? 3 : 1.35);
    }
  }
}

function sparks(
  c: Canvas,
  birth: Birth,
  age: number,
  inks: string[],
  count: number,
  speed: number,
) {
  c.globalAlpha = Math.min(1, (sparkLife - age) * 1.4);
  birth.jets.forEach(({ point, vx, vy }, head) => {
    for (let i = 0; i < count; i++) {
      const phase = birth.phase + (head * turn) / 6 + i * 2.39996;
      const kick =
        count === 1 ? 0.45 + 0.38 * Math.sin(phase * 3) : speed * (0.2 + (0.8 * i) / count);
      const { x, y } = birth.flight.sample(
        age,
        point.x,
        point.y,
        vx + kick * Math.cos(phase),
        vy + kick * Math.sin(phase),
      );
      dot(c, x * pixels, y * pixels, 1.7 + 1.2 * Math.cos(phase), inks[head]!);
    }
  });
  return count * birth.jets.length;
}

function arrow(c: Canvas, x: number, y: number, vx: number, vy: number) {
  const length = Math.hypot(vx, vy) * pixels * 0.2;
  if (length < 1) return;
  c.save();
  c.translate(x, y);
  c.rotate(Math.atan2(vy, vx));
  const vector = new Path2D();
  vector.moveTo(0, 0);
  vector.lineTo(length, 0);
  const wing = Math.min(length * 0.4, 9);
  vector.moveTo(length - wing, -wing * 0.6);
  vector.lineTo(length, 0);
  vector.lineTo(length - wing, wing * 0.6);
  line(c, vector, "#171228", 6);
  line(c, vector, "#fffddd", 2.5);
  c.restore();
}

function hardware(c: Canvas, { hub, jets }: Birth, inks: string[], vectors: boolean) {
  const x = hub.x * pixels,
    y = hub.y * pixels;
  jets.forEach(({ joint, point, vx, vy }, i) => {
    const ink = inks[i]!,
      jx = joint.x * pixels,
      jy = joint.y * pixels;
    const px = point.x * pixels,
      py = point.y * pixels;
    const arm = new Path2D();
    arm.moveTo(x, y);
    arm.lineTo(jx, jy);
    arm.lineTo(px, py);
    line(c, arm, "#141025", 8);
    line(c, arm, ink, 3);
    dot(c, jx, jy, 6, "#181328");
    dot(c, jx, jy, 3, ink);
    dot(c, px, py, 14, ink + "45");
    dot(c, px, py, 8, ink);
    dot(c, px, py, 4, "#fffefa");
    if (vectors) arrow(c, px, py, vx, vy);
  });
  dot(c, x, y, 23, "#171228");
  dot(c, x, y, 20, "#d2bcff");
  dot(c, x, y, 17, "#322253");
  for (const dx of [-4, 4]) for (const dy of [-4, 4]) dot(c, x + dx, y + dy, 2.4, "#ecddff");
}

export const spin: Instrument = {
  ...destination("spin"),
  motion: { key: "rpm", from: 23, to: -23 },
  accent: "#c6a3ff",
  category: "Kinetic drawing",
  intro:
    "Six linked brushes fling paint. Tune the gears and the speed each drop carries into flight.",
  tip: "Drag to record a stroke. Pause to move the hub for the whole take.",
  action: "Burst paint",
  seed: 7519,
  duration: 8,
  meters: [
    { label: "Tip speed", unit: "m/s", digits: 2 },
    { label: "Launch speed", unit: "m/s", digits: 2 },
    { label: "In flight", unit: "", digits: 0 },
    { label: "Wheel angle", unit: "°", digits: 1 },
  ],
  panels: [
    {
      name: "Rig",
      hint: "A negative ratio turns each short arm against the wheel.",
      controls: [
        {
          kind: "range",
          key: "rpm",
          label: "Spin",
          min: -50,
          max: 50,
          step: 1,
          initial: 23,
          unit: "rpm",
          to: -23,
          roll: [-32, -23, -16, 16, 23, 32],
        },
        {
          kind: "range",
          key: "gear",
          label: "Gear ratio",
          min: -6,
          max: 6,
          step: 0.1,
          initial: -3.2,
          unit: "×",
          to: 1,
          roll: [-4.5, -3.2, -2.1, 0, 1, 2.6],
        },
        {
          kind: "range",
          key: "reach",
          label: "Arm length",
          min: 35,
          max: 150,
          step: 1,
          initial: 81,
          unit: "cm",
          to: 136,
          roll: [60, 74, 90, 112, 129],
        },
        {
          kind: "range",
          key: "x",
          recordDrag: true,
          label: "Hub X",
          min: 25,
          max: 975,
          step: 1,
          initial: 500,
          unit: "cm",
          to: 730,
          roll: false,
        },
        {
          kind: "range",
          key: "y",
          recordDrag: true,
          label: "Hub Y",
          min: 25,
          max: 615,
          step: 1,
          initial: 320,
          unit: "cm",
          to: 490,
          roll: false,
        },
      ],
    },
    {
      name: "Flight",
      hint: "Each drop keeps its share of tip velocity and its gravity at release.",
      controls: [
        {
          kind: "range",
          key: "inherit",
          label: "Inherit speed",
          min: 0,
          max: 160,
          step: 1,
          initial: 100,
          unit: "%",
          to: 0,
          roll: [40, 68, 90, 100, 125],
        },
        {
          kind: "range",
          key: "gravity",
          label: "Gravity",
          min: -5,
          max: 5,
          step: 0.1,
          initial: 0,
          unit: "m/s²",
          to: 3,
          roll: [-1.5, -0.4, 0, 0.5, 1.8],
        },
        {
          kind: "range",
          key: "spread",
          label: "Fan spread",
          min: 0,
          max: 32,
          step: 0.5,
          initial: 6.5,
          unit: "cm/s",
          to: 28,
        },
        {
          kind: "range",
          key: "burst",
          label: "Burst speed",
          min: 1,
          max: 9,
          step: 0.5,
          initial: 5,
          unit: "m/s",
          to: 9,
        },
      ],
    },
    {
      name: "Paint",
      hint: "Arrows show how far the center stream would travel in 0.2 s without gravity.",
      controls: [
        {
          kind: "choice",
          key: "ink",
          label: "Palette",
          labels: ["Prism", "Ember", "Lagoon", "Iris"],
          initial: 0,
        },
        {
          kind: "range",
          key: "length",
          label: "Trail life",
          min: 0.4,
          max: 3,
          step: 0.1,
          initial: 2.2,
          unit: "s",
          to: 0.6,
          roll: [1.4, 1.9, 2.2, 2.8],
        },
        {
          kind: "range",
          key: "glow",
          label: "Glow",
          min: 0,
          max: 200,
          step: 1,
          initial: 100,
          unit: "%",
          to: 20,
        },
        { kind: "toggle", key: "vectors", label: "Velocity arrows", initial: 0, roll: false },
      ],
    },
  ],
  recipes: [
    {
      name: "Prism bloom",
      tip: "Turn the short arms against the main wheel to fold the trails into petals.",
      values: {},
    },
    {
      name: "Solar flare",
      tip: "Send a burst through the hot center as the wheel reverses.",
      seed: 321,
      values: { ink: 1, rpm: 32, gear: -2.4, reach: 91, glow: 165, burst: 8, spread: 11 },
      ramps: { rpm: { curve: library["In Out Quad"], to: -32 } },
    },
    {
      name: "Tidal sweep",
      tip: "Watch the moving hub add its own velocity to the blue ink.",
      seed: 782,
      values: {
        ink: 2,
        rpm: -22,
        gear: 1,
        reach: 71,
        x: 290,
        y: 396,
        gravity: 1.3,
        spread: 19,
        length: 2.6,
      },
      ramps: {
        x: { curve: library["In Out Cubic"], to: 710 },
        gravity: { curve: library.Linear, to: -1.3 },
      },
    },
    {
      name: "Falling silk",
      tip: "Gravity draws the first threads. The wheel gradually lends them more speed.",
      seed: 1823,
      values: {
        ink: 3,
        rpm: 15,
        gear: -4.7,
        reach: 124,
        inherit: 12,
        gravity: 2.9,
        y: 439,
        spread: 5,
        vectors: 1,
      },
      ramps: { inherit: { curve: library["In Out"], to: 115 } },
    },
    {
      name: "Sea urchin",
      tip: "Try a burst at the widest point of the spring motion.",
      seed: 211,
      values: { ink: 2, rpm: 18, gear: 4.9, reach: 68, spread: 13, length: 2.5, burst: 6.5 },
      ramps: { reach: { curve: library.Buoyant, to: 114 } },
    },
  ],
  create() {
    let cache: ReturnType<typeof take> | undefined;
    return {
      draw(c, frame) {
        if (!cache || cache.sample !== frame.sample) cache = take(frame);
        const t = frame.time,
          now = cache.release(t);
        const inks = palettes[frame.get("ink")]!;
        const last = Math.floor(t * hz),
          length = Math.round(frame.get("length") * hz);
        const history = Array.from({ length }, (_, i) => cache!.at(last + i + 1 - length));
        let count = history.length * inks.length * 5;

        c.save();
        c.translate(0, 640);
        c.scale(1, -1);
        c.lineCap = c.lineJoin = "round";
        const x = now.hub.x * pixels,
          y = now.hub.y * pixels;
        const haze = c.createRadialGradient(x, y, 0, x, y, 410);
        haze.addColorStop(0, "#61289769");
        haze.addColorStop(1, "#37155600");
        c.fillStyle = haze;
        c.fillRect(0, 0, 1000, 640);
        c.globalCompositeOperation = "lighter";
        const glow = frame.get("glow") / 100;
        inks.forEach((ink, i) => ribbon(c, history, t, i, ink, glow));
        for (let k = last - (last % 3); k > last - sparkLife * hz; k -= 3) {
          const birth = cache.at(k);
          count += sparks(c, birth, t - birth.time, inks, 1, 0);
        }
        for (const time of frame.actions) {
          const age = t - time;
          if (age >= 0 && age < sparkLife) {
            count += sparks(c, cache.release(time), age, inks, 72, frame.sample("burst", time));
          }
        }
        c.globalAlpha = 1;
        c.globalCompositeOperation = "source-over";
        hardware(c, now, inks, !!frame.get("vectors"));
        c.restore();
        const { point, vx, vy } = now.jets[0]!;
        return [
          Math.hypot(point.vx, point.vy),
          Math.hypot(vx, vy),
          count,
          ((((now.angle / turn) % 1) + 1) % 1) * 360,
        ];
      },
      pointer(phase, x, y) {
        if (phase === "down" || phase === "move") {
          return {
            x: Math.round(Math.max(25, Math.min(975, x))),
            y: Math.round(Math.max(25, Math.min(615, 640 - y))),
          };
        }
        return undefined;
      },
    };
  },
};
