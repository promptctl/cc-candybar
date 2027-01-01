import {
  COIL_CORE_RADIUS,
  FIELD_PRESETS,
  MAX_COILS,
  PROBE_CORE_RADIUS,
  buildMagneticSnapshot,
  createCoil,
  createPresetEntities,
  sampleFluxAt,
  type CoilState,
  type MagneticFieldSnapshot,
  type PresetId,
  type ProbeState,
} from "./field-engine.js";
import {
  MagneticStageRenderer,
  computeViewport,
  removeBadgeWorld,
  rotationHandleWorld,
  screenToWorld,
  worldToScreen,
  type CursorReadout,
  type HoverTarget,
  type LayerVisibility,
  type ViewportTransform,
} from "./stage-renderer.js";

type ActiveDrag =
  | {
      readonly kind: "coil";
      readonly index: number;
      readonly offsetX: number;
      readonly offsetY: number;
      readonly pointerId: number;
    }
  | {
      readonly kind: "rotate";
      readonly index: number;
      readonly pointerId: number;
    }
  | {
      readonly kind: "probe";
      readonly index: number;
      readonly offsetX: number;
      readonly offsetY: number;
      readonly pointerId: number;
    };

function requireElement<T extends Element>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`Missing required element: ${selector}`);
  return el;
}

