import {
  displayDevice,
  presenter,
  type Quantity,
} from "@promptctl/candymotion";
import { loadRapier } from "@promptctl/candymotion/rapier";
import {
  BOARD_GEOMETRY,
  createFoundryBoard,
  type CameraName,
  type CarrierSnapshot,
  type FoundryScene,
} from "./board.js";
import { liveFoundry } from "./live.js";
import { routeControls } from "./route-controls.js";
import { bindCanvasPointers, displayedPoint, pointerChoices } from "./canvas-input.js";

const px = (value: number): Quantity<"px"> => ({ unit: "px", value });

function toCssRgb(c: { readonly r: number; readonly g: number; readonly b: number }, alpha = 1): string {
  const r = Math.round(Math.max(0, Math.min(1, c.r)) * 255);
  const g = Math.round(Math.max(0, Math.min(1, c.g)) * 255);
  const b = Math.round(Math.max(0, Math.min(1, c.b)) * 255);
  return alpha >= 1 ? `rgb(${r} ${g} ${b})` : `rgb(${r} ${g} ${b} / ${alpha})`;
}

function byId<T extends HTMLElement>(doc: Document, id: string): T {
  return doc.getElementById(id) as T;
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
    : carrier.focused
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

function drawScene(
  canvas: HTMLCanvasElement,
  camera: CameraName,
  board: ReturnType<typeof createFoundryBoard>,
  scene: FoundryScene,
  highlightAlpha: number,
  pic: ReturnType<ReturnType<typeof createFoundryBoard>["capturePicture"]>,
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

async function mount(doc: Document) {
  const win = doc.defaultView!;
  const fork = await loadRapier();

  const overviewCanvas = byId<HTMLCanvasElement>(doc, "overview");
  const detailCanvas = byId<HTMLCanvasElement>(doc, "detail");
  const dispatchBtn = byId<HTMLButtonElement>(doc, "dispatch");
  const nextBtn = byId<HTMLButtonElement>(doc, "next");
  const resetBtn = byId<HTMLButtonElement>(doc, "reset");
  const quietInput = byId<HTMLInputElement>(doc, "quiet");
  const queueList = byId<HTMLDivElement>(doc, "queue");
  const trayList = byId<HTMLOListElement>(doc, "tray-list");
  const trayEmpty = byId<HTMLParagraphElement>(doc, "tray-empty");
  const statusEl = byId<HTMLParagraphElement>(doc, "status");
  const detailCaption = byId<HTMLSpanElement>(doc, "detail-caption");
  const boardSummary = byId<HTMLSpanElement>(doc, "board-summary");
  const controls = byId<HTMLFieldSetElement>(doc, "controls");

  const host = {
    now: () => win.performance.now(),
    schedule(delay: number, run: () => void) {
      const id = win.setTimeout(run, delay);
      return () => win.clearTimeout(id);
    },
  };

  let reducedMotion = win.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  quietInput.checked = reducedMotion;

  let highlightStartedAt = win.performance.now();

  function openBoard() {
    const board = createFoundryBoard(fork, { reducedMotion });
    return liveFoundry(board, host);
  }

  let transport = openBoard();
  let lastScene = transport.read();
  let stopObserve: (() => void) | undefined;

  const lastCanvasSize = new Map<
    CameraName,
    { readonly w: number; readonly h: number; readonly left: number; readonly top: number; readonly dpr: number }
  >();

  function syncCanvasSize(canvas: HTMLCanvasElement, camera: CameraName): boolean {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    const dpr = Math.min(2, win.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const prev = lastCanvasSize.get(camera);
    if (
      prev &&
      prev.w === w &&
      prev.h === h &&
      prev.left === rect.left &&
      prev.top === rect.top &&
      prev.dpr === dpr
    ) {
      return false;
    }
    lastCanvasSize.set(camera, { w, h, left: rect.left, top: rect.top, dpr });
    // Keep focal length proportional to canvas width so all 5 swinging tags stay cleanly framed on phone & desktop.
    const focal = camera === "overview" ? Math.min(w * 0.86, h * 1.45) : Math.min(w * 2.1, h * 2.4);
    transport.board.resize(
      camera,
      { width: px(w), height: px(h), focalLength: px(focal) },
      { x: rect.left, y: rect.top, scale: dpr },
      undefined,
      false,
    );
    return true;
  }

  // [LAW:one-source-of-truth] Both canvases share the device lifetime and the
  // board's actual output trackers. Only a successful paint completes a picture.
  let loseDevice: ((cause: unknown) => void) | undefined;
  const device = displayDevice(({ lose }) => {
    loseDevice = lose;
    return undefined;
  }, (error) => console.error("Foundry display cleanup failed", error));
  const openOutput = (camera: CameraName) =>
    device.open(() => transport.board.replaceOutput(camera), () => undefined);
  type Output = Awaited<ReturnType<typeof openOutput>>;
  let outputs: Partial<Record<CameraName, Output>> = {};
  let outputEpoch = 0;
  const lostCanvases = new Set<CameraName>();

  function closeOutputs() {
    outputEpoch++;
    outputs.overview?.dispose();
    outputs.detail?.dispose();
    outputs = {};
  }
  async function openOutputs() {
    const epoch = ++outputEpoch;
    const [overview, detail] = await Promise.all([openOutput("overview"), openOutput("detail")]);
    if (epoch !== outputEpoch || lostCanvases.size) {
      overview.dispose();
      detail.dispose();
      return;
    }
    outputs = { overview, detail };
    overviewPresenter.request(transport.read());
    detailPresenter.request(transport.read());
  }
  function render(camera: CameraName, canvas: HTMLCanvasElement) {
    const output = outputs[camera];
    if (!output) return;
    syncCanvasSize(canvas, camera);
    // A scheduled frame can outlive the scene that requested it. Capture the
    // scene and its hit picture together at the moment of painting.
    const scene = transport.read();
    const picture = transport.board.capturePicture(camera);
    const fade = transport.board.highlightOpacity(
      Math.max(0, win.performance.now() - highlightStartedAt), 450,
    );
    void output.present(() => ({
      picture,
      submit(report) {
        drawScene(canvas, camera, transport.board, scene, fade.opacity, picture);
        report.displayed();
        return { lastUse: undefined };
      },
    })).catch((error) => {
      console.error("Foundry paint failed", error);
      loseDevice?.(error);
      closeOutputs();
    });
  }

  const scheduleFrame = (draw: () => void) => {
    const id = win.requestAnimationFrame(draw);
    return () => win.cancelAnimationFrame(id);
  };
  const overviewPresenter = presenter<FoundryScene>(scheduleFrame, () =>
    render("overview", overviewCanvas));
  const detailPresenter = presenter<FoundryScene>(scheduleFrame, () =>
    render("detail", detailCanvas));

  for (const [camera, canvas] of [["overview", overviewCanvas], ["detail", detailCanvas]] as const) {
    canvas.addEventListener("contextlost", () => {
      lostCanvases.add(camera);
      loseDevice?.(Error("Canvas context lost"));
      closeOutputs();
    });
    canvas.addEventListener("contextrestored", () => {
      lostCanvases.delete(camera);
      if (!lostCanvases.size) void openOutputs().catch(console.error);
    });
  }

  const updateRoutes = routeControls(queueList, (routeId) => {
    highlightStartedAt = win.performance.now();
    transport.sync(() => { transport.board.selectRoute(routeId); });
  });

  function renderControls(scene: FoundryScene) {
    lastScene = scene;
    const selected = scene.carriers.find((c) => c.routeId === scene.selectedRouteId);
    const canDispatch = Boolean(selected && selected.status === "waiting" && selected.available);

    dispatchBtn.disabled = !canDispatch;
    dispatchBtn.textContent = selected && selected.status === "waiting"
      ? `Dispatch ${selected.badge} · ${selected.destination}`
      : scene.waitingCount === 0
        ? "All carriers dispatched"
        : "Select a waiting label";
    nextBtn.disabled = scene.waitingCount === 0;

    boardSummary.textContent = `${scene.waitingCount} waiting · ${scene.trayCount} in tray`;
    detailCaption.textContent = selected
      ? `${selected.badge} · ${selected.destination} (${selected.status})`
      : "No carrier selected";

    if (scene.waitingCount === 0) {
      statusEl.textContent = "All carriers have been dispatched into the tray. Reset to load another departure row.";
    } else if (selected) {
      const latest = scene.ledger.at(-1);
      statusEl.textContent = latest
        ? `Dispatched ${latest.key} · ${latest.destination} into ${latest.bay}. Ready to send ${selected.badge} · ${selected.destination}.`
        : `Ready on ${selected.badge} · ${selected.destination}. Catch another swinging label or press Dispatch.`;
    }

    updateRoutes(scene.carriers);

    // Update receiving tray ledger.
    trayEmpty.hidden = scene.ledger.length > 0;
    trayList.replaceChildren(
      ...scene.ledger.map((entry) => {
        const li = doc.createElement("li");
        li.dataset.routeId = entry.routeId;
        li.textContent = `#${entry.sequence} ${entry.key} · ${entry.destination} (${entry.bay})`;
        return li;
      }),
    );
  }

  function bindCanvasInput(canvas: HTMLCanvasElement, camera: CameraName) {
    const choices = pointerChoices();
    bindCanvasPointers(canvas, {
      down(event) {
        const picture = transport.board.pictureOf(camera);
        const point = picture && displayedPoint(canvas, picture.mapping, {
          x: event.clientX, y: event.clientY,
        });
        if (!point) return false;
        const selected = lastScene.selectedRouteId;
        highlightStartedAt = win.performance.now();
        let captured = false;
        transport.sync(() => {
          const hit = transport.board.pointerDown(camera, event.pointerId, point);
          if (hit.kind === "surface") {
            choices.begin(event.pointerId, hit.routeId, selected);
            captured = true;
          }
        });
        return captured;
      },
      up(event) {
        const dispatch = choices.end(event.pointerId);
        if (dispatch === undefined) return;
        transport.sync(() => { transport.board.pointerUp(camera, event.pointerId, dispatch); });
      },
      cancel(event) {
        if (!choices.cancel(event.pointerId)) return;
        transport.sync(() => { transport.board.pointerCancel(camera, event.pointerId); });
      },
    });
  }

  function bindTransport() {
    stopObserve?.();
    stopObserve = transport.observe((scene) => {
      renderControls(scene);
      overviewPresenter.request(scene);
      detailPresenter.request(scene);
    });
    transport.start();
  }

  bindCanvasInput(overviewCanvas, "overview");
  bindCanvasInput(detailCanvas, "detail");

  dispatchBtn.onclick = () => {
    highlightStartedAt = win.performance.now();
    transport.sync(() => {
      transport.board.dispatchSelected();
    });
  };

  nextBtn.onclick = () => {
    highlightStartedAt = win.performance.now();
    transport.sync(() => {
      transport.board.pressKey("Tab");
    });
  };

  quietInput.onchange = () => {
    reducedMotion = quietInput.checked;
    transport.sync(() => {
      transport.board.setReducedMotion(reducedMotion);
    });
  };

  resetBtn.onclick = () => {
    stopObserve?.();
    closeOutputs();
    transport.dispose();
    lastCanvasSize.clear();
    highlightStartedAt = win.performance.now();
    transport = openBoard();
    bindTransport();
    if (!lostCanvases.size) void openOutputs().catch(console.error);
  };

  // Global keyboard shortcuts when focus is on the board stage (ArrowLeft/Right/Enter/Space).
  for (const canvas of [overviewCanvas, detailCanvas]) {
    canvas.addEventListener("keydown", (event) => {
      if (event.key === "ArrowRight" || event.key === "Tab") {
        if (event.key === "ArrowRight") event.preventDefault();
        if (event.key === "Tab") return;
        highlightStartedAt = win.performance.now();
        transport.sync(() => {
          transport.board.pressKey("Tab");
        });
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        highlightStartedAt = win.performance.now();
        transport.sync(() => {
          transport.board.pressKey(event.key);
        });
      }
    });
  }

  const ro = new ResizeObserver(() => {
    overviewPresenter.request(lastScene);
    detailPresenter.request(lastScene);
  });
  ro.observe(overviewCanvas);
  ro.observe(detailCanvas);

  win.addEventListener("pagehide", (event) => {
    if (event.persisted) return;
    ro.disconnect();
    closeOutputs();
    overviewPresenter.dispose();
    detailPresenter.dispose();
    stopObserve?.();
    transport.dispose();
  });

  bindTransport();
  await openOutputs();
  controls.disabled = false;
}

void mount(document).catch(() => {
  const status = document.getElementById("status");
  if (status) {
    status.textContent = "The departure board could not start. Reload the page to try again.";
  }
});
