import {
  BOARD_GEOMETRY as board,
  type CameraName,
  type CarrierSnapshot,
  type FoundryBoard,
  type FoundryScene,
} from "./board.js";

type Pen = CanvasRenderingContext2D;
type Picture = ReturnType<FoundryBoard["capturePicture"]>;
const night = "#0c1124";
const mint = "#72ffe1";

function disc(ctx: Pen, x: number, y: number, radius: number, fill: string) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, 2 * Math.PI);
  ctx.fill();
}

function sunset(ctx: Pen, shore: number) {
  const halo = ctx.createRadialGradient(0, shore - 35, 32, 0, shore - 35, 237);
  halo.addColorStop(0, "#ffc45e");
  halo.addColorStop(0.55, "#ff715049");
  halo.addColorStop(1, "#ff526000");
  ctx.fillStyle = halo;
  ctx.fillRect(-237, shore - 272, 474, 474);
  const radius = 56;
  ctx.save();
  ctx.translate(0, shore - radius);
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.fillStyle = "#fff2a9";
  ctx.fill();
  ctx.clip();
  ctx.fillStyle = "#ff8953";
  for (let i = 0; i < 6; i++) ctx.fillRect(-radius, i * 10, 2 * radius, 1 + i);
  ctx.restore();
  // Broken bands of reflected light on the water.
  for (let i = 0; i < 16; i++) {
    const half = 48 - i * 2;
    ctx.fillStyle = i < 5 ? "#ffda88" : "#ff9784";
    ctx.fillRect(17 * Math.sin(i * 5) - half, shore + 2 + 4 * i, 2 * half, 2);
  }
}

// A screen-space print behind the glass. The skyline stays still as the racks move.
function skyline(ctx: Pen, width: number, height: number) {
  ctx.save();
  ctx.translate(width / 2, 0);
  const scale = height / 500;
  ctx.scale(scale, scale);
  const edge = width / (2 * scale);
  const shore = 334;
  const sky = ctx.createLinearGradient(0, 0, 0, 500);
  sky.addColorStop(0, "#0c1330");
  sky.addColorStop(0.34, "#40378b");
  sky.addColorStop(0.51, "#be4687");
  sky.addColorStop((shore - 4) / 500, "#ffa358");
  sky.addColorStop(shore / 500, "#59366e");
  sky.addColorStop(0.79, "#152454");
  sky.addColorStop(1, night);
  ctx.fillStyle = sky;
  ctx.fillRect(-edge, 0, 2 * edge, 500);

  sunset(ctx, shore);
  for (let i = 0; i < 70; i++) {
    ctx.fillStyle = i % 3 ? "#f7eedd88" : "#aff6ff";
    ctx.fillRect(
      (((i * 73) % 113) / 56) * edge - edge,
      (i * 17) % 224,
      1.6,
      1.6,
    );
  }

  // Keep the centre channel clear between the far city and the wharves.
  for (const layer of [0, 1]) {
    const step = layer ? 42 : 25;
    const base = shore + 16 * layer;
    for (let i = -Math.ceil(edge / step); i < edge / step; i++) {
      const x = i * step;
      const distance = Math.abs(x + step / 2);
      if (distance < (layer ? 152 : 55)) continue;
      const top =
        base -
        12 -
        Math.abs(Math.sin(27 * i)) *
          Math.min(layer ? 64 : 113, (distance - 50) * 0.52);
      ctx.fillStyle = layer ? "#121938" : "#532c62";
      ctx.fillRect(x, top, step + 1, base - top);
      ctx.fillRect(x + 4, top - 7, step / 2, 10);
      if (Math.abs(i) % 5 === 3) {
        ctx.fillRect(x + 7, top - 46, 3, 46);
        disc(ctx, x + 8, top - 47, 2.3, "#ff8063");
      }
      for (let k = 0; k < 6; k++) {
        const y = top + 6 + 12 * Math.floor(k / 2);
        if ((i + k) % 3 === 0 || y + 3 >= base) continue;
        ctx.fillStyle = layer ? (k % 2 ? "#8bf4ef" : "#ffc774") : "#ffa678";
        ctx.fillRect(x + 5 + ((k % 2) * step) / 3, y, step / 5, 3);
      }
      if (layer) {
        ctx.fillStyle = "#78c5ff70";
        ctx.fillRect(x + 3, base + 5, 16, 2);
        ctx.fillRect(x, base + 11 + (i % 4) * 2, 10, 1);
      }
    }
  }
  // Portal gantries at the ends of the dock.
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.scale(side, 1);
    ctx.translate(-edge * 0.88, side === 1 ? 193 : 162);
    ctx.fillStyle = night;
    ctx.fillRect(-6, 0, 12, 300);
    ctx.fillRect(-63, 0, 152, 7);
    ctx.fillRect(-22, 6, 23, 16);
    ctx.fillRect(72, 4, 1.5, 70);
    ctx.fillRect(69, 74, 7, 8);
    ctx.strokeStyle = night;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-62, 0);
    ctx.lineTo(0, -50);
    ctx.lineTo(88, 0);
    ctx.moveTo(0, -50);
    ctx.lineTo(0, 0);
    ctx.moveTo(-44, 0);
    ctx.lineTo(0, 54);
    ctx.lineTo(42, 0);
    ctx.stroke();
    disc(ctx, 0, -50, 3, "#ff9274");
    ctx.restore();
  }
  ctx.fillStyle = "#090d20";
  ctx.fillRect(-edge, 403, edge * 2, 97);
  ctx.restore();
}

