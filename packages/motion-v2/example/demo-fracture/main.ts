import {
  MATERIALS,
  getMaterialLook,
  type MaterialId,
} from "./materials.js";
import {
  computeViewport,
  renderStage,
  screenToWorld,
  type PointerOverlay,
  type ToolMode,
  type ViewportTransform,
} from "./renderer.js";
import {
  FractureSimulation,
  type SlicePreviewSegment,
} from "./simulation.js";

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
const energyInput = mustGet<HTMLInputElement>("control-energy");
const energyValue = mustGet<HTMLOutputElement>("control-energy-value");
const gravityInput = mustGet<HTMLInputElement>("control-gravity");
const gravityValue = mustGet<HTMLOutputElement>("control-gravity-value");
const resetBtn = mustGet<HTMLButtonElement>("control-reset");
const materialGrid = mustGet<HTMLDivElement>("control-materials");
const copyBtn = mustGet<HTMLButtonElement>("copy-code");
const codeBlock = mustGet<HTMLElement>("implementation-code");

const toolButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>("[data-tool]"),
);
const rateButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>("[data-rate]"),
);

let toolMode: ToolMode = "strike";
let impactEnergy = 1.0;
let materialId: MaterialId = "obsidian";
let viewport: ViewportTransform = computeViewport(960, 540);
let sim: FractureSimulation | undefined;

let hoverWorld: { x: number; y: number } | undefined;
let hoverHitsPlate = false;
let activePointerId: number | undefined;
let dragStartWorld: { x: number; y: number } | undefined;
let dragCurrentWorld: { x: number; y: number } | undefined;
let sliceSegments: SlicePreviewSegment[] = [];

function setDrawerOpen(open: boolean): void {
  drawer.dataset.open = open ? "true" : "false";
  drawerToggle.setAttribute("aria-expanded", open ? "true" : "false");
  drawerBody.hidden = !open;
}

// Default expanded on desktop, collapsed on compact mobile screens so the
// stage canvas stays completely open for immediate touch interaction.
setDrawerOpen(window.innerWidth >= 768);

drawerToggle.addEventListener("click", () => {
  setDrawerOpen(drawer.dataset.open !== "true");
});

function updateHint(): void {
  stageHint.textContent =
    toolMode === "strike"
      ? "Click or tap plate to shatter · Click shards to fracture further"
      : "Drag across plate or shards to laser-slice along your stroke";
}

function setTool(next: ToolMode): void {
  toolMode = next;
  dragStartWorld = undefined;
  dragCurrentWorld = undefined;
  sliceSegments = [];
  canvas.dataset.tool = next;
  for (const btn of toolButtons) {
    btn.setAttribute("aria-pressed", btn.dataset.tool === next ? "true" : "false");
  }
  updateHint();
}

for (const btn of toolButtons) {
  btn.addEventListener("click", () => {
    const mode = btn.dataset.tool === "slice" ? "slice" : "strike";
    setTool(mode);
  });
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

energyInput.addEventListener("input", () => {
  impactEnergy = Number(energyInput.value);
  energyValue.textContent = `${impactEnergy.toFixed(2)}×`;
});

gravityInput.addEventListener("input", () => {
  const g = Number(gravityInput.value);
  gravityValue.textContent = `${g.toFixed(1)} m/s²`;
  sim?.setGravity(g);
});

resetBtn.addEventListener("click", () => {
  dragStartWorld = undefined;
  dragCurrentWorld = undefined;
  sliceSegments = [];
  sim?.reset();
});

// Build material preset buttons from the single MATERIALS table.
const materialButtons: HTMLButtonElement[] = [];
for (const mat of MATERIALS) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "mat-chip";
  btn.dataset.material = mat.id;
  btn.setAttribute("aria-pressed", mat.id === materialId ? "true" : "false");
  btn.innerHTML = `<span class="mat-swatch" style="background:${mat.swatch}"></span><span>${mat.label}</span>`;
  btn.addEventListener("click", () => {
    materialId = mat.id;
    sim?.setMaterial(mat.id);
    for (const item of materialButtons) {
      item.setAttribute(
        "aria-pressed",
        item.dataset.material === mat.id ? "true" : "false",
      );
    }
  });
  materialGrid.appendChild(btn);
  materialButtons.push(btn);
}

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
  if (event.key === "1") setTool("strike");
  else if (event.key === "2") setTool("slice");
  else if (event.key === "r" || event.key === "R") {
    sim?.reset();
  } else if (event.key === " ") {
    event.preventDefault();
    const current = sim?.timeScale ?? 1;
    setRate(current > 0.3 ? 0.08 : 1);
  }
});

