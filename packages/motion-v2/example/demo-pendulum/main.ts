import {
  PRESETS,
  getPresetConfig,
  type PresetId,
} from "./presets.js";
import {
  computeViewport,
  renderStage,
  screenToWorld,
  type ViewportTransform,
} from "./renderer.js";
import { PendulumSimulation } from "./simulation.js";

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
const lengthLabel = mustGet<HTMLSpanElement>("control-length-label");
const lengthInput = mustGet<HTMLInputElement>("control-length");
const lengthValue = mustGet<HTMLOutputElement>("control-length-value");
const dampingInput = mustGet<HTMLInputElement>("control-damping");
const dampingValue = mustGet<HTMLOutputElement>("control-damping-value");
const gravityInput = mustGet<HTMLInputElement>("control-gravity");
const gravityValue = mustGet<HTMLOutputElement>("control-gravity-value");
const trailsToggle = mustGet<HTMLButtonElement>("control-trails");
const resetBtn = mustGet<HTMLButtonElement>("control-reset");
const copyBtn = mustGet<HTMLButtonElement>("copy-code");
const codeBlock = mustGet<HTMLElement>("implementation-code");

const rateButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>("[data-rate]"),
);

let sim: PendulumSimulation | undefined;
let viewport: ViewportTransform = computeViewport(960, 540, true);
let activePointerId: number | undefined;
let drawerOpen = window.innerWidth >= 768;

function setDrawerOpen(open: boolean): void {
  drawerOpen = open;
  drawer.dataset.open = open ? "true" : "false";
  drawerToggle.setAttribute("aria-expanded", open ? "true" : "false");
  drawerBody.hidden = !open;
  resizeCanvas();
}

drawerToggle.addEventListener("click", () => {
  setDrawerOpen(!drawerOpen);
});

const presetButtons: HTMLButtonElement[] = [];

function syncPresetControls(presetId: PresetId): void {
  const cfg = getPresetConfig(presetId);
  stageHint.textContent = cfg.hint;

  lengthLabel.textContent = cfg.lengthControl.label;
  lengthInput.min = String(cfg.lengthControl.min);
  lengthInput.max = String(cfg.lengthControl.max);
  lengthInput.step = String(cfg.lengthControl.step);
  const currentVal = sim ? sim.lengthParam : cfg.lengthControl.defaultValue;
  lengthInput.value = String(currentVal);
  lengthValue.textContent = cfg.lengthControl.format(currentVal);

  for (const btn of presetButtons) {
    btn.setAttribute(
      "aria-pressed",
      btn.dataset.preset === presetId ? "true" : "false",
    );
  }
  resizeCanvas();
}

for (const preset of PRESETS) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "preset-chip";
  btn.dataset.preset = preset.id;
  btn.setAttribute(
    "aria-pressed",
    preset.id === "multi-pendulum" ? "true" : "false",
  );
  btn.innerHTML = `<span class="preset-swatch" style="background:${preset.swatch}"></span><span>${preset.label}</span>`;
  btn.addEventListener("click", () => {
    sim?.setPreset(preset.id);
    syncPresetControls(preset.id);
  });
  presetGrid.appendChild(btn);
  presetButtons.push(btn);
}

lengthInput.addEventListener("input", () => {
  const value = Number(lengthInput.value);
  if (!Number.isFinite(value)) return;
  sim?.setLengthParam(value);
  const cfg = getPresetConfig(sim?.preset ?? "multi-pendulum");
  lengthValue.textContent = cfg.lengthControl.format(value);
});

dampingInput.addEventListener("input", () => {
  const value = Number(dampingInput.value);
  if (!Number.isFinite(value)) return;
  dampingValue.textContent = value.toFixed(2);
  sim?.setDamping(value);
});

gravityInput.addEventListener("input", () => {
  const value = Number(gravityInput.value);
  if (!Number.isFinite(value)) return;
  gravityValue.textContent = `${value.toFixed(1)} m/s²`;
  sim?.setGravity(value);
});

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

function setTrails(enabled: boolean): void {
  sim?.setTrailsEnabled(enabled);
  trailsToggle.setAttribute("aria-pressed", enabled ? "true" : "false");
  trailsToggle.textContent = enabled ? "On" : "Off";
}

trailsToggle.addEventListener("click", () => {
  const currentlyOn = trailsToggle.getAttribute("aria-pressed") === "true";
  setTrails(!currentlyOn);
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
  const presetByKey: Record<string, PresetId> = {
    "1": "multi-pendulum",
    "2": "suspension-bridge",
    "3": "ball-and-chain",
    "4": "double-pendulum",
  };
  const chosenPreset = presetByKey[event.key];
  if (chosenPreset) {
    sim?.setPreset(chosenPreset);
    syncPresetControls(chosenPreset);
  } else if (event.key === "r" || event.key === "R") {
    sim?.reset();
  } else if (event.key === "t" || event.key === "T") {
    const currentlyOn = trailsToggle.getAttribute("aria-pressed") === "true";
    setTrails(!currentlyOn);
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
  viewport = computeViewport(w, h, drawerOpen, sim?.preset ?? "multi-pendulum");
}

const observer = new ResizeObserver(() => resizeCanvas());
observer.observe(canvas);
setDrawerOpen(drawerOpen);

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
  const pt = pointerToWorld(event);
  const grabbed = sim.beginPointer(pt.x, pt.y);
  if (grabbed) {
    activePointerId = event.pointerId;
    canvas.setPointerCapture(event.pointerId);
    canvas.dataset.grabbing = "true";
  } else {
    sim.dropSphereAt(pt.x, pt.y);
  }
});

canvas.addEventListener("pointermove", (event) => {
  if (!sim) return;
  const pt = pointerToWorld(event);
  if (activePointerId === event.pointerId) {
    sim.movePointer(pt.x, pt.y);
  } else if (activePointerId === undefined) {
    sim.setHoverWorld(pt.x, pt.y);
  }
});

function releasePointer(event: PointerEvent): void {
  if (activePointerId !== event.pointerId) return;
  if (canvas.hasPointerCapture(event.pointerId)) {
    canvas.releasePointerCapture(event.pointerId);
  }
  activePointerId = undefined;
  canvas.dataset.grabbing = "false";
  sim?.endPointer();
}

canvas.addEventListener("pointerup", releasePointer);
canvas.addEventListener("pointercancel", releasePointer);
canvas.addEventListener("pointerleave", () => {
  if (activePointerId === undefined) {
    sim?.setHoverWorld(undefined, undefined);
  }
});

const rawCtx = canvas.getContext("2d");
if (!rawCtx) throw new Error("2D canvas context unavailable");
const ctx: CanvasRenderingContext2D = rawCtx;

async function boot(): Promise<void> {
  sim = await PendulumSimulation.create();
  sim.setDamping(Number(dampingInput.value));
  sim.setGravity(Number(gravityInput.value));
  sim.setTimeScale(1);
  sim.setTrailsEnabled(true);
  syncPresetControls(sim.preset);

  let lastTime = performance.now();

  const frame = (now: number) => {
    const dt = now - lastTime;
    lastTime = now;

    if (sim) {
      sim.step(dt);
      const dpr = canvas.width / viewport.width;
      ctx.save();
      ctx.scale(dpr, dpr);
      renderStage(ctx, viewport, sim.snapshot());
      ctx.restore();
    }

    requestAnimationFrame(frame);
  };

  requestAnimationFrame(frame);
}

void boot();
