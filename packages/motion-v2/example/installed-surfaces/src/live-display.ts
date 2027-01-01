import {
  displayDevice,
  presenter,
  type Quantity,
} from "@promptctl/candymotion";
import { loadRapier } from "@promptctl/candymotion/rapier";
import {
  createFoundryBoard,
  type CameraName,
  type FoundryScene,
} from "./board.js";
import { drawScene } from "./canvas-scene.js";
import { liveFoundry } from "./live.js";
import { routeControls } from "./route-controls.js";
import { bindCanvasPointers, displayedPoint, pointerChoices } from "./canvas-input.js";

const px = (value: number): Quantity<"px"> => ({ unit: "px", value });

function byId<T extends HTMLElement>(doc: Document, id: string): T {
  return doc.getElementById(id) as T;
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
    const focal = camera === "overview" ? Math.min(w * 0.86, h * 1.45) : Math.min(w * 2.6, h * 4.1);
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
  const device = displayDevice(() => undefined,
    (error) => console.error("Foundry display cleanup failed", error));
  const surfaceLoss: Partial<Record<CameraName, (cause: unknown) => void>> = {};
  const openOutput = (camera: CameraName, onLoss: (lose: (cause: unknown) => void) => void) =>
    device.open(() => transport.board.replaceOutput(camera), (_device, resources) => {
      onLoss(resources.lose);
      return undefined;
    });
  type Output = Awaited<ReturnType<typeof openOutput>>;
  let outputs: Partial<Record<CameraName, Output>> = {};
  const outputEpoch: Record<CameraName, number> = { overview: 0, detail: 0 };
  const lostCanvases = new Set<CameraName>();

  function closeOutput(camera: CameraName) {
    outputEpoch[camera]++;
    outputs[camera]?.dispose();
    delete outputs[camera];
    delete surfaceLoss[camera];
  }
  function closeOutputs() {
    closeOutput("overview");
    closeOutput("detail");
  }
  async function reopenOutput(camera: CameraName) {
    const epoch = ++outputEpoch[camera];
    const output = await openOutput(camera, (lose) => {
      if (epoch === outputEpoch[camera]) surfaceLoss[camera] = lose;
    });
    if (epoch !== outputEpoch[camera] || lostCanvases.has(camera)) {
      output.dispose();
      return;
    }
    outputs[camera] = output;
    // A backend can retire a surface during submit without rejecting present.
    // Never let a late notification retire a replacement opened in the meantime.
    void output.ended.then((end) => {
      if (outputs[camera] !== output) return;
      closeOutput(camera);
      if (end.kind !== "disposed") console.error("Foundry surface ended", end.cause);
    });
    (camera === "overview" ? overviewPresenter : detailPresenter).request(transport.read());
  }
  async function openOutputs() {
    await Promise.all([reopenOutput("overview"), reopenOutput("detail")]);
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
        drawScene(canvas, camera, scene, fade.opacity, picture);
        report.displayed();
        return { lastUse: undefined };
      },
    })).catch((error) => {
      if (outputs[camera] !== output) return;
      console.error("Foundry paint failed", error);
      surfaceLoss[camera]?.(error);
      closeOutput(camera);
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
      surfaceLoss[camera]?.(Error("Canvas context lost"));
      closeOutput(camera);
    });
    canvas.addEventListener("contextrestored", () => {
      lostCanvases.delete(camera);
      void reopenOutput(camera).catch(console.error);
    });
  }

  const updateRoutes = routeControls(queueList, (routeId) => {
    highlightStartedAt = win.performance.now();
    transport.sync(() => { transport.board.selectRoute(routeId); });
  });

  // [LAW:locality-or-seam] A swing changes the canvases. Only a new command
  // selection or dispatch changes the controls and their live announcement.
  let shown: FoundryScene | undefined;
  function renderControls(scene: FoundryScene) {
    const previous = shown;
    const selected = scene.carriers.find((c) => c.routeId === scene.selectedRouteId);
    const canDispatch = Boolean(selected && selected.status === "waiting" && selected.available);

    const newLedger = previous?.trayCount !== scene.trayCount;
    if (!newLedger &&
        previous.selectedRouteId === scene.selectedRouteId &&
        dispatchBtn.disabled === !canDispatch) return;
    shown = scene;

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
      statusEl.textContent = "All routes sent. Reset the board to try another order.";
    } else if (selected) {
      const latest = scene.ledger.at(-1);
      statusEl.textContent = latest
        ? `Dispatched ${latest.key} · ${latest.destination} into ${latest.bay}. Ready to send ${selected.badge} · ${selected.destination}.`
        : `Ready on ${selected.badge} · ${selected.destination}. Tap the selected tag again or press Dispatch.`;
    }

    updateRoutes(scene.carriers);

    if (!newLedger) return;
    trayEmpty.hidden = scene.ledger.length > 0;
    // A reset clears the log. Each new release stamps one more ticket.
    if (!scene.ledger.length) trayList.replaceChildren();
    for (const entry of scene.ledger.slice(trayList.childElementCount)) {
      const li = doc.createElement("li");
      li.dataset.routeId = entry.routeId;
      li.textContent = `#${entry.sequence} ${entry.key} · ${entry.destination} (${entry.bay})`;
      trayList.append(li);
    }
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
        const selected = transport.read().selectedRouteId;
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
    for (const camera of ["overview", "detail"] as const) {
      if (!lostCanvases.has(camera)) void reopenOutput(camera).catch(console.error);
    }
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
    const scene = transport.read();
    overviewPresenter.request(scene);
    detailPresenter.request(scene);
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
