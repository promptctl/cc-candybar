import { PRESETS, getPreset, type PresetId } from "./shapes.js";
import {
  computeViewport,
  renderStage,
  screenToWorld,
  type PointerOverlay,
  type ViewportTransform,
} from "./renderer.js";
import { TumblerSimulation } from "./simulation.js";

function mustGet<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

const canvas = mustGet<HTMLCanvasElement>("stage-canvas");
const stageHint = mustGet<HTMLDivElement>("stage-hint");
const drawer = mustGet<HTMLElement>("control-drawer");
const drawerToggle = mustGet<HTMLButtonElement>("drawer-toggle");
const drawerBody = mustGet<HTMLDivElement>("drawer-body");
const presetGrid = mustGet<HTMLDivElement>("control-presets");
const speedGroup = mustGet<HTMLDivElement>("control-speed-group");
const speedInput = mustGet<HTMLInputElement>("control-speed");
const speedValue = mustGet<HTMLOutputElement>("control-speed-value");
const restitutionInput = mustGet<HTMLInputElement>("control-restitution");
const restitutionValue = mustGet<HTMLOutputElement>("control-restitution-value");
const gravityInput = mustGet<HTMLInputElement>("control-gravity");
const gravityValue = mustGet<HTMLOutputElement>("control-gravity-value");
const dropBatchBtn = mustGet<HTMLButtonElement>("control-drop");
const resetBtn = mustGet<HTMLButtonElement>("control-reset");
const copyBtn = mustGet<HTMLButtonElement>("copy-code");
const codeBlock = mustGet<HTMLElement>("implementation-code");

const rateButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>("[data-rate]"),
);

let viewport: ViewportTransform = computeViewport(960, 540);
let sim: TumblerSimulation | undefined;

let hoverWorld: { x: number; y: number } | undefined;
let activePointerId: number | undefined;
let downScreen: { x: number; y: number } | undefined;
let lastWorld: { x: number; y: number } | undefined;
let lastMoveTimeMs = 0;
let stirring = false;
let stirVel = { x: 0, y: 0 };

function setDrawerOpen(open: boolean): void {
  drawer.dataset.open = open ? "true" : "false";
  drawerToggle.setAttribute("aria-expanded", open ? "true" : "false");
  drawerBody.hidden = !open;
}

// Expanded on desktop, collapsed on phone so the stage canvas stays wide open.
setDrawerOpen(window.innerWidth >= 768);

drawerToggle.addEventListener("click", () => {
  setDrawerOpen(drawer.dataset.open !== "true");
});

function formatSpeed(radPerSec: number): string {
  const sign = radPerSec > 0.005 ? "+" : "";
  return `${sign}${radPerSec.toFixed(2)} rad/s`;
}

function syncControlsFromSim(presetId: PresetId): void {
  const spec = getPreset(presetId);
  stageHint.textContent = spec.hint;
  speedGroup.dataset.inactive = spec.usesMotor ? "false" : "true";

  for (const btn of presetButtons) {
    btn.setAttribute(
      "aria-pressed",
      btn.dataset.preset === presetId ? "true" : "false",
    );
  }

  const speed = sim?.motorSpeed ?? spec.defaultSpeed;
  const restitution = sim?.restitution ?? spec.defaultRestitution;
  const gravity = sim?.gravity ?? spec.defaultGravity;

  speedInput.value = speed.toFixed(2);
  speedValue.textContent = formatSpeed(speed);
  restitutionInput.value = restitution.toFixed(2);
  restitutionValue.textContent = restitution.toFixed(2);
  gravityInput.value = gravity.toFixed(1);
  gravityValue.textContent = `${gravity.toFixed(1)} m/s²`;
}

const presetButtons: HTMLButtonElement[] = [];
for (const preset of PRESETS) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "preset-chip";
  btn.dataset.preset = preset.id;
  btn.title = preset.label;
  btn.textContent = preset.shortLabel;
  btn.setAttribute("aria-pressed", preset.id === "tumbler" ? "true" : "false");
  btn.addEventListener("click", () => {
    sim?.setPreset(preset.id);
    syncControlsFromSim(preset.id);
  });
  presetGrid.appendChild(btn);
  presetButtons.push(btn);
}

function setRate(rate: number): void {
  sim?.setTimeScale(rate);
  for (const btn of rateButtons) {
    const btnRate = Number(btn.dataset.rate);
    btn.setAttribute(
      "aria-pressed",
      Math.abs(btnRate - rate) < 1e-4 ? "true" : "false",
    );
  }
}

for (const btn of rateButtons) {
  btn.addEventListener("click", () => {
    const rate = Number(btn.dataset.rate);
    if (Number.isFinite(rate) && rate > 0) setRate(rate);
  });
}

speedInput.addEventListener("input", () => {
  const speed = Number(speedInput.value);
  speedValue.textContent = formatSpeed(speed);
  sim?.setMotorSpeed(speed);
});

