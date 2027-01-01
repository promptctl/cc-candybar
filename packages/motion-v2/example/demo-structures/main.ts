import { PRESETS, type PresetId } from "./presets.js";
import {
  computeViewport,
  renderStage,
  screenToWorld,
  type PointerOverlay,
  type ToolMode,
  type ViewportTransform,
} from "./renderer.js";
import { StructuresSimulation } from "./simulation.js";

function requireElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required element #${id}`);
  return el as T;
}

const canvas = requireElement<HTMLCanvasElement>("stage-canvas");
const drawer = requireElement<HTMLElement>("control-drawer");
const drawerToggle = requireElement<HTMLButtonElement>("drawer-toggle");
const drawerBody = requireElement<HTMLElement>("drawer-body");
const presetContainer = requireElement<HTMLElement>("control-presets");
const powerInput = requireElement<HTMLInputElement>("control-power");
const powerOutput = requireElement<HTMLOutputElement>("control-power-value");
const restitutionInput = requireElement<HTMLInputElement>("control-restitution");
const restitutionOutput = requireElement<HTMLOutputElement>("control-restitution-value");
const frictionInput = requireElement<HTMLInputElement>("control-friction");
const frictionOutput = requireElement<HTMLOutputElement>("control-friction-value");
const resetBtn = requireElement<HTMLButtonElement>("control-reset");
const hintEl = requireElement<HTMLElement>("stage-hint");
const copyBtn = requireElement<HTMLButtonElement>("copy-code");
const codeBlock = requireElement<HTMLElement>("implementation-code");

const toolButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>("[data-tool]"),
);
const rateButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>("[data-rate]"),
);

let sim: StructuresSimulation | undefined;
let presetId: PresetId = "pyramid";
let toolMode: ToolMode = "launch";
let viewport: ViewportTransform = computeViewport(960, 560);

let activePointerId: number | undefined;
let hoverWorld: { readonly x: number; readonly y: number } | undefined;
let hoverBodyKey: symbol | undefined;
let dragStartWorld: { readonly x: number; readonly y: number } | undefined;
let dragCurrentWorld: { readonly x: number; readonly y: number } | undefined;
let isGrabbing = false;

const SLINGSHOT_THRESHOLD_M = 0.25;

function setDrawerOpen(open: boolean): void {
  drawer.dataset.open = String(open);
  drawerToggle.setAttribute("aria-expanded", String(open));
  drawerBody.hidden = !open;
}

// Expanded on desktop, collapsed by default on compact phone screens.
setDrawerOpen(window.innerWidth >= 768);

drawerToggle.addEventListener("click", () => {
  setDrawerOpen(drawer.dataset.open !== "true");
});

function updateHint(): void {
  if (toolMode === "launch") {
    hintEl.textContent = "Drag to slingshot · Click to fire toward target";
  } else if (toolMode === "drop") {
    hintEl.textContent = "Click above structure to drop a forged demolition weight";
  } else {
    hintEl.textContent = "Drag any block to pull, lift, or topple it";
  }
}

function setTool(next: ToolMode): void {
  toolMode = next;
  canvas.dataset.tool = next;
  canvas.dataset.grabbing = "false";
  for (const btn of toolButtons) {
    btn.setAttribute("aria-pressed", String(btn.dataset.tool === next));
  }
  if (isGrabbing) {
    sim?.endGrab();
    isGrabbing = false;
  }
  dragStartWorld = undefined;
  dragCurrentWorld = undefined;
  updateHint();
}

for (const btn of toolButtons) {
  btn.addEventListener("click", () => {
    const mode = btn.dataset.tool;
    if (mode === "launch" || mode === "drop" || mode === "grab") {
      setTool(mode);
    }
  });
}

const presetButtons: HTMLButtonElement[] = [];

function setPreset(next: PresetId): void {
  presetId = next;
  for (const btn of presetButtons) {
    btn.setAttribute("aria-pressed", String(btn.dataset.preset === next));
  }
  if (isGrabbing) {
    sim?.endGrab();
    isGrabbing = false;
    canvas.dataset.grabbing = "false";
  }
  sim?.loadPreset(next);
}

for (const preset of PRESETS) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "preset-btn";
  btn.dataset.preset = preset.id;
  btn.title = preset.subtitle;
  btn.setAttribute("aria-pressed", String(preset.id === presetId));
  btn.textContent = preset.shortName;
  btn.addEventListener("click", () => setPreset(preset.id));
  presetContainer.appendChild(btn);
  presetButtons.push(btn);
}

