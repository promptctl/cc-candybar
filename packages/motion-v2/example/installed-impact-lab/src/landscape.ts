// A single print in stock coordinates. Every survivor takes its colour from
// the same place on the original print, including after a turn or a resize.
export function landscape() {
  const art = document.createElement("canvas");
  art.width = 2048;
  art.height = 1024;
  const g = art.getContext("2d")!;
  g.scale(2, 2);
  let state = 897;
  function random() {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  }
  function wash(top: number, bottom: number, ...colors: string[]) {
    const gradient = g.createLinearGradient(0, top, 0, bottom);
    colors.forEach((color, i) =>
      gradient.addColorStop(i / (colors.length - 1), color),
    );
    return gradient;
  }
  function light(x: number, y: number, r: number, ...colors: string[]) {
    const gradient = g.createRadialGradient(x, y, 0, x, y, r);
    colors.forEach((color, i) =>
      gradient.addColorStop(i / (colors.length - 1), color),
    );
    g.fillStyle = gradient;
    g.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  type Pair = [number, number];
  function fill(ink: string | CanvasGradient, points: Pair[]) {
    g.fillStyle = ink;
    g.beginPath();
    for (const [x, y] of points) g.lineTo(x, y);
    g.closePath();
    g.fill();
  }
  function disc(
    x: number,
    y: number,
    r: number,
    color: string | CanvasGradient,
  ) {
    g.fillStyle = color;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  const horizon = 342,
    sun = 582;
  g.fillStyle = wash(
    0,
    horizon,
    "#112151",
    "#334798",
    "#9954a1",
    "#f46577",
    "#ffa65d",
    "#ffe699",
  );
  g.fillRect(0, 0, 1024, 512);
  light(sun, 200, 370, "#ffb565", "#ff62458a", "#ff746000");
  for (let i = 0; i < 600; i++) {
    const x = random() * 1024,
      y = random() ** 1.3 * 196,
      r = random() ** 4 * 1.05 + 0.14;
    g.globalAlpha = random() * (1 - y / 214);
    disc(x, y, r, "#fff2d4");
    if (r > 1.12) {
      light(x, y, 7, "#fff9ed88", "#fff9ed00");
      g.fillRect(x - 3, y - 0.35, 6, 0.7);
      g.fillRect(x - 0.35, y - 3, 0.7, 6);
    }
  }
  g.globalAlpha = 1;
  light(sun, 202, 176, "#fff592", "#ffb73e88", "#ff905300");
  disc(sun, 202, 94, wash(108, 296, "#fffad5", "#ffe797", "#ffa25b"));
  for (let i = 0; i < 68; i++) {
    const left = random() < 0.48,
      x = left ? random() * 430 : 640 + random() * 410;
    const y = 112 + random() * 155,
      w = 12 + random() ** 2 * 152;
    fill(i % 3 ? "#ffb29a50" : "#ff826060", [
      [x - w, y],
      [x - w * 0.4, y - 2],
      [x + 0.3 * w, y - 1],
      [x + w, y + 1],
      [x, y + 2],
    ]);
  }
  // Midpoint displacement gives continuous ridgelines at every scale.
  function ridge(keys: Pair[], rough: number) {
    const path: Pair[] = [keys[0]!];
    function segment(a: Pair, b: Pair) {
      const width = b[0] - a[0];
      if (width < 3) {
        path.push(b);
        return;
      }
      const mid: Pair = [
        (a[0] + b[0]) / 2,
        (a[1] + b[1]) / 2 + (random() - 0.5) * rough * width ** 0.78,
      ];
      segment(a, mid);
      segment(mid, b);
    }
    keys.slice(1).forEach((p, i) => segment(keys[i]!, p));
    return path;
  }
  function range(keys: Pair[], ink: string | CanvasGradient, rough = 0.55) {
    const line = ridge(keys, rough);
    fill(ink, [...line, [1024, 520], [0, 520]]);
    return line;
  }
  range(
    [
      [0, 220],
      [300, 170],
      [418, 248],
      [477, 212],
      [532, 272],
      [604, 243],
      [633, 261],
      [744, 193],
      [962, 200],
      [1024, 230],
    ],
    wash(195, 344, "#bc537c", "#ff9965"),
  );
  range(
    [
      [0, 190],
      [310, 199],
      [441, 282],
      [505, 259],
      [579, 307],
      [693, 244],
      [722, 260],
      [925, 166],
      [1024, 207],
    ],
    wash(204, 350, "#873c79", "#e67069"),
  );
  function alps(keys: Pair[], base: CanvasGradient, lit: string, ice: string) {
    const line = range(keys, base, 0.56);
    g.save();
    g.clip();
    for (let k = 1; k < keys.length - 1; k++) {
      const [x, y] = keys[k]!;
      if (y > keys[k - 1]![1] || y > keys[k + 1]![1]) continue;
      const d = x < sun ? 1 : -1;
      const w = Math.abs(x - keys[k + d]![0]);
      const h = Math.max(64, keys[k + d]![1] - y);
      const side = line.filter(
        (p) => d * (p[0] - x) >= 0 && d * (p[0] - x) <= w,
      );
      if (d < 0) side.reverse();
      fill(lit, [
        ...side,
        [x + d * w * 0.38, y + h * 1.21],
        [x + d * w * 0.43, y + h * 0.86],
        [x + d * w * 0.19, y + h * 0.8],
        [x + d * w * 0.22, y + h * 0.6],
        [x - d * w * 0.04, y + h * 0.34],
        [x + d * w * 0.1, y + h * 0.28],
      ]);
      for (let j = 0; j < side.length - 1; j++) {
        const [a, b] = side[j]!;
        const length = random() ** 2 * 0.53 + 0.1;
        fill(j % 4 === 1 ? ice : "#30266055", [
          [a, b],
          side[j + 1]!,
          [
            a - d * length * w * (0.08 + (j % 5) * 0.085),
            b + length * h * 0.68,
          ],
        ]);
      }
      fill(ice, [
        [x, y - 8],
        [x + d * w * 0.32, y + h * 0.3],
        [x + d * w * 0.13, y + h * 0.22],
        [x + d * w * 0.12, y + h * 0.4],
        [x - d * w * 0.02, y + h * 0.29],
        [x - d * w * 0.29, y + h * 0.54],
        [x - d * w * 0.12, y + h * 0.26],
        [x - d * w * 0.28, y + h * 0.34],
      ]);
    }
    g.restore();
  }
  alps(
    [
      [0, 152],
      [69, 212],
      [195, 82],
      [262, 156],
      [300, 122],
      [393, 218],
      [413, 199],
      [554, 310],
      [691, 226],
      [728, 166],
      [761, 189],
      [869, 94],
      [918, 159],
      [1007, 91],
      [1024, 100],
    ],
    wash(87, 339, "#202755", "#323585", "#7153a1"),
    "#c95582",
    "#ffac83",
  );
  alps(
    [
      [0, 150],
      [97, 215],
      [224, 144],
      [333, 259],
      [363, 230],
      [431, 280],
      [541, 332],
      [733, 273],
      [771, 226],
      [791, 244],
      [919, 162],
      [1024, 220],
    ],
    wash(133, 345, "#17224d", "#243074", "#4455a0"),
    "#734e91",
    "#e27a86",
  );
  function pine(x: number, y: number, h: number, ink: string) {
    g.fillStyle = ink;
    g.fillRect(x - h * 0.014, y - h, h * 0.028, h);
    for (const d of [-1, 1]) {
      const points: Pair[] = [[x, y - h]];
      for (let i = 1; i < 10; i++) {
        const at = y - h + i * h * 0.095,
          b = d * h * (0.014 + i * 0.019);
        points.push(
          [x + b * (0.8 + random() * 0.55), at],
          [x + b * 0.35, at - h * 0.027],
        );
      }
      points.push([x, y - h * 0.08]);
      fill(ink, points);
    }
  }
  function forest(keys: Pair[], ink: string, h: number) {
    const edge = range(keys, ink, 0.22);
    for (let i = 1; i < edge.length; i++) {
      const [x, y] = edge[i]!;
      pine(x, y + 3, 3 + random() * h, ink);
    }
  }
  forest(
    [
      [0, 212],
      [210, 271],
      [288, 261],
      [452, 327],
      [551, 344],
      [675, 313],
      [798, 274],
      [867, 288],
      [1024, 202],
    ],
    "#19265c",
    11,
  );
  forest(
    [
      [0, 210],
      [194, 310],
      [249, 295],
      [391, 332],
      [502, 342],
      [682, 343],
      [904, 284],
      [1024, 273],
    ],
    "#101d46",
    20,
  );
  g.fillStyle = wash(horizon, 512, "#ff9685", "#a9588f", "#394e9b", "#122559");
  g.fillRect(0, horizon, 1024, 512 - horizon);
  g.save();
  g.translate(0, horizon * 1.62);
  g.scale(1, -0.62);
  g.globalAlpha = 0.48;
  g.drawImage(art, 0, 0, 2048, 2 * horizon, 0, 0, 1024, horizon);
  g.restore();
  light(sun, 362, 128, "#ffb45399", "#fd604500");
  for (let i = 0; i < 1800; i++) {
    const y = random(),
      x = random() * 1024,
      w = (2 + random() ** 2 * 56) * (0.5 + y);
    g.fillStyle = i % 3 === 0 ? "#ffa78c66" : "#14184055";
    g.fillRect(x, horizon + y * 166, w, 0.6 + random());
  }
  for (let i = 0; i < 260; i++) {
    const t = random() ** 1.6,
      w = random() * 48 + 3,
      x = sun + (random() - 0.5) * (t * 180 + 62);
    g.fillStyle = t + random() * 0.5 > 0.8 ? "#ff9671" : "#ffda8a";
    g.fillRect(x - w / 2, 342 + t * 151, w, 1 + random() * 1.5);
  }
  fill("#141e47", [
    [0, 289],
    [183, 346],
    [364, 363],
    [206, 374],
    [119, 399],
    [0, 440],
  ]);
  fill("#131c43", [
    [1024, 278],
    [901, 337],
    [686, 363],
    [910, 380],
    [1024, 413],
  ]);
  for (let i = 0; i < 190; i++) {
    const x = random() * 310;
    pine(x, 341 + x * 0.07, random() * (1 - x / 320) * 72 + 7, "#141e47");
    pine(
      1024 - x,
      342 + x * 0.065,
      random() * (1 - x / 310) * 55 + 4,
      "#131c43",
    );
  }
  forest(
    [
      [0, 339],
      [98, 373],
      [212, 421],
      [293, 432],
      [349, 469],
      [460, 495],
      [508, 540],
      [680, 539],
      [744, 494],
      [799, 472],
      [933, 421],
      [1024, 368],
    ],
    "#090f29",
    28,
  );
  for (let i = 0; i < 80; i++) {
    const x = random() * 316;
    pine(x, 450 + x * 0.18, (1 - x / 340) * random() * 179 + 37, "#080e24");
    pine(
      1024 - x,
      467 + x * 0.24,
      (1 - x / 320) * random() * 133 + 73,
      "#090e24",
    );
  }
  pine(84, 451, 261, "#080e21");
  pine(962, 439, 205, "#090e21");
  for (let i = 0; i < 8; i++) {
    const x = 398 + random() * 126,
      y = 120 + random() * 56 + (x - 440) * 0.29,
      w = 3 + random() * 5;
    fill("#41244e", [
      [x - w, y - w * 0.34],
      [x - w * 0.45, y - w * 0.3],
      [x, y],
      [x + w * 0.5, y - w * 0.6],
      [x + w, y - w * 0.7],
      [x, y + 1.6],
    ]);
  }
  for (let i = 0; i < 90000; i++) {
    g.fillStyle = i % 2 ? "#fff6ef12" : "#120f3219";
    g.fillRect(random() * 1024, random() * 512, 0.7, 0.7);
  }
  return art;
}
