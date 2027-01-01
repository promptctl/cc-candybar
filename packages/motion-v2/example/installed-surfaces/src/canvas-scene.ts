import { BOARD_GEOMETRY, type CameraName, type CarrierSnapshot, type FoundryBoard, type FoundryScene } from "./board.js";

function toCssRgb(c: { readonly r: number; readonly g: number; readonly b: number }, alpha = 1): string {
  const r = Math.round(Math.max(0, Math.min(1, c.r)) * 255);
  const g = Math.round(Math.max(0, Math.min(1, c.g)) * 255);
  const b = Math.round(Math.max(0, Math.min(1, c.b)) * 255);
  return alpha >= 1 ? `rgb(${r} ${g} ${b})` : `rgb(${r} ${g} ${b} / ${alpha})`;
}

function drawCarrierTag(
  ctx: CanvasRenderingContext2D,
  project: (xyz: readonly [number, number, number]) => { readonly x: number; readonly y: number } | undefined,
  carrier: CarrierSnapshot,
  highlightAlpha: number,
  detailed: boolean,
) {
  const hw = BOARD_GEOMETRY.cardHalfW;
  const hh = BOARD_GEOMETRY.cardHalfH;
  const z = BOARD_GEOMETRY.cardZ;
  const c = Math.cos(carrier.angle);
  const s = Math.sin(carrier.angle);
  const toWorld = (lx: number, ly: number): readonly [number, number, number] => [
    carrier.x + lx * c - ly * s,
    carrier.y + lx * s + ly * c,
    z,
  ];

  // Draw suspension rod from the true rail pin anchor to the tag's hinge hook.
  if (carrier.status === "waiting") {
    const topPin = project([carrier.anchorX, BOARD_GEOMETRY.railY, z]);
    const tagHook = project(toWorld(0, hh + 0.02));
    if (topPin && tagHook) {
      ctx.save();
      ctx.strokeStyle = carrier.selected ? "#f6c15c" : "#6e7c85";
      ctx.lineWidth = detailed ? 3 : 2;
      ctx.beginPath();
      ctx.moveTo(topPin.x, topPin.y);
      ctx.lineTo(tagHook.x, tagHook.y);
      ctx.stroke();
      ctx.fillStyle = "#b8c4cc";
      ctx.beginPath();
      ctx.arc(topPin.x, topPin.y, detailed ? 5 : 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  const corners = [
    project(toWorld(-hw, hh)),
    project(toWorld(hw, hh)),
    project(toWorld(hw, -hh)),
    project(toWorld(-hw, -hh)),
  ];
  if (corners.some((pt) => !pt)) return;
  const [tl, tr, br, bl] = corners as [
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
  ];

  ctx.save();
  // Tag enamel plate.
  ctx.beginPath();
  ctx.moveTo(tl.x, tl.y);
  ctx.lineTo(tr.x, tr.y);
  ctx.lineTo(br.x, br.y);
  ctx.lineTo(bl.x, bl.y);
  ctx.closePath();

  const fill = carrier.status === "dispatched" ? "#1e272e" : "#151d23";
  ctx.fillStyle = fill;
  ctx.fill();

  // Material-anchored accent stripe along the tag's top band (phase from stripePhase).
  const stripeOffset = carrier.stripeMaterial * 0.14;
  const s0 = project(toWorld(-hw + 0.02, hh - 0.02));
  const s1 = project(toWorld(hw - 0.02, hh - 0.02));
  const s2 = project(toWorld(hw - 0.02, hh - 0.065));
  const s3 = project(toWorld(-hw + 0.02, hh - 0.065));
  if (s0 && s1 && s2 && s3) {
    ctx.beginPath();
    ctx.moveTo(s0.x, s0.y);
    ctx.lineTo(s1.x, s1.y);
    ctx.lineTo(s2.x, s2.y);
    ctx.lineTo(s3.x, s3.y);
    ctx.closePath();
    ctx.fillStyle = toCssRgb(carrier.colourSrgb, carrier.status === "dispatched" ? 0.5 : 0.95);
    ctx.fill();

    // Repeating material notch derived from stripePhase.
    const notchA = project(toWorld(-hw + 0.04 + stripeOffset, hh - 0.02));
    const notchB = project(toWorld(-hw + 0.08 + stripeOffset, hh - 0.065));
    if (notchA && notchB) {
      ctx.strokeStyle = "#0e1318";
      ctx.lineWidth = detailed ? 2.5 : 1.5;
      ctx.beginPath();
      ctx.moveTo(notchA.x, notchA.y);
      ctx.lineTo(notchB.x, notchB.y);
      ctx.stroke();
    }
  }

  // Border & selection/focus ring.
  ctx.beginPath();
  ctx.moveTo(tl.x, tl.y);
  ctx.lineTo(tr.x, tr.y);
  ctx.lineTo(br.x, br.y);
  ctx.lineTo(bl.x, bl.y);
  ctx.closePath();
  ctx.strokeStyle = carrier.selected
    ? "#f8c966"
    : carrier.focused || carrier.hovered
      ? "#88e6cb"
      : carrier.status === "dispatched"
        ? "#485966"
        : "#687b88";
  ctx.lineWidth = carrier.selected ? (detailed ? 3.5 : 2.5) : 1.5;
  ctx.stroke();

  if (carrier.selected && highlightAlpha > 0.02) {
    ctx.save();
    ctx.strokeStyle = `rgb(248 201 102 / ${highlightAlpha * 0.7})`;
    ctx.lineWidth = detailed ? 6 : 4;
    ctx.stroke();
    ctx.restore();
  }

  // Paint fitted CandyMotion CellLayout FontPatch triangles inside the tag!
  if (carrier.layout && carrier.layout.clusters.length > 0) {
    const cellW = 8;
    const maxCol = Math.max(
      5,
      ...carrier.layout.clusters.map((cl) => cl.column + cl.columns),
    );
    const maxRow = Math.max(
      1,
      ...carrier.layout.clusters.map((cl) => cl.row + 1),
    );
    const layoutW = maxCol * cellW;
    const layoutH = maxRow * 16;
    ctx.fillStyle = carrier.status === "dispatched" ? "#9cb0be" : "#f5f7f8";
    for (const cluster of carrier.layout.clusters) {
      for (const patch of cluster.patches) {
        const [a, b, d] = patch.vertices;
        const mapV = (vx: number, vy: number) => {
          const lx = -hw + 0.04 + (vx / layoutW) * (hw * 2 - 0.08);
          const ly = hh - 0.082 - (vy / layoutH) * (hh * 0.96);
          return project(toWorld(lx, ly));
        };
        const pa = mapV(a.x, a.y);
        const pb = mapV(b.x, b.y);
        const pd = mapV(d.x, d.y);
        if (!pa || !pb || !pd) continue;
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.lineTo(pd.x, pd.y);
        ctx.closePath();
        ctx.fill();
      }
    }
  } else if (carrier.emblemRegion) {
    // Author 2 direct vector emblem contours projected on the same tag plane.
    ctx.beginPath();
    for (const ring of carrier.emblemRegion.contours) {
      const start = ring[0];
      if (!start) continue;
      const first = project(toWorld(start.x, start.y));
      if (!first) continue;
      ctx.moveTo(first.x, first.y);
      for (const pt of ring.slice(1)) {
        const mapped = project(toWorld(pt.x, pt.y));
        if (mapped) ctx.lineTo(mapped.x, mapped.y);
      }
      ctx.closePath();
    }
    ctx.fillStyle = carrier.status === "dispatched" ? "#9cb0be" : "#f5f7f8";
    ctx.fill("evenodd");
  }

  // Legible route bay subtitle projected onto lower card strip.
  const midBottom = project(toWorld(0, -hh + 0.042));
  if (midBottom) {
    const cardPixelW = Math.hypot(tr.x - tl.x, tr.y - tl.y);
    const fontSize = Math.max(9, Math.min(detailed ? 15 : 12, cardPixelW * 0.135));
    ctx.save();
    ctx.translate(midBottom.x, midBottom.y);
    ctx.rotate(-carrier.angle);
    ctx.font = `600 ${fontSize.toFixed(1)}px system-ui, -apple-system, sans-serif`;
    ctx.fillStyle = carrier.status === "dispatched" ? "#899ca9" : "#d9e4ec";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const caption = detailed
      ? `${carrier.badge} · ${carrier.destination}`
      : `${carrier.badge} · ${carrier.bay}`;
    ctx.fillText(caption, 0, 0);
    ctx.restore();
  }

  ctx.restore();
}
export function drawScene(
  canvas: HTMLCanvasElement,
  camera: CameraName,
  scene: FoundryScene,
  highlightAlpha: number,
  pic: ReturnType<FoundryBoard["capturePicture"]>,
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("Canvas output is unavailable");

  const w = canvas.width;
  const h = canvas.height;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);

  // Subtle industrial foundry backdrop.
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, "#10161c");
  bg.addColorStop(1, "#0b1015");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  const project = (xyz: readonly [number, number, number]) =>
    pic.projection.project(xyz);

  // Perforated signal backing plate with visible aperture window (from BOARD_GEOMETRY).
  const bTL = project([
    -BOARD_GEOMETRY.backingHalfW,
    BOARD_GEOMETRY.backingOriginY + BOARD_GEOMETRY.backingHalfH,
    BOARD_GEOMETRY.backingZ,
  ]);
  const bBR = project([
    BOARD_GEOMETRY.backingHalfW,
    BOARD_GEOMETRY.backingOriginY - BOARD_GEOMETRY.backingHalfH,
    BOARD_GEOMETRY.backingZ,
  ]);
  if (bTL && bBR) {
    ctx.fillStyle = "#141d24";
    ctx.fillRect(bTL.x, bTL.y, bBR.x - bTL.x, bBR.y - bTL.y);
    ctx.strokeStyle = "#263542";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(bTL.x, bTL.y, bBR.x - bTL.x, bBR.y - bTL.y);

    // Subtle perforation grid dots.
    ctx.fillStyle = "#1d2933";
    const step = camera === "detail" ? 20 : 18;
    for (let gx = bTL.x + step; gx < bBR.x - step * 0.5; gx += step) {
      for (let gy = bTL.y + step; gy < bBR.y - step * 0.5; gy += step) {
        ctx.beginPath();
        ctx.arc(gx, gy, 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Central aperture hole revealing rear bay below the hanging row.
    const apCenterY =
      BOARD_GEOMETRY.backingOriginY + BOARD_GEOMETRY.apertureOffsetY;
    const hTL = project([
      -BOARD_GEOMETRY.apertureHalfW,
      apCenterY + BOARD_GEOMETRY.apertureHalfH,
      BOARD_GEOMETRY.backingZ,
    ]);
    const hBR = project([
      BOARD_GEOMETRY.apertureHalfW,
      apCenterY - BOARD_GEOMETRY.apertureHalfH,
      BOARD_GEOMETRY.backingZ,
    ]);
    if (hTL && hBR) {
      ctx.fillStyle = "#090e13";
      ctx.fillRect(hTL.x, hTL.y, hBR.x - hTL.x, hBR.y - hTL.y);
      ctx.strokeStyle = "#3a4d5c";
      ctx.strokeRect(hTL.x, hTL.y, hBR.x - hTL.x, hBR.y - hTL.y);
    }
  }

  // Overhead suspension rail.
  const railL = project([-1.85, BOARD_GEOMETRY.railY, BOARD_GEOMETRY.cardZ]);
  const railR = project([1.85, BOARD_GEOMETRY.railY, BOARD_GEOMETRY.cardZ]);
  if (railL && railR) {
    ctx.strokeStyle = "#889aa6";
    ctx.lineWidth = camera === "detail" ? 8 : 6;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(railL.x, railL.y);
    ctx.lineTo(railR.x, railR.y);
    ctx.stroke();
  }

  // Receiving departure tray at bottom of overview.
  const trayTopY = BOARD_GEOMETRY.trayY + BOARD_GEOMETRY.trayWallH;
  const trayBotY = BOARD_GEOMETRY.trayY - 0.06;
  const trayTL = project([-BOARD_GEOMETRY.trayHalfW, trayTopY, BOARD_GEOMETRY.cardZ]);
  const trayBL = project([-BOARD_GEOMETRY.trayHalfW, trayBotY, BOARD_GEOMETRY.cardZ]);
  const trayBR = project([BOARD_GEOMETRY.trayHalfW, trayBotY, BOARD_GEOMETRY.cardZ]);
  const trayTR = project([BOARD_GEOMETRY.trayHalfW, trayTopY, BOARD_GEOMETRY.cardZ]);
  if (trayTL && trayBL && trayBR && trayTR) {
    ctx.fillStyle = "#162028";
    ctx.beginPath();
    ctx.moveTo(trayTL.x, trayTL.y);
    ctx.lineTo(trayBL.x, trayBL.y);
    ctx.lineTo(trayBR.x, trayBR.y);
    ctx.lineTo(trayTR.x, trayTR.y);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = "#526878";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(trayTL.x, trayTL.y);
    ctx.lineTo(trayBL.x, trayBL.y);
    ctx.lineTo(trayBR.x, trayBR.y);
    ctx.lineTo(trayTR.x, trayTR.y);
    ctx.stroke();

    ctx.font = `600 ${Math.max(10, Math.round(w * 0.015))}px system-ui, sans-serif`;
    ctx.fillStyle = "#7c94a6";
    ctx.textAlign = "left";
    ctx.fillText(
      `RECEIVING TRAY · ${scene.trayCount} DISPATCHED`,
      trayBL.x + 12,
      trayBL.y - 8,
    );
  }

  // Paint all swinging & dispatched carriers.
  for (const carrier of scene.carriers) {
    drawCarrierTag(
      ctx,
      project,
      carrier,
      carrier.selected ? highlightAlpha : 0,
      camera === "detail",
    );
  }

  // Show picked material mark reticle on the chosen carrier.
  if (scene.pickedMark) {
    const chosen = scene.carriers.find(
      (c) => c.routeId === scene.pickedMark?.routeId,
    );
    if (chosen) {
      const c = Math.cos(chosen.angle);
      const s = Math.sin(chosen.angle);
      const mx = chosen.x + scene.pickedMark.localX * c - scene.pickedMark.localY * s;
      const my = chosen.y + scene.pickedMark.localX * s + scene.pickedMark.localY * c;
      const pt = project([mx, my, BOARD_GEOMETRY.cardZ]);
      if (pt) {
        ctx.save();
        ctx.strokeStyle = "#88e6cb";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, camera === "detail" ? 9 : 6, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  ctx.restore();
}