function resizeCanvas(): void {
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(320, Math.round(rect.width));
  const h = Math.max(320, Math.round(rect.height));
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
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
  const pt = pointerToWorld(event);
  hoverWorld = pt;

  if (toolMode === "strike") {
    sim.strikeAt(pt.x, pt.y, impactEnergy);
    hoverHitsPlate = sim.hitTest(pt.x, pt.y) !== undefined;
    return;
  }

  activePointerId = event.pointerId;
  canvas.setPointerCapture(event.pointerId);
  dragStartWorld = pt;
  dragCurrentWorld = pt;
  sliceSegments = [];
});

canvas.addEventListener("pointermove", (event) => {
  if (!sim) return;
  const pt = pointerToWorld(event);
  hoverWorld = pt;

  if (toolMode === "strike") {
    hoverHitsPlate = sim.hitTest(pt.x, pt.y) !== undefined;
    return;
  }

  if (activePointerId === event.pointerId && dragStartWorld) {
    dragCurrentWorld = pt;
    sliceSegments = sim.previewSlice(dragStartWorld, dragCurrentWorld);
  }
});

function finishSlice(event: PointerEvent): void {
  if (activePointerId !== event.pointerId) return;
  if (canvas.hasPointerCapture(event.pointerId)) {
    canvas.releasePointerCapture(event.pointerId);
  }
  activePointerId = undefined;

  if (sim && dragStartWorld && dragCurrentWorld) {
    sim.sliceAlong(dragStartWorld, dragCurrentWorld, impactEnergy);
  }
  dragStartWorld = undefined;
  dragCurrentWorld = undefined;
  sliceSegments = [];
}

canvas.addEventListener("pointerup", finishSlice);
canvas.addEventListener("pointercancel", finishSlice);
canvas.addEventListener("pointerleave", () => {
  if (activePointerId === undefined) {
    hoverWorld = undefined;
    hoverHitsPlate = false;
  }
});

updateHint();
setTool("strike");

const rawCtx = canvas.getContext("2d");
if (!rawCtx) throw new Error("2D canvas context unavailable");
const ctx: CanvasRenderingContext2D = rawCtx;

async function boot(): Promise<void> {
  sim = await FractureSimulation.create();
  sim.setMaterial(materialId);
  sim.setGravity(Number(gravityInput.value));
  sim.setTimeScale(1);

  let lastTime = performance.now();

  const frame = (now: number) => {
    const dt = now - lastTime;
    lastTime = now;

    if (sim) {
      sim.step(dt);
      if (toolMode === "slice" && dragStartWorld && dragCurrentWorld) {
        sliceSegments = sim.previewSlice(dragStartWorld, dragCurrentWorld);
      } else if (toolMode === "strike" && hoverWorld) {
        hoverHitsPlate = sim.hitTest(hoverWorld.x, hoverWorld.y) !== undefined;
      }

      const dpr = canvas.width / viewport.width;
      ctx.save();
      ctx.scale(dpr, dpr);
      const overlay: PointerOverlay = {
        mode: toolMode,
        hoverWorld,
        hoverHitsPlate,
        dragStartWorld,
        dragCurrentWorld,
        sliceSegments,
      };
      renderStage(
        ctx,
        viewport,
        sim.snapshot(),
        getMaterialLook(materialId),
        overlay,
        now / 1000,
      );
      ctx.restore();
    }

    requestAnimationFrame(frame);
  };

  requestAnimationFrame(frame);
}

void boot();