function setRate(rate: number): void {
  for (const btn of rateButtons) {
    const btnRate = Number(btn.dataset.rate);
    btn.setAttribute("aria-pressed", String(Math.abs(btnRate - rate) < 1e-4));
  }
  sim?.setTimeScale(rate);
}

for (const btn of rateButtons) {
  btn.addEventListener("click", () => {
    const rate = Number(btn.dataset.rate);
    if (Number.isFinite(rate) && rate > 0) setRate(rate);
  });
}

powerInput.addEventListener("input", () => {
  const val = Number(powerInput.value);
  powerOutput.textContent = `${val.toFixed(2)}×`;
  sim?.setProjectilePower(val);
});

restitutionInput.addEventListener("input", () => {
  const val = Number(restitutionInput.value);
  restitutionOutput.textContent = val.toFixed(2);
  sim?.setRestitution(val);
});

frictionInput.addEventListener("input", () => {
  const val = Number(frictionInput.value);
  frictionOutput.textContent = val.toFixed(2);
  sim?.setFriction(val);
});

resetBtn.addEventListener("click", () => {
  if (isGrabbing) {
    sim?.endGrab();
    isGrabbing = false;
    canvas.dataset.grabbing = "false";
  }
  sim?.reset();
});

copyBtn.addEventListener("click", async () => {
  const text = codeBlock.textContent ?? "";
  try {
    await navigator.clipboard.writeText(text);
    copyBtn.textContent = "Copied";
    copyBtn.dataset.copied = "true";
    window.setTimeout(() => {
      copyBtn.textContent = "Copy";
      copyBtn.dataset.copied = "false";
    }, 1800);
  } catch {
    copyBtn.textContent = "Select & Copy";
    window.setTimeout(() => {
      copyBtn.textContent = "Copy";
    }, 1800);
  }
});

window.addEventListener("keydown", (event) => {
  if (
    event.target instanceof HTMLInputElement ||
    event.target instanceof HTMLTextAreaElement ||
    event.target instanceof HTMLButtonElement
  ) {
    return;
  }
  if (event.key === "1") setPreset("pyramid");
  else if (event.key === "2") setPreset("arch");
  else if (event.key === "3") setPreset("card-house");
  else if (event.key === "4") setPreset("twin-towers");
  else if (event.key === "r" || event.key === "R") {
    sim?.reset();
  } else if (event.key === " ") {
    event.preventDefault();
    const current = sim?.timeScale ?? 1;
    setRate(current > 0.5 ? 0.25 : 1);
  }
});

function resizeCanvas(): void {
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(320, Math.round(rect.width));
  const h = Math.max(320, Math.round(rect.height));
  if (
    canvas.width !== Math.round(w * dpr) ||
    canvas.height !== Math.round(h * dpr)
  ) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  viewport = computeViewport(w, h);
}

const observer = new ResizeObserver(() => resizeCanvas());
observer.observe(canvas);
resizeCanvas();

function pointerToWorld(event: PointerEvent): { readonly x: number; readonly y: number } {
  return screenToWorld(
    viewport,
    event.clientX,
    event.clientY,
    canvas.getBoundingClientRect(),
  );
}

canvas.addEventListener("pointerdown", (event) => {
  if (!sim || (event.pointerType === "mouse" && event.button !== 0)) return;
  const pt = pointerToWorld(event);
  hoverWorld = pt;

  if (toolMode === "grab") {
    const grabbed = sim.beginGrab(pt.x, pt.y);
    if (grabbed) {
      activePointerId = event.pointerId;
      canvas.setPointerCapture(event.pointerId);
      isGrabbing = true;
      canvas.dataset.grabbing = "true";
    }
    return;
  }

  if (toolMode === "drop") {
    sim.dropHeavyBlock(pt);
    return;
  }

  // Launch mode: capture drag for slingshot pullback or quick click on release
  activePointerId = event.pointerId;
  canvas.setPointerCapture(event.pointerId);
  dragStartWorld = pt;
  dragCurrentWorld = pt;
});

canvas.addEventListener("pointermove", (event) => {
  if (!sim) return;
  const pt = pointerToWorld(event);
  hoverWorld = pt;

  if (isGrabbing && activePointerId === event.pointerId) {
    sim.moveGrab(pt.x, pt.y);
    return;
  }

  if (toolMode === "grab") {
    hoverBodyKey = sim.hitTest(pt.x, pt.y);
    return;
  }

  if (toolMode === "launch" && activePointerId === event.pointerId && dragStartWorld) {
    dragCurrentWorld = pt;
  }
});