function mountDemo(): void {
  const canvas = requireElement<HTMLCanvasElement>("#magnetic-stage");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable");

  const drawer = requireElement<HTMLElement>("#control-drawer");
  const drawerToggle = requireElement<HTMLButtonElement>("#drawer-toggle");
  const presetGrid = requireElement<HTMLElement>("#preset-grid");
  const strengthSlider = requireElement<HTMLInputElement>("#strength-slider");
  const strengthValue = requireElement<HTMLElement>("#strength-value");
  const toggleStreamlines = requireElement<HTMLInputElement>(
    "#toggle-streamlines",
  );
  const toggleCompass = requireElement<HTMLInputElement>("#toggle-compass");
  const toggleHeatmap = requireElement<HTMLInputElement>("#toggle-heatmap");
  const toggleProbes = requireElement<HTMLInputElement>("#toggle-probes");
  const addCoilButton = requireElement<HTMLButtonElement>("#add-coil-btn");
  const resetButton = requireElement<HTMLButtonElement>("#reset-btn");
  const copyButton = requireElement<HTMLButtonElement>("#copy-code-btn");
  const codeBlock = requireElement<HTMLElement>("#implementation-code");

  const renderer = new MagneticStageRenderer();

  let activePreset: PresetId = "dipole-pair";
  let coils: CoilState[] = [];
  let probes: ProbeState[] = [];
  let coilSerial = 1;
  let strengthScale = 1.0;
  let addCoilMode = false;
  let tickCounter = 0;

  const layers: LayerVisibility = {
    streamlines: true,
    compassGrid: true,
    fluxHeatmap: true,
    inducedProbes: true,
  };

  let viewport: ViewportTransform = computeViewport(960, 600, 1);
  let snapshot: MagneticFieldSnapshot | null = null;
  let hover: HoverTarget | null = null;
  let activeDrag: ActiveDrag | null = null;
  let selectedCoilIndex: number | null = null;
  let lastPointerWorld: { x: number; y: number } | null = null;
  let cursorReadout: CursorReadout | null = null;

  // Collapse the floating drawer by default on compact mobile screens
  const setDrawerCollapsed = (collapsed: boolean) => {
    drawer.classList.toggle("is-collapsed", collapsed);
    drawerToggle.setAttribute("aria-expanded", String(!collapsed));
    drawerToggle.setAttribute(
      "aria-label",
      collapsed ? "Expand controls" : "Collapse controls",
    );
  };
  setDrawerCollapsed(window.innerWidth < 720);
  drawerToggle.addEventListener("click", () => {
    setDrawerCollapsed(!drawer.classList.contains("is-collapsed"));
  });

  function syncPresetButtons(): void {
    for (const btn of Array.from(
      presetGrid.querySelectorAll<HTMLButtonElement>("button[data-preset]"),
    )) {
      const isCurrent = btn.dataset.preset === activePreset;
      btn.classList.toggle("is-active", isCurrent);
      btn.setAttribute("aria-pressed", String(isCurrent));
    }
  }

  function syncAddCoilButton(): void {
    const atLimit = coils.length >= MAX_COILS;
    if (atLimit && addCoilMode) addCoilMode = false;
    addCoilButton.classList.toggle("is-active", addCoilMode);
    addCoilButton.setAttribute("aria-pressed", String(addCoilMode));
    addCoilButton.disabled = atLimit;
    addCoilButton.textContent = atLimit
      ? `Max ${MAX_COILS} Coils`
      : addCoilMode
        ? "Placing Coil…"
        : "+ Add Coil";
  }

  function rebuildField(): void {
    tickCounter += 1;
    snapshot = buildMagneticSnapshot(
      coils,
      probes,
      strengthScale,
      layers.inducedProbes,
      tickCounter,
    );
    renderer.rebuildFieldCache(
      snapshot,
      coils,
      probes,
      viewport,
      layers.inducedProbes,
    );
    updateCursorReadout();
    syncAddCoilButton();
  }

  function loadPreset(presetId: PresetId): void {
    activePreset = presetId;
    const entities = createPresetEntities(presetId);
    coils = entities.coils;
    probes = entities.probes;
    coilSerial = coils.length + 1;
    selectedCoilIndex = null;
    hover = null;
    activeDrag = null;
    addCoilMode = false;
    syncPresetButtons();
    rebuildField();
  }

  function updateCursorReadout(): void {
    if (!snapshot || !lastPointerWorld) {
      cursorReadout = null;
      return;
    }
    const flux = sampleFluxAt(
      snapshot.totalField,
      lastPointerWorld.x,
      lastPointerWorld.y,
      snapshot.tick,
    );
    const hoverProbe =
      hover?.kind === "probe"
        ? snapshot.probeReadings[hover.index]
        : activeDrag?.kind === "probe"
          ? snapshot.probeReadings[activeDrag.index]
          : undefined;
    const hoverCoil =
      hover?.kind === "coil" || hover?.kind === "rotate"
        ? snapshot.coilReadings[hover.index]
        : activeDrag?.kind === "coil" || activeDrag?.kind === "rotate"
          ? snapshot.coilReadings[activeDrag.index]
          : undefined;
    cursorReadout = {
      worldX: lastPointerWorld.x,
      worldY: lastPointerWorld.y,
      flux,
      hoverProbe,
      hoverCoil,
    };
  }

  function resizeCanvas(): void {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = Math.max(1, Math.round(rect.width));
    const cssH = Math.max(1, Math.round(rect.height));
    const pixelW = Math.round(cssW * dpr);
    const pixelH = Math.round(cssH * dpr);

    if (canvas.width !== pixelW || canvas.height !== pixelH) {
      canvas.width = pixelW;
      canvas.height = pixelH;
    }
    viewport = computeViewport(cssW, cssH, dpr);
    if (snapshot) {
      renderer.rebuildFieldCache(
        snapshot,
        coils,
        probes,
        viewport,
        layers.inducedProbes,
      );
    }
  }

  function hitTest(sx: number, sy: number): HoverTarget | null {
    const canRemove = coils.length > 1;

    // 1. Remove badge on currently selected/hovered coil
    if (canRemove) {
      for (let i = coils.length - 1; i >= 0; i--) {
        if (
          selectedCoilIndex !== i &&
          !(hover && hover.index === i && (hover.kind === "coil" || hover.kind === "remove"))
        ) {
          continue;
        }
        const remW = removeBadgeWorld(coils[i]!);
        const remS = worldToScreen(viewport, remW.x, remW.y);
        if (Math.hypot(sx - remS.x, sy - remS.y) <= 13) {
          return { kind: "remove", index: i };
        }
      }
    }

    // 2. Coil rotation handle
    for (let i = coils.length - 1; i >= 0; i--) {
      const hW = rotationHandleWorld(coils[i]!);
      const hS = worldToScreen(viewport, hW.x, hW.y);
      if (Math.hypot(sx - hS.x, sy - hS.y) <= 15) {
        return { kind: "rotate", index: i };
      }
    }

    // 3. Ferromagnetic probes
    if (layers.inducedProbes) {
      const probeR = Math.max(18, PROBE_CORE_RADIUS * viewport.scale + 5);
      for (let i = probes.length - 1; i >= 0; i--) {
        const p = probes[i]!;
        const pS = worldToScreen(viewport, p.x, p.y);
        if (Math.hypot(sx - pS.x, sy - pS.y) <= probeR) {
          return { kind: "probe", index: i };
        }
      }
    }

    // 4. Coil bodies
    const coilR = Math.max(25, COIL_CORE_RADIUS * viewport.scale * 1.15);
    for (let i = coils.length - 1; i >= 0; i--) {
      const c = coils[i]!;
      const cS = worldToScreen(viewport, c.x, c.y);
      if (Math.hypot(sx - cS.x, sy - cS.y) <= coilR) {
        return { kind: "coil", index: i };
      }
    }

    return null;
  }

  function updateCursorStyle(): void {
    if (activeDrag) {
      canvas.style.cursor = "grabbing";
      return;
    }
    if (hover?.kind === "remove") {
      canvas.style.cursor = "pointer";
    } else if (hover?.kind === "rotate") {
      canvas.style.cursor = "alias";
    } else if (hover?.kind === "coil" || hover?.kind === "probe") {
      canvas.style.cursor = "grab";
    } else if (addCoilMode) {
      canvas.style.cursor = "crosshair";
    } else {
      canvas.style.cursor = "default";
    }
  }

  function clampToStage(wx: number, wy: number, margin = 0.25): { x: number; y: number } {
    const maxX = Math.max(0.5, viewport.visibleHalfW - margin);
    const maxY = Math.max(0.5, viewport.visibleHalfH - margin);
    return {
      x: Math.max(-maxX, Math.min(maxX, wx)),
      y: Math.max(-maxY, Math.min(maxY, wy)),
    };
  }

  function pointerLocal(e: PointerEvent | MouseEvent): { x: number; y: number } {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const pt = pointerLocal(e);
    const world = screenToWorld(viewport, pt.x, pt.y);
    lastPointerWorld = world;
    const target = hitTest(pt.x, pt.y);

    if (target?.kind === "remove" && coils.length > 1) {
      coils.splice(target.index, 1);
      selectedCoilIndex = null;
      hover = null;
      rebuildField();
      updateCursorStyle();
      return;
    }

    if (target?.kind === "rotate") {
      selectedCoilIndex = target.index;
      activeDrag = { kind: "rotate", index: target.index, pointerId: e.pointerId };
      canvas.setPointerCapture(e.pointerId);
      updateCursorStyle();
      return;
    }

    if (target?.kind === "coil") {
      const coil = coils[target.index]!;
      selectedCoilIndex = target.index;
      activeDrag = {
        kind: "coil",
        index: target.index,
        offsetX: coil.x - world.x,
        offsetY: coil.y - world.y,
        pointerId: e.pointerId,
      };
      canvas.setPointerCapture(e.pointerId);
      updateCursorStyle();
      return;
    }

    if (target?.kind === "probe") {
      const probe = probes[target.index]!;
      selectedCoilIndex = null;
      activeDrag = {
        kind: "probe",
        index: target.index,
        offsetX: probe.x - world.x,
        offsetY: probe.y - world.y,
        pointerId: e.pointerId,
      };
      canvas.setPointerCapture(e.pointerId);
      updateCursorStyle();
      return;
    }

    // Empty stage click
    selectedCoilIndex = null;
    if (addCoilMode && coils.length < MAX_COILS) {
      const clamped = clampToStage(world.x, world.y, 0.32);
      const newCoil = createCoil(coilSerial++, clamped.x, clamped.y, 0, 1.1);
      coils.push(newCoil);
      selectedCoilIndex = coils.length - 1;
      rebuildField();
      updateCursorStyle();
    }
  });

  canvas.addEventListener("pointermove", (e) => {
    const pt = pointerLocal(e);
    const world = screenToWorld(viewport, pt.x, pt.y);
    lastPointerWorld = world;

    if (activeDrag && activeDrag.pointerId === e.pointerId) {
      if (activeDrag.kind === "coil") {
        const coil = coils[activeDrag.index];
        if (coil) {
          const clamped = clampToStage(
            world.x + activeDrag.offsetX,
            world.y + activeDrag.offsetY,
            0.3,
          );
          coil.x = clamped.x;
          coil.y = clamped.y;
          rebuildField();
        }
      } else if (activeDrag.kind === "rotate") {
        const coil = coils[activeDrag.index];
        if (coil) {
          coil.angle = Math.atan2(world.y - coil.y, world.x - coil.x);
          rebuildField();
        }
      } else if (activeDrag.kind === "probe") {
        const probe = probes[activeDrag.index];
        if (probe) {
          const clamped = clampToStage(
            world.x + activeDrag.offsetX,
            world.y + activeDrag.offsetY,
            0.22,
          );
          probe.x = clamped.x;
          probe.y = clamped.y;
          rebuildField();
        }
      }
      return;
    }

    hover = hitTest(pt.x, pt.y);
    updateCursorReadout();
    updateCursorStyle();
  });

  const endDrag = (e: PointerEvent) => {
    if (activeDrag && activeDrag.pointerId === e.pointerId) {
      if (canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
      activeDrag = null;
      const pt = pointerLocal(e);
      hover = hitTest(pt.x, pt.y);
      updateCursorReadout();
      updateCursorStyle();
    }
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("pointerleave", () => {
    if (!activeDrag) {
      hover = null;
      lastPointerWorld = null;
      cursorReadout = null;
      updateCursorStyle();
    }
  });

  // Double-click a coil to invert its polarity smoothly
  canvas.addEventListener("dblclick", (e) => {
    const pt = pointerLocal(e);
    const target = hitTest(pt.x, pt.y);
    if (target?.kind === "coil") {
      const coil = coils[target.index];
      if (coil) {
        coil.moment = -coil.moment;
        rebuildField();
      }
    }
  });

  // Right-click a coil to remove it when multiple coils are present
  canvas.addEventListener("contextmenu", (e) => {
    const pt = pointerLocal(e);
    const target = hitTest(pt.x, pt.y);
    if (target?.kind === "coil" && coils.length > 1) {
      e.preventDefault();
      coils.splice(target.index, 1);
      selectedCoilIndex = null;
      hover = null;
      rebuildField();
      updateCursorStyle();
    }
  });

  // Build preset buttons dynamically from FIELD_PRESETS (single source of truth)
  for (const preset of FIELD_PRESETS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "preset-btn";
    btn.dataset.preset = preset.id;
    btn.textContent = preset.name;
    btn.title = preset.subtitle;
    btn.addEventListener("click", () => loadPreset(preset.id));
    presetGrid.appendChild(btn);
  }

  // Layer toggles
  toggleStreamlines.addEventListener("change", () => {
    layers.streamlines = toggleStreamlines.checked;
  });
  toggleCompass.addEventListener("change", () => {
    layers.compassGrid = toggleCompass.checked;
  });
  toggleHeatmap.addEventListener("change", () => {
    layers.fluxHeatmap = toggleHeatmap.checked;
  });
  toggleProbes.addEventListener("change", () => {
    layers.inducedProbes = toggleProbes.checked;
    rebuildField();
  });

  // Coil strength slider
  strengthSlider.addEventListener("input", () => {
    strengthScale = Number(strengthSlider.value);
    strengthValue.textContent = `${strengthScale.toFixed(2)}×`;
    rebuildField();
  });

  // Add Coil mode & Reset
  addCoilButton.addEventListener("click", () => {
    if (coils.length >= MAX_COILS) return;
    addCoilMode = !addCoilMode;
    syncAddCoilButton();
    updateCursorStyle();
  });

  resetButton.addEventListener("click", () => {
    strengthScale = 1.0;
    strengthSlider.value = "1";
    strengthValue.textContent = "1.00×";
    layers.streamlines = true;
    layers.compassGrid = true;
    layers.fluxHeatmap = true;
    layers.inducedProbes = true;
    toggleStreamlines.checked = true;
    toggleCompass.checked = true;
    toggleHeatmap.checked = true;
    toggleProbes.checked = true;
    loadPreset(activePreset);
  });

  // Copy button for the JavaScript implementation snippet
  let copyTimer: number | undefined;
  copyButton.addEventListener("click", async () => {
    const snippet = codeBlock.textContent ?? "";
    try {
      await navigator.clipboard.writeText(snippet);
      copyButton.textContent = "Copied";
      copyButton.classList.add("is-copied");
    } catch {
      // Fallback selection copy for insecure/headless contexts
      const range = document.createRange();
      range.selectNodeContents(codeBlock);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      copyButton.textContent = "Selected";
    }
    if (copyTimer !== undefined) window.clearTimeout(copyTimer);
    copyTimer = window.setTimeout(() => {
      copyButton.textContent = "Copy";
      copyButton.classList.remove("is-copied");
    }, 1800);
  });

  // Observe responsive stage resizes
  const ro = new ResizeObserver(() => resizeCanvas());
  ro.observe(canvas);

  // Initialize state and start 60 fps render loop
  resizeCanvas();
  loadPreset("dipole-pair");

  const startTime = performance.now();
  const frame = (now: number) => {
    const timeSec = (now - startTime) * 0.001;
    if (snapshot) {
      renderer.render(
        ctx,
        viewport,
        snapshot,
        layers,
        timeSec,
        hover,
        selectedCoilIndex,
        addCoilMode,
        coils.length > 1,
        cursorReadout,
      );
    }
    window.requestAnimationFrame(frame);
  };
  window.requestAnimationFrame(frame);
}

if (typeof document !== "undefined") {
  mountDemo();
}