function printCode(ctx: Pen, carrier: CarrierSnapshot) {
  const { layout, emblemRegion } = carrier;
  ctx.beginPath();
  if (layout) {
    // [LAW:one-source-of-truth] Fit the actual clipped font patches. Keep
    // double-width and combining clusters in the font provider's coordinates.
    const columns = Math.max(
      5,
      ...layout.clusters.map((c) => c.column + c.columns),
    );
    const rows = Math.max(1, ...layout.clusters.map((c) => c.row + 1));
    ctx.save();
    ctx.translate(-20, -13);
    ctx.scale(40 / (columns * 8), 20 / (rows * 16));
    for (const cluster of layout.clusters) {
      for (const {
        vertices: [a, b, c],
      } of cluster.patches) {
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.lineTo(c.x, c.y);
        ctx.closePath();
      }
    }
    ctx.restore();
    ctx.fill();
  } else if (emblemRegion) {
    for (const ring of emblemRegion.contours) {
      for (const [i, pt] of ring.entries()) {
        if (i === 0) ctx.moveTo(pt.x * 73, -pt.y * 73 - 4);
        else ctx.lineTo(pt.x * 73, -pt.y * 73 - 4);
      }
      ctx.closePath();
    }
    ctx.fill("evenodd");
  }
}

function tag(
  ctx: Pen,
  carrier: CarrierSnapshot,
  detail: boolean,
  highlight: number,
) {
  const { r, g, b } = carrier.colourSrgb;
  const accent = `rgb(${r * 255} ${g * 255} ${b * 255})`;
  const selected = carrier.selected && carrier.status === "waiting";
  const x = board.cardHalfW * 100,
    y = board.cardHalfH * 100;
  ctx.save();
  ctx.translate(100 * carrier.x, -100 * carrier.y);
  ctx.rotate(-carrier.angle);
  ctx.fillStyle = "#050914a0";
  ctx.fillRect(-x + 1, -y + 2, x * 2, y * 2);
  if (selected || carrier.hovered) {
    ctx.strokeStyle = selected ? "#fff9cf" : mint;
    ctx.lineWidth = 1.3 + highlight;
    ctx.strokeRect(-x - 1.8, -y - 1.8, x * 2 + 3.6, y * 2 + 3.6);
  }
  ctx.fillStyle = accent;
  ctx.fillRect(-x, -y, x * 2, y * 2);
  ctx.fillStyle = "#ffffff95";
  ctx.fillRect(-x, -y, x * 2, 1);
  ctx.fillStyle = "#ffffff32";
  ctx.fillRect(-x, -y + 1, 1, 2 * y - 2);
  ctx.fillStyle = "#080c343d";
  ctx.fillRect(x - 1, -y + 1, 1, 2 * y - 2);
  ctx.fillRect(-x, y - 1, x * 2, 1);
  ctx.fillStyle = night;
  ctx.fillRect(-x + 1, y - 10, 2 * x - 2, 9);
  for (const sx of [-1, 1]) {
    const pin = sx * (x - 2.5);
    disc(ctx, pin, -y + 3.2, 1, "#ffffff94");
    disc(ctx, pin, -y + 2.8, 0.9, night);
  }
  ctx.fillStyle = night;
  ctx.fillRect(-4, -y, 8, 2);
  // Registration stripe moves with the printed material.
  ctx.fillRect(-4 + 5 * carrier.stripeMaterial, -y + 2, 3, 1);
  printCode(ctx, carrier);
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "bold 6.8px system-ui, sans-serif";
  ctx.fillText(
    (detail ? carrier.destination : carrier.bay).toUpperCase(),
    0,
    y - 5.5,
    42,
  );
  if (selected && !detail) {
    ctx.fillStyle = "#fff9cf";
    ctx.beginPath();
    ctx.moveTo(-4, y + 10);
    ctx.lineTo(0, y + 6);
    ctx.lineTo(4, y + 10);
    ctx.fill();
  }
  ctx.restore();
}