function finishPointer(event: PointerEvent): void {
  if (activePointerId !== event.pointerId) return;
  if (canvas.hasPointerCapture(event.pointerId)) {
    canvas.releasePointerCapture(event.pointerId);
  }
  activePointerId = undefined;

  if (isGrabbing) {
    sim?.endGrab();
    isGrabbing = false;
    canvas.dataset.grabbing = "false";
    return;
  }

  if (toolMode === "launch" && sim && dragStartWorld && dragCurrentWorld) {
    const pullDist = Math.hypot(
      dragStartWorld.x - dragCurrentWorld.x,
      dragStartWorld.y - dragCurrentWorld.y,
    );
    if (pullDist >= SLINGSHOT_THRESHOLD_M) {
      const shot = sim.computeSlingshotLaunch(dragStartWorld, dragCurrentWorld);
      sim.launchSphere(shot.origin, shot.velocity);
    } else {
      const shot = sim.computeQuickLaunch(dragCurrentWorld.x, dragCurrentWorld.y);
      sim.launchSphere(shot.origin, shot.velocity);
    }
  }

  dragStartWorld = undefined;
  dragCurrentWorld = undefined;
}

canvas.addEventListener("pointerup", finishPointer);
canvas.addEventListener("pointercancel", finishPointer);
canvas.addEventListener("pointerleave", () => {
  if (activePointerId === undefined) {
    hoverWorld = undefined;
    hoverBodyKey = undefined;
  }
});

updateHint();
setTool("launch");

const rawCtx = canvas.getContext("2d");
if (!rawCtx) throw new Error("2D canvas context unavailable");
const ctx: CanvasRenderingContext2D = rawCtx;

async function boot(): Promise<void> {
  sim = await StructuresSimulation.create();
  sim.setProjectilePower(Number(powerInput.value));
  sim.setRestitution(Number(restitutionInput.value));
  sim.setFriction(Number(frictionInput.value));
  sim.setTimeScale(1);

  let lastTime = performance.now();

  const frame = (now: number) => {
    const dt = now - lastTime;
    lastTime = now;

    if (sim) {
      sim.step(dt);

      let trajectory: ReadonlyArray<{ readonly x: number; readonly y: number }> = [];
      let launchOrigin: { readonly x: number; readonly y: number } | undefined;
      let launchSpeed = 0;

      const isSlingshotDrag =
        toolMode === "launch" &&
        activePointerId !== undefined &&
        dragStartWorld !== undefined &&
        dragCurrentWorld !== undefined &&
        Math.hypot(
          dragStartWorld.x - dragCurrentWorld.x,
          dragStartWorld.y - dragCurrentWorld.y,
        ) >= SLINGSHOT_THRESHOLD_M;

      if (isSlingshotDrag && dragStartWorld && dragCurrentWorld) {
        const shot = sim.computeSlingshotLaunch(dragStartWorld, dragCurrentWorld);
        launchOrigin = shot.origin;
        launchSpeed = Math.hypot(shot.velocity.x, shot.velocity.y);
        trajectory = sim.predictTrajectory(shot.origin, shot.velocity, 28, 1.15);
      } else if (toolMode === "launch" && hoverWorld && activePointerId === undefined) {
        const shot = sim.computeQuickLaunch(hoverWorld.x, hoverWorld.y);
        launchOrigin = shot.origin;
        launchSpeed = Math.hypot(shot.velocity.x, shot.velocity.y);
        trajectory = sim.predictTrajectory(shot.origin, shot.velocity, 20, 0.72);
      }

      if (toolMode === "grab" && hoverWorld && !isGrabbing) {
        hoverBodyKey = sim.hitTest(hoverWorld.x, hoverWorld.y);
      }

      const dpr = canvas.width / viewport.width;
      ctx.save();
      ctx.scale(dpr, dpr);

      const overlay: PointerOverlay = {
        mode: toolMode,
        hoverWorld,
        hoverBodyKey,
        dragging: isSlingshotDrag,
        dragStartWorld,
        dragCurrentWorld,
        trajectory,
        launchOrigin,
        launchSpeed,
      };

      renderStage(ctx, viewport, sim.snapshot(), overlay, now / 1000);
      ctx.restore();
    }

    requestAnimationFrame(frame);
  };

  requestAnimationFrame(frame);
}

void boot();