restitutionInput.addEventListener("input", () => {
  const e = Number(restitutionInput.value);
  restitutionValue.textContent = e.toFixed(2);
  sim?.setRestitution(e);
});

gravityInput.addEventListener("input", () => {
  const g = Number(gravityInput.value);
  gravityValue.textContent = `${g.toFixed(1)} m/s²`;
  sim?.setGravity(g);
});

dropBatchBtn.addEventListener("click", () => {
  sim?.dropBatch();
});

resetBtn.addEventListener("click", () => {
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
  if (event.key === "1") {
    sim?.setPreset("tumbler");
    syncControlsFromSim("tumbler");
  } else if (event.key === "2") {
    sim?.setPreset("spinners");
    syncControlsFromSim("spinners");
  } else if (event.key === "3") {
    sim?.setPreset("restitution");
    syncControlsFromSim("restitution");
  } else if (event.key === "4") {
    sim?.setPreset("pachinko");
    syncControlsFromSim("pachinko");
  } else if (event.key === "b" || event.key === "B") {
    sim?.dropBatch();
  } else if (event.key === "r" || event.key === "R") {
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

function pointerToWorld(event: PointerEvent): { x: number; y: number } {
  return screenToWorld(
    viewport,
    event.clientX,
    event.clientY,
    canvas.getBoundingClientRect(),
  );
}

canvas.addEventListener("pointerdown", (event) => {
  if (!sim || (event.pointerType === "mouse" && event.button !== 0)) return;
  activePointerId = event.pointerId;
  canvas.setPointerCapture(event.pointerId);
  downScreen = { x: event.clientX, y: event.clientY };
  const pt = pointerToWorld(event);
  hoverWorld = pt;
  lastWorld = pt;
  lastMoveTimeMs = performance.now();
  stirring = false;
  stirVel = { x: 0, y: 0 };
});

canvas.addEventListener("pointermove", (event) => {
  const pt = pointerToWorld(event);
  hoverWorld = pt;

  if (!sim || activePointerId !== event.pointerId || !downScreen || !lastWorld) {
    return;
  }

  const distPx = Math.hypot(
    event.clientX - downScreen.x,
    event.clientY - downScreen.y,
  );
  if (!stirring && distPx >= 9) {
    stirring = true;
    canvas.dataset.stirring = "true";
  }

  if (stirring) {
    const now = performance.now();
    const dtSec = Math.max(0.008, (now - lastMoveTimeMs) / 1000);
    const vx = (pt.x - lastWorld.x) / dtSec;
    const vy = (pt.y - lastWorld.y) / dtSec;
    stirVel = { x: vx, y: vy };
    sim.queueStir(pt.x, pt.y, vx, vy);
    lastWorld = pt;
    lastMoveTimeMs = now;
  }
});

function finishPointer(event: PointerEvent): void {
  if (activePointerId !== event.pointerId) return;
  if (canvas.hasPointerCapture(event.pointerId)) {
    canvas.releasePointerCapture(event.pointerId);
  }
  const pt = pointerToWorld(event);
  if (sim && !stirring) {
    sim.spawnAt(pt.x, pt.y);
  }
  activePointerId = undefined;
  downScreen = undefined;
  lastWorld = undefined;
  stirring = false;
  stirVel = { x: 0, y: 0 };
  canvas.dataset.stirring = "false";
}

canvas.addEventListener("pointerup", finishPointer);
canvas.addEventListener("pointercancel", finishPointer);
canvas.addEventListener("pointerleave", () => {
  if (activePointerId === undefined) {
    hoverWorld = undefined;
  }
});

syncControlsFromSim("tumbler");

const rawCtx = canvas.getContext("2d");
if (!rawCtx) throw new Error("2D canvas context unavailable");
const ctx: CanvasRenderingContext2D = rawCtx;

async function boot(): Promise<void> {
  sim = await TumblerSimulation.create();
  syncControlsFromSim(sim.preset);
  setRate(1);

  let lastTime = performance.now();

  const frame = (now: number) => {
    const dt = now - lastTime;
    lastTime = now;

    if (sim) {
      if (stirring && lastWorld) {
        // Keep gentle swirl active while holding the stir pointer inside the pile.
        sim.queueStir(
          lastWorld.x,
          lastWorld.y,
          stirVel.x * 0.25,
          stirVel.y * 0.25,
        );
        stirVel = { x: stirVel.x * 0.82, y: stirVel.y * 0.82 };
      }

      sim.step(dt);

      const dpr = canvas.width / viewport.width;
      ctx.save();
      ctx.scale(dpr, dpr);
      const overlay: PointerOverlay = {
        hoverWorld,
        stirring,
        stirWorld: stirring ? lastWorld : undefined,
        stirVel,
      };
      renderStage(ctx, viewport, sim.snapshot(), overlay, now / 1000);
      ctx.restore();
    }

    requestAnimationFrame(frame);
  };

  requestAnimationFrame(frame);
}

void boot();