function gantry(ctx: Pen, scene: FoundryScene) {
  const rail = -board.railY * 100;
  ctx.fillStyle = "#080f23";
  ctx.fillRect(-190, rail - 5, 380, 10);
  ctx.fillStyle = "#6e7daa";
  ctx.fillRect(-190, rail - 5, 380, 1);
  ctx.fillStyle = "#435379";
  ctx.fillRect(-190, rail + 2, 380, 1);
  for (const carrier of scene.carriers) {
    if (carrier.status !== "waiting") continue;
    const x = carrier.anchorX * 100;
    const y = 100 * (board.cardHalfH + 0.005);
    ctx.strokeStyle = "#0e1427";
    ctx.lineWidth = 2.7;
    ctx.beginPath();
    ctx.moveTo(x, rail);
    ctx.lineTo(
      100 * carrier.x - Math.sin(carrier.angle) * y,
      -100 * carrier.y - Math.cos(carrier.angle) * y,
    );
    ctx.stroke();
    ctx.strokeStyle = carrier.selected ? "#ffde6c" : "#99afd1";
    ctx.lineWidth = 1;
    ctx.stroke();
    disc(ctx, x, rail, 5, night);
    disc(ctx, x, rail, 3.4, ctx.strokeStyle);
    disc(ctx, x, rail, 1.3, night);
  }
  const x = board.trayHalfW * 100,
    floor = -board.trayY * 100;
  const lip = board.trayWallH * 100;
  ctx.fillStyle = "#202948";
  ctx.fillRect(-x, floor - 6, 2 * x, 12);
  ctx.fillStyle = "#93add6";
  ctx.fillRect(-x, floor - 6, 2 * x, 1);
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.scale(side, 1);
    ctx.fillStyle = "#303956";
    ctx.fillRect(-x, floor - 2 * lip, 9, 2 * lip);
    ctx.fillStyle = mint;
    ctx.fillRect(-x, floor - 2 * lip, 9, 2);
    ctx.transform(1, 0, -0.55, 1, 0, 0);
    ctx.fillStyle = "#ffb854";
    for (let i = 0; i < 8; i++)
      ctx.fillRect(-x + 6 + 0.55 * floor + 9 * i, floor - 3, 4, 6);
    ctx.restore();
  }
}
export function drawScene(
  canvas: HTMLCanvasElement,
  camera: CameraName,
  scene: FoundryScene,
  highlightAlpha: number,
  pic: Picture,
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("Canvas output is unavailable");
  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);
  const detail = camera === "detail";
  if (detail) {
    ctx.fillStyle = "#0b1020";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#26354b";
    const step = height / 10;
    for (let x = (width / 2) % step; x < width; x += step)
      for (let y = step; y < height; y += step)
        ctx.fillRect(x, y, step / 10, step / 10);
  } else {
    skyline(ctx, width, height);
  }

  // [LAW:one-source-of-truth] The rail and tags share one front-parallel
  // plane. Use its completed picture's scale and origin for all printing.
  const project = (x: number, y: number, z: number) =>
    pic.projection.project([x, y, z]);
  // project clips out-of-view points. Take the scale near the selected
  // tag in the close-up, where the world origin is often outside the lens.
  const subject =
    detail && scene.carriers.find((c) => c.routeId === scene.selectedRouteId);
  const x = subject ? subject.x : 0;
  const y = subject ? subject.y : 0;
  const pivot = project(x, y, board.cardZ);
  const edge = project(x + board.cardHalfW, y, board.cardZ);
  if (!pivot || !edge) return;
  if (!detail) {
    const backing = project(0, board.backingOriginY, board.backingZ);
    const aperture = project(
      0,
      board.backingOriginY + board.apertureOffsetY,
      board.backingZ,
    );
    const right = project(
      board.backingHalfW,
      board.backingOriginY,
      board.backingZ,
    );
    if (backing && aperture && right) {
      const unit = (right.x - backing.x) / board.backingHalfW;
      // The smoky glass leaves the aperture and rear bay unobstructed.
      ctx.fillStyle = "#181b4807";
      ctx.beginPath();
      ctx.rect(
        backing.x - unit * board.backingHalfW,
        backing.y - unit * board.backingHalfH,
        unit * 2 * board.backingHalfW,
        unit * 2 * board.backingHalfH,
      );
      ctx.rect(
        aperture.x - unit * board.apertureHalfW,
        aperture.y - unit * board.apertureHalfH,
        unit * 2 * board.apertureHalfW,
        unit * 2 * board.apertureHalfH,
      );
      ctx.fill("evenodd");
    }
  }
  ctx.save();
  ctx.translate(pivot.x, pivot.y);
  const unit = (edge.x - pivot.x) / (100 * board.cardHalfW);
  ctx.scale(unit, unit);
  ctx.translate(-100 * x, 100 * y);
  gantry(ctx, scene);
  for (const carrier of scene.carriers)
    tag(ctx, carrier, detail, carrier.selected ? highlightAlpha : 0);
  const mark = scene.pickedMark;
  const chosen = mark && scene.carriers.find((c) => c.routeId === mark.routeId);
  if (mark && chosen) {
    ctx.translate(100 * chosen.x, -100 * chosen.y);
    ctx.rotate(-chosen.angle);
    ctx.lineWidth = 0.9;
    ctx.strokeStyle = "#fff";
    ctx.beginPath();
    ctx.arc(100 * mark.localX, -100 * mark.localY, 3, 0, 2 * Math.PI);
    ctx.stroke();
  }
  ctx.restore();
}
