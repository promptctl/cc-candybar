import { barrel, type Aim } from "./forge.js";
type Brush = CanvasRenderingContext2D;

export function glow(g: Brush, x: number, y: number, r: number, color: string) {
  const grad = g.createRadialGradient(x, y, 0, x, y, r);
  grad.addColorStop(0, color);
  grad.addColorStop(1, "transparent");
  g.fillStyle = grad;
  g.fillRect(x - r, y - r, 2 * r, 2 * r);
}

function metal(
  g: Brush,
  x: number,
  y: number,
  w: number,
  h: number,
  colors: string[],
) {
  const gradient = g.createLinearGradient(x, y, x, y + h);
  colors.forEach((c, i) => gradient.addColorStop(i / (colors.length - 1), c));
  g.fillStyle = gradient;
  g.fillRect(x, y, w, h);
}

export function foundry(w: number, h: number, floor: number) {
  const back = document.createElement("canvas");
  back.width = w;
  back.height = h;
  const g = back.getContext("2d")!;
  let seed = 37;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  metal(g, 0, 0, w, h, ["#040912", "#101e2b", "#18242c", "#050912"]);
  glow(g, w * 0.65, h * 0.3, h * 0.59, "#27546899");
  // Recessed banks of workshop windows and distant furnaces.
  const bay = h * 0.19;
  for (let x = -bay * 0.3; x < w; x += bay) {
    for (let row = 0; row < 6; row++)
      for (let col = 0; col < 4; col++) {
        g.fillStyle = "rgba(87,156,173," + random() * 0.135 + ")";
        g.fillRect(
          x + bay * col * 0.21,
          h * 0.13 + row * h * 0.042,
          bay * 0.19,
          h * 0.037,
        );
      }
    g.fillStyle = "#03091375";
    g.fillRect(x - bay * 0.1, 0, bay * 0.13, floor);
    if (random() < 0.66) {
      glow(g, x + bay * 0.4, h * 0.39, bay * 0.54, "#66b9d522");
      g.fillStyle = "#91dcf050";
      g.fillRect(x + bay * 0.21, h * 0.39, bay * 0.43, h * 0.004);
    }
  }
  for (let i = 0; i < 62; i++) {
    g.fillStyle = "#070d1777";
    const height = h * (0.12 + 0.3 * random());
    g.fillRect(random() * w, floor - height, random() * bay, height);
  }
  for (let i = 0; i < 85; i++) {
    const x = random() * w,
      y = floor - h * (0.04 + 0.23 * random()),
      r = (0.001 + random() ** 3 * 0.009) * h;
    const tone = i % 4 ? "#ff7528" : "#63cfe8";
    glow(g, x, y, r * 5, tone + "20");
    g.fillStyle = tone + "56";
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  g.filter = "blur(" + Math.max(2, h * 0.004) + "px)";
  g.drawImage(back, 0, 0);
  g.filter = "none";
  metal(g, 0, floor, w, h - floor, [
    "#39414a",
    "#131a22",
    "#060c13",
    "#16212b",
  ]);
  for (let i = 0; i < 4200; i++) {
    g.fillStyle = random() < 0.5 ? "#a4c5cc13" : "#00000038";
    g.fillRect(
      random() * w,
      floor + random() * (h - floor),
      random() * w * 0.08,
      random() * 2,
    );
  }
  const shade = g.createRadialGradient(
    w * 0.5,
    h * 0.5,
    h * 0.14,
    w * 0.5,
    h * 0.5,
    Math.hypot(w, h) * 0.57,
  );
  shade.addColorStop(0, "#02081330");
  shade.addColorStop(1, "#01030beb");
  g.fillStyle = shade;
  g.fillRect(0, 0, w, h);
  return back;
}

const steel = [
  "#121926",
  "#7090a4",
  "#adcddd",
  "#344758",
  "#0e1623",
  "#0a0e17",
  "#425569",
];
const copper = [
  "#532314",
  "#ff9e51",
  "#ffe4a6",
  "#be632c",
  "#542215",
  "#2f1512",
  "#c46830",
];
export function torch(g: Brush, x: number, y: number, scale: number, aim: Aim) {
  g.save();
  g.translate(x, y);
  g.scale((barrel * scale) / 100, (barrel * scale) / 100);
  g.fillStyle = "#020409";
  g.beginPath();
  g.ellipse(0, 47, 112, 10, 0, 0, Math.PI * 2);
  g.fill();
  metal(g, -67, 31, 134, 15, steel);
  metal(g, -49, 9, 98, 25, steel);
  g.save();
  g.rotate(-aim.angle);
  metal(g, -28, -15, 108, 30, steel);
  for (let i = 0; i < 6; i++) metal(g, 26 + i * 7, -19, 5, 38, steel);
  metal(g, 67, -16, 24, 32, copper);
  metal(g, 73, -17, 6, 34, steel);
  metal(g, 89, -12, 11, 24, ["#ff8738", "#fff2bf", "#ff9b43", "#b73108"]);
  g.fillStyle = "#ffcb63";
  g.fillRect(98, -11, 3, 22);
  g.restore();
  for (const r of [29, 24, 18, 11, 6]) {
    g.save();
    g.beginPath();
    g.arc(0, 0, r, 0, Math.PI * 2);
    g.clip();
    metal(
      g,
      -r,
      -r,
      r * 2,
      r * 2,
      r === 24 ? copper : r === 11 ? steel : steel.slice().reverse(),
    );
    g.restore();
  }
  g.restore();
}
