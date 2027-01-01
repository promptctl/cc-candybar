import {
  createDefaultParams,
  PEDESTALS,
  probePoint,
  PROFILES,
  ROOM,
  solvePhotometrics,
  type BaffleMode,
  type PhotometricFieldSolution,
  type ProbeReading,
  type ProfileId,
  type SceneParams,
} from "./photometrics.js";
import {
  canvasToWorld,
  computeViewport,
  GalleryRenderer,
  hitTestPedestal,
  hitTestTarget,
  type DragTarget,
  type StageViewport,
} from "./renderer.js";

function requireEl<T extends Element>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`Missing required element: ${selector}`);
  return el;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function main(): void {
  const canvas = requireEl<HTMLCanvasElement>("#gallery-stage");
  const stageShell = requireEl<HTMLElement>(".stage-shell");
  const drawer = requireEl<HTMLElement>("#controls-drawer");
  const drawerToggle = requireEl<HTMLButtonElement>("#drawer-toggle");
  const profileSelect = requireEl<HTMLSelectElement>("#profile-select");
  const coneSlider = requireEl<HTMLInputElement>("#cone-slider");
  const coneValue = requireEl<HTMLElement>("#cone-value");
  const kelvinSlider = requireEl<HTMLInputElement>("#kelvin-slider");
  const kelvinValue = requireEl<HTMLElement>("#kelvin-value");
  const webToggle = requireEl<HTMLInputElement>("#web-toggle");
  const resetBtn = requireEl<HTMLButtonElement>("#reset-scene");
  const readoutEl = requireEl<HTMLElement>("#telemetry-readout");
  const copyBtn = requireEl<HTMLButtonElement>("#copy-code");
  const codeBlock = requireEl<HTMLElement>("#implementation-code");
  const baffleButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>("[data-baffle-mode]"),
  );

  const rawCtx = canvas.getContext("2d");
  if (!rawCtx) throw new Error("2D canvas context unavailable");
  const ctx: CanvasRenderingContext2D = rawCtx;

  const renderer = new GalleryRenderer();
  let params: SceneParams = createDefaultParams();
  let solution: PhotometricFieldSolution = solvePhotometrics(params);
  let viewport: StageViewport = computeViewport(canvas.clientWidth || 960, canvas.clientHeight || 560);

  let activeDrag: {
    readonly pointerId: number;
    readonly target: DragTarget;
    readonly offsetX: number;
    readonly offsetY: number;
    moved: boolean;
  } | null = null;
  let hoverTarget: DragTarget | null = null;
  let hoveredPedestalId: string | null = null;
  let lastProbe: ProbeReading | null = null;

  let needsSolve = false;
  let rafId = 0;

  // Auto-collapse drawer on narrow mobile screens so the gallery canvas stays unobstructed
  const setDrawerCollapsed = (collapsed: boolean) => {
    drawer.classList.toggle("is-collapsed", collapsed);
    drawerToggle.setAttribute("aria-expanded", String(!collapsed));
  };
  setDrawerCollapsed(window.innerWidth < 760);

  drawerToggle.addEventListener("click", () => {
    setDrawerCollapsed(!drawer.classList.contains("is-collapsed"));
  });

  function syncControls(): void {
    profileSelect.value = params.profile;
    coneSlider.value = String(Math.round(params.coneHalfDeg));
    coneValue.textContent = `±${Math.round(params.coneHalfDeg)}°`;
    kelvinSlider.value = String(Math.round(params.kelvin));
    kelvinValue.textContent = `${Math.round(params.kelvin)} K`;
    webToggle.checked = params.showWeb;
    for (const btn of baffleButtons) {
      const active = btn.dataset.baffleMode === params.baffle.mode;
      btn.setAttribute("aria-pressed", String(active));
    }
  }

  function updateReadout(): void {
    const selectedId = params.selectedPedestalId ?? hoveredPedestalId;
    if (selectedId) {
      const spec = PEDESTALS.find((p) => p.id === selectedId);
      const lit = solution.pedestals.get(selectedId);
      if (spec && lit) {
        const refl = Math.round(lit.reflectance * 100);
        readoutEl.textContent = `${spec.title} · ${lit.totalWm2.toFixed(1)} W/m² · ${refl}% Fresnel`;
        return;
      }
    }
    if (lastProbe) {
      const tag = lastProbe.occludedByBaffle
        ? " · Mirror shadow"
        : lastProbe.filteredByGlass
          ? " · Filtered band"
          : "";
      readoutEl.textContent = `Probe (${lastProbe.x.toFixed(1)}m, ${lastProbe.y.toFixed(1)}m) · ${lastProbe.totalWm2.toFixed(1)} W/m²${tag}`;
      return;
    }
    const profileLabel = PROFILES[params.profile].label;
    const baffleLabel =
      params.baffle.mode === "mirror"
        ? "Mirror"
        : params.baffle.mode === "glass"
          ? "Tinted Glass"
          : "Open Shutter";
    readoutEl.textContent = `${profileLabel} · ${baffleLabel} · Drag fixtures, aim handles, or baffle`;
  }

  function resizeCanvas(): void {
    const rect = stageShell.getBoundingClientRect();
    const cssW = Math.max(280, Math.round(rect.width));
    const cssH = Math.max(280, Math.round(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    viewport = computeViewport(cssW, cssH);
    scheduleRender(false);
  }

  function drawNow(): void {
    rafId = 0;
    if (needsSolve) {
      solution = solvePhotometrics(params);
      needsSolve = false;
    }
    const dpr = canvas.width / Math.max(1, viewport.width);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderer.render(
      ctx,
      viewport,
      solution,
      params,
      hoverTarget,
      activeDrag ? activeDrag.target : null,
      hoveredPedestalId,
    );
    updateReadout();
  }

  function scheduleRender(recompute: boolean): void {
    if (recompute) needsSolve = true;
    if (!rafId) {
      rafId = window.requestAnimationFrame(drawNow);
    }
  }

  function canvasPoint(event: PointerEvent): { x: number; y: number } {
    const rect = canvas.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  }

  function updateCursor(target: DragTarget | null, pedId: string | null): void {
    if (activeDrag) {
      canvas.style.cursor = "grabbing";
    } else if (target) {
      canvas.style.cursor = target.kind === "fixture-pos" ? "ew-resize" : "grab";
    } else if (pedId) {
      canvas.style.cursor = "pointer";
    } else {
      canvas.style.cursor = "crosshair";
    }
  }

  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    const pt = canvasPoint(event);
    const target = hitTestTarget(viewport, solution, params, pt.x, pt.y);
    if (target) {
      event.preventDefault();
      canvas.setPointerCapture(event.pointerId);
      const world = canvasToWorld(viewport, pt.x, pt.y);
      const offsetX = target.kind === "baffle-move" ? params.baffle.x - world.x : 0;
      const offsetY = target.kind === "baffle-move" ? params.baffle.y - world.y : 0;
      activeDrag = {
        pointerId: event.pointerId,
        target,
        offsetX,
        offsetY,
        moved: false,
      };
      updateCursor(target, null);
      scheduleRender(false);
      return;
    }

    const ped = hitTestPedestal(viewport, pt.x, pt.y);
    params.selectedPedestalId = ped && params.selectedPedestalId !== ped.id ? ped.id : null;
    scheduleRender(false);
  });

  canvas.addEventListener("pointermove", (event) => {
    const pt = canvasPoint(event);
    const world = canvasToWorld(viewport, pt.x, pt.y);

    if (activeDrag && activeDrag.pointerId === event.pointerId) {
      event.preventDefault();
      activeDrag.moved = true;
      const target = activeDrag.target;
      if (target.kind === "fixture-pos") {
        const fixture = params.fixtures[target.index];
        if (fixture) {
          fixture.x = clamp(world.x, -4.75, 4.75);
          scheduleRender(true);
        }
      } else if (target.kind === "fixture-aim") {
        const fixture = params.fixtures[target.index];
        if (fixture) {
          const dx = world.x - fixture.x;
          const dy = ROOM.lampY - world.y;
          const angle = Math.atan2(dx, Math.max(0.25, dy));
          fixture.aimAngle = clamp(angle, -1.12, 1.12);
          scheduleRender(true);
        }
      } else if (target.kind === "baffle-move") {
        params.baffle.x = clamp(world.x + activeDrag.offsetX, -4.25, 4.25);
        params.baffle.y = clamp(world.y + activeDrag.offsetY, 1.25, 3.88);
        scheduleRender(true);
      } else if (target.kind === "baffle-rotate") {
        const dx = world.x - params.baffle.x;
        const dy = world.y - params.baffle.y;
        const raw = Math.atan2(dy, dx);
        const aligned = target.end === "b" ? raw : raw + Math.PI;
        // Wrap cleanly to [-PI/2, PI/2] so the mirror/glass never flips awkwardly
        let wrapped = ((aligned + Math.PI) % (Math.PI * 2)) - Math.PI;
        if (wrapped > Math.PI * 0.5) wrapped -= Math.PI;
        if (wrapped < -Math.PI * 0.5) wrapped += Math.PI;
        params.baffle.angle = clamp(wrapped, -1.25, 1.25);
        scheduleRender(true);
      }
      return;
    }

    hoverTarget = hitTestTarget(viewport, solution, params, pt.x, pt.y);
    const ped = hitTestPedestal(viewport, pt.x, pt.y);
    hoveredPedestalId = ped ? ped.id : null;
    updateCursor(hoverTarget, hoveredPedestalId);

    // Live radiometric probe when hovering inside the architectural room
    if (
      world.x >= ROOM.minX &&
      world.x <= ROOM.maxX &&
      world.y >= ROOM.minY &&
      world.y <= ROOM.lampY - 0.15
    ) {
      lastProbe = probePoint(solution, params, world.x, world.y);
    } else {
      lastProbe = null;
    }
    scheduleRender(false);
  });

  function endDrag(pointerId: number): void {
    if (!activeDrag || activeDrag.pointerId !== pointerId) return;
    if (canvas.hasPointerCapture(pointerId)) {
      canvas.releasePointerCapture(pointerId);
    }
    activeDrag = null;
    updateCursor(hoverTarget, hoveredPedestalId);
    scheduleRender(false);
  }

  canvas.addEventListener("pointerup", (event) => endDrag(event.pointerId));
  canvas.addEventListener("pointercancel", (event) => endDrag(event.pointerId));
  canvas.addEventListener("lostpointercapture", (event) => endDrag(event.pointerId));
  canvas.addEventListener("pointerleave", () => {
    if (!activeDrag) {
      hoverTarget = null;
      hoveredPedestalId = null;
      lastProbe = null;
      scheduleRender(false);
    }
  });

  // Control bindings
  profileSelect.addEventListener("change", () => {
    const val = profileSelect.value;
    if (val === "spot" || val === "wash" || val === "grazer" || val === "flood") {
      params.profile = val as ProfileId;
      params.coneHalfDeg = PROFILES[val].defaultHalfDeg;
      syncControls();
      scheduleRender(true);
    }
  });

  coneSlider.addEventListener("input", () => {
    params.coneHalfDeg = clamp(Number(coneSlider.value), 14, 68);
    syncControls();
    scheduleRender(true);
  });

  kelvinSlider.addEventListener("input", () => {
    params.kelvin = clamp(Number(kelvinSlider.value), 2200, 6500);
    syncControls();
    scheduleRender(true);
  });

  webToggle.addEventListener("change", () => {
    params.showWeb = webToggle.checked;
    scheduleRender(false);
  });

  for (const btn of baffleButtons) {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.baffleMode;
      if (mode === "mirror" || mode === "glass" || mode === "open") {
        params.baffle.mode = mode as BaffleMode;
        syncControls();
        scheduleRender(true);
      }
    });
  }

  resetBtn.addEventListener("click", () => {
    params = createDefaultParams();
    lastProbe = null;
    syncControls();
    scheduleRender(true);
  });

  // Copy button for the JavaScript Implementation snippet
  let copyTimer = 0;
  copyBtn.addEventListener("click", async () => {
    const text = codeBlock.textContent ?? "";
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    copyBtn.textContent = "Copied";
    copyBtn.classList.add("is-copied");
    window.clearTimeout(copyTimer);
    copyTimer = window.setTimeout(() => {
      copyBtn.textContent = "Copy";
      copyBtn.classList.remove("is-copied");
    }, 1800);
  });

  const resizeObserver = new ResizeObserver(() => resizeCanvas());
  resizeObserver.observe(stageShell);

  syncControls();
  resizeCanvas();
  drawNow();
}

main();
