import { presenter } from "@promptctl/candymotion";
import { loadRapier } from "@promptctl/candymotion/rapier";
import { measuredBoard } from "./measured-board.js";
import { drawScene } from "./installed-surfaces/src/canvas-scene.js";

// [LAW:effects-at-boundaries] Browser and native WKWebView hosts share this
// exact presentation loop, cold-start hold, secondary view removal and event
// stream against the installed @promptctl/candymotion package.
export async function startMeasuredBoardHost(): Promise<void> {
  const events: object[] = [];
  const now = () => performance.now() + offset;
  let offset = 0,
    errorMs = Infinity;
  let board: ReturnType<typeof measuredBoard> | undefined;
  let firstScene = 0,
    lastScene = -1,
    input = 0;
  const effects: Array<{ readonly name: string; readonly routeId: string }> = [];
  const pendingEffects = new Set<Promise<void>>();
  let collectingEffects = false;

  function completeEffect(input: number, effect: { readonly name: string; readonly routeId: string }) {
    const pending = fetch("/effect", {
      method: "POST", body: JSON.stringify({ input, ...effect }),
    }).then(async (response) => {
      if (!response.ok) throw Error("effect refused");
      const receipt = await response.json();
      if (receipt.input !== input || receipt.routeId !== effect.routeId || receipt.name !== effect.name)
        throw Error("effect receipt mismatch");
      log("external", { input, routeId: receipt.routeId }, now());
    }).catch((error: unknown) => {
      log("externalFailure", { input, reason: String(error) }, now());
    }).finally(() => pendingEffects.delete(pending));
    pendingEffects.add(pending);
  }
  let pendingResponses: number[] = [];
  const awaitingEligible: Array<{
    readonly input: number;
    readonly targetTick: number;
  }> = [];
  // [LAW:one-source-of-truth] A physical input earns submit.physical ONLY on
  // the first submission whose sampled instant incorporates targetTick
  // (sampleMs > (targetTick - 1) * 10), never on the earlier tick boundary.
  const awaitingPhysicalDisplay: Array<{
    readonly input: number;
    readonly targetTick: number;
  }> = [];
  let lastAge = 0,
    rate = 1,
    phase = -1,
    rateStage = 0,
    activeStart = 0;
  let firstSubmitted = false,
    firstDisplayed = false,
    coldReleased = false,
    viewRemovedOnce = false,
    removedAt = -1,
    dispatched = -1,
    finishing = false;
  let exhausted = false, exhaustedScene = -1, refillReady = false;
  let scheduledDepartureTick: number | undefined;
  let targetSignature = "";
  let keyboardSurface: "foundry" | "workload" = "foundry";
  // [LAW:no-ambient-temporal-coupling] A captured pointer keeps the surface
  // that accepted its press even when it moves across the canvas or window.
  type Surface = "foundry" | "workload";
  const captured = new Map<number, Surface>();
  const aimLifetime = new AbortController();

  const mirror = document.querySelector<HTMLCanvasElement>("#mirror")!;
  const mirrorContext = mirror.getContext("2d")!;
  const mirrorFrame = document.createElement("canvas");
  mirrorFrame.width = 1104;
  mirrorFrame.height = 312;
  const makeMirror = () =>
    presenter<{ canvas: HTMLCanvasElement; scene: number }>(
      (draw) => {
        const id = requestAnimationFrame(draw);
        return () => cancelAnimationFrame(id);
      },
      ({ canvas, scene }) => {
        mirrorContext.drawImage(canvas, 0, 0);
        board?.complete(scene, "detail");
      },
    );
  let secondary: ReturnType<typeof makeMirror> | undefined = makeMirror();

  const canvas = document.querySelector<HTMLCanvasElement>("#art")!;
  const marker = document.querySelector<HTMLCanvasElement>("#marker")!;
  const ctx = canvas.getContext("2d")!;
  const workload = document.createElement("canvas");
  workload.width = 552;
  workload.height = 156;
  const workloadContext = workload.getContext("2d")!;
  const primary = document.createElement("canvas");
  const detail = document.createElement("canvas");
  for (const view of [primary, detail]) {
    view.width = 552;
    view.height = 312;
  }
  const mctx = marker.getContext("2d")!;
  const log = (kind: string, fields: object = {}, ms = now()) =>
    events.push({ kind, ms, ...fields });

  async function calibrate() {
    // [LAW:effects-at-boundaries] WebKit can quantize performance.now() to
    // whole milliseconds. Include that resolution in the cross-process bound.
    const started = performance.now();
    let previous = started;
    let resolution = Infinity;
    while (performance.now() - started < 5) {
      const current = performance.now();
      if (current > previous) resolution = Math.min(resolution, current - previous);
      previous = current;
    }
    if (!Number.isFinite(resolution)) throw Error("browser clock resolution unavailable");
    let best = Infinity;
    for (let i = 0; i < 7; i++) {
      const before = performance.now();
      const remote = Number(await (await fetch("/clock")).text());
      const after = performance.now();
      if (after - before < best) {
        best = after - before;
        offset = remote - (before + after) / 2;
      }
    }
    errorMs = best / 2 + resolution;
  }

  let flushing: Promise<void> = Promise.resolve();
  function flush(): Promise<void> {
    flushing = flushing.then(async () => {
      const batch = events.splice(0);
      if (!batch.length) return;
      try {
        const response = await fetch("/events", {
          method: "POST",
          body: JSON.stringify(batch),
        });
        if (!response.ok) throw Error("event upload failed");
      } catch (error) {
        events.unshift(...batch);
        throw error;
      }
    });
    return flushing;
  }

  // [LAW:single-enforcer] Two normal rows above two inverse rows match the
  // WindowServer capture decoder and distinguish the locator from chrome/ink.
  function mark(code: number) {
    const bits = (0xa * 0x1000000 + (code & 0xffffff))
      .toString(2)
      .padStart(28, "0");
    for (let i = 0; i < bits.length; i++) {
      const on = bits[i] === "1";
      mctx.fillStyle = on ? "white" : "black";
      mctx.fillRect(i * 3, 0, 3, 2);
      mctx.fillStyle = on ? "black" : "white";
      mctx.fillRect(i * 3, 2, 3, 2);
    }
  }

  let reusableImage: ImageData | undefined;
  function paint(pixels: Uint8Array, width: number, height: number): HTMLCanvasElement {
    if (
      !reusableImage ||
      reusableImage.width !== width ||
      reusableImage.height !== height
    ) {
      reusableImage = ctx.createImageData(width, height);
    }
    const data = reusableImage.data;
    for (let i = 0; i < pixels.length; i++) {
      const v = pixels[i]!;
      const at = i * 4;
      data[at] = v;
      data[at + 1] = v;
      data[at + 2] = v;
      data[at + 3] = 255;
    }
    workloadContext.putImageData(reusableImage, 0, 0);
    return workload;
  }

  function releaseEligible(tick: number, hostMs: number) {
    for (let i = awaitingEligible.length - 1; i >= 0; i--) {
      const item = awaitingEligible[i]!;
      if (tick >= item.targetTick) {
        awaitingEligible.splice(i, 1);
        const delayMs = rate < 1 ? 10 / rate : 0;
        log("eligible", { input: item.input, delayMs }, hostMs);
        awaitingPhysicalDisplay.push(item);
      }
    }
  }

  function collectDisplayedPhysical(tick: number): number[] {
    const shown: number[] = [];
    for (let i = awaitingPhysicalDisplay.length - 1; i >= 0; i--) {
      const item = awaitingPhysicalDisplay[i]!;
      if (tick >= item.targetTick) {
        awaitingPhysicalDisplay.splice(i, 1);
        shown.push(item.input);
      }
    }
    return shown;
  }

  function submitPicture(simulationMs: number, hostMs: number) {
    if (!board) return undefined;
    log("layout", {}, hostMs);
    const picture = board.draw(simulationMs);
    log("prepare", { scene: picture.scene, work: picture.work }, now());
    if (picture.scene === lastScene) return undefined;
    lastScene = picture.scene;
    const image = paint(picture.pixels, board.width, board.height);
    drawScene(primary, "overview", picture.foundryScene, 0, picture.overview);
    ctx.drawImage(primary, 0, 0);
    ctx.drawImage(image, 552, 0, 552, 312);
    if (secondary) {
      drawScene(detail, "detail", picture.foundryScene, 0, picture.detail);
      const mirrorPaint = mirrorFrame.getContext("2d")!;
      mirrorPaint.drawImage(detail, 0, 0);
      mirrorPaint.drawImage(image, 552, 0, 552, 312);
      secondary.request({ canvas: mirrorFrame, scene: picture.scene });
    }
    mark(picture.scene);
    const submitMs = now();
    const physical = collectDisplayedPhysical(picture.tick);
    log(
      "submit",
      {
        scene: picture.scene,
        fingerprint: picture.fingerprint,
        revision: picture.revision,
        tick: picture.tick,
        responses: pendingResponses,
        physical,
      },
      submitMs,
    );
    pendingResponses = [];
    return { scene: picture.scene, tick: picture.tick, submitMs };
  }

  function frame() {
    if (!board || finishing) return;
    const host = now();
    // Hold the first picture until the runner confirms all cold-start probes
    // have reached the page, so keyboard and displayed-pointer eligibility
    // remain independently observed.
    if (!coldReleased) {
      requestAnimationFrame(frame);
      return;
    }
    if (!firstSubmitted) {
      firstSubmitted = true;
      const shown = submitPicture(0, host);
      if (shown) {
        firstScene = shown.scene;
        log("firstSubmission", { scene: shown.scene });
        void flush().catch(console.error);
      }
      requestAnimationFrame(frame);
      return;
    }
    if (!firstDisplayed) {
      requestAnimationFrame(frame);
      return;
    }
    if (!activeStart) {
      activeStart = host;
      lastAge = 0;
      log("active", { name: "board", end: activeStart + duration }, activeStart);
      void flush().catch(console.error);
    }

    // [LAW:no-ambient-temporal-coupling] Keep the last departure alive until
    // its physical response has been displayed, then open the next board.
    if (refillReady) {
      cancelPointers("foundry");
      if (board.replenish()) log("replenish");
      exhausted = false;
      exhaustedScene = -1;
      refillReady = false;
      scheduledDepartureTick = undefined;
    }

    const age = host - activeStart;
    // Apply the prior playback rate strictly up to the rate-switch boundary so
    // the 0.045x slow section begins cleanly on a 10 ms simulation tick.
    const slowAt = duration * 0.2;
    const fastAt = duration * 0.4;
    let step = board.advance(0);
    let cursor = lastAge;
    if (rateStage === 0 && age >= slowAt) {
      if (slowAt > cursor) {
        step = board.advance(slowAt - cursor);
        releaseEligible(step.tick, activeStart + slowAt);
        cursor = slowAt;
      }
      rateStage = 1;
      rate = 0.045;
      board.rate(rate);
      log("rateSwitch", { rate }, activeStart + slowAt);
    }
    if (rateStage === 1 && age >= fastAt) {
      if (fastAt > cursor) {
        step = board.advance(fastAt - cursor);
        releaseEligible(step.tick, activeStart + fastAt);
        cursor = fastAt;
      }
      rateStage = 2;
      rate = 1;
      board.rate(rate);
      log("rateSwitch", { rate }, activeStart + fastAt);
    }
    if (age > cursor) {
      step = board.advance(age - cursor);
      releaseEligible(step.tick, host);
    }
    lastAge = age;

    const period = duration < 300000 ? 2000 : 10000;
    const nextPhase = Math.floor(age / period);
    if (nextPhase !== phase) {
      phase = nextPhase;
      board.interrupt();
      board.refitLabel();
      log("interrupt", { phase }, host);
    }
    const cycle = age - phase * period;
    // A scheduled dispatch must not replace an exhausted world while its
    // final command is still waiting for a physical display.
    if (cycle >= 100 && dispatched !== phase && !exhausted) {
      dispatched = phase;
      cancelPointers();
      scheduledDepartureTick = board.dispatch();
      board.reopen();
      board.resize();
      exhausted = !board.hasWaitingRoutes();
      exhaustedScene = -1;
      refillReady = false;
      log("dispatch", { phase }, host);
    }
    if (!secondary && removedAt >= 0 && host - removedAt > 1000) {
      secondary = makeMirror();
      mirror.hidden = false;
      removedAt = -1;
      log("viewRestored", {}, host);
    }

    const sampleMs = Math.max(0, step.simulationMs - 10);
    const shown = submitPicture(sampleMs, host);
    if (exhausted && exhaustedScene < 0 && shown &&
        (scheduledDepartureTick === undefined || shown.tick >= scheduledDepartureTick) &&
        !awaitingEligible.length && !awaitingPhysicalDisplay.length)
      exhaustedScene = shown.scene;
    // Remove the secondary readout while a submitted scene is actively in
    // flight, before WindowServer presents it.
    if (shown && secondary && !viewRemovedOnce && shown.scene > firstScene) {
      secondary.dispose();
      secondary = undefined;
      mirror.hidden = true;
      viewRemovedOnce = true;
      removedAt = now();
      log("viewRemoved", { scene: shown.scene }, removedAt);
    }

    if (host < activeStart + duration) {
      requestAnimationFrame(frame);
    } else {
      finishing = true;
      void finish();
    }
  }

  async function finish() {
    if (!board) return;
    // Let any final active-window input, tick eligibility and external
    // completion settle cleanly across the window boundary before rest.
    await new Promise((r) => setTimeout(r, 120));
    await Promise.race([
      Promise.all([...pendingEffects]),
      new Promise((r) => setTimeout(r, 2000)),
    ]);
    if (pendingEffects.size) log("externalFailure", { reason: "effect receipt timed out" });
    board.rate(1);
    if (awaitingEligible.length || awaitingPhysicalDisplay.length) {
      const drained = board.advance(15);
      releaseEligible(drained.tick, now());
    }
    board.rest();
    const before = board.work();
    board.advance(3600000);
    const quiet = board.work();
    const wake = board.input("key", 0, 0);
    const afterStep = board.advance(10);
    const after = board.work();
    log("rest", {
      quietSimulationMs: 3600000,
      physicalSteps: quiet.physicalSteps - before.physicalSteps,
      recurringDraws: quiet.drawCalls - before.drawCalls,
      wakeVerified: wake.accepted && after.physicalSteps > quiet.physicalSteps,
    });
    const finalShown = submitPicture(afterStep.simulationMs, now());
    const targetScene = finalShown?.scene ?? lastScene;
    await flush();
    const deadline = performance.now() + 1200;
    while (performance.now() < deadline) {
      const seen = Number(await (await fetch("/displayed")).text());
      if (seen >= targetScene) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    await calibrate();
    log("clockCheck", { offsetMs: offset, clockErrorMs: errorMs });
    clearInterval(flushTimer);
    clearInterval(pollTimer);
    secondary?.dispose();
    secondary = undefined;
    aimLifetime.abort();
    cancelPointers();
    board.dispose();
    board = undefined;
    log("release");
    await flush();
    document.body.dataset.done = "true";
  }

  const duration = Number(await (await fetch("/duration")).text());
  const flushTimer = setInterval(() => {
    if (events.length && !finishing) void flush().catch(console.error);
  }, 400);
  const pollTimer = setInterval(() => {
    if (finishing) return;
    if (!coldReleased) {
      void fetch("/cold")
        .then((r) => r.text())
        .then((s) => {
          if (s === "yes") coldReleased = true;
        })
        .catch(console.error);
    }
    void fetch("/displayed")
      .then((r) => r.text())
      .then((s) => {
        const n = Number(s);
        if (board && n > 0) {
          if (exhaustedScene > 0 && n >= exhaustedScene) refillReady = true;
          if (board.complete(n)) {
            const targets = board.targets();
            if (targets) {
              const signature = JSON.stringify([targets.selected, targets.routes.map((r) => r.id)]);
              if (signature !== targetSignature) {
                targetSignature = signature;
                log("targets", targets);
                void flush().catch(console.error);
              }
            }
          }
          if (firstScene > 0 && n >= firstScene) firstDisplayed = true;
        }
      })
      .catch(console.error);
  }, 20);

  function handle(
    kind: "press" | "release" | "move" | "wheel" | "key",
    event: Event,
    cssX?: number,
    cssY?: number,
    boardX = 0,
    boardY = 0,
    delta = 0,
    owner?: Surface,
  ): boolean {
    if (!event.isTrusted || !board || finishing) return false;
    const id = ++input;
    const receiptMs = now();
    const eventMs = event.timeStamp + offset;
    const inputKind = kind === "release" ? "press" : kind;
    const surface = owner ?? (kind === "wheel" ? "workload" : kind === "key" ? keyboardSurface
      : boardX >= 552 ? "workload" : "foundry");
    if (kind === "press") keyboardSurface = surface;
    const coords =
      cssX !== undefined && cssY !== undefined ? { cssX, cssY } : {};
    log(
      "input",
      { input: id, inputKind, surface, eventType: event.type, eventMs, ...coords },
      receiptMs,
    );
    effects.length = 0;
    collectingEffects = true;
    let outcome: ReturnType<NonNullable<typeof board>["foundryInput"]>;
    try {
      const pointer = event instanceof PointerEvent ? event.pointerId : 1;
      // An unmatched release cannot consume another pointer's gesture.
      outcome = kind === "release" && !owner ? { accepted: false }
        : kind === "wheel" || surface === "workload"
          ? board.input(kind, boardX - 552, boardY / 2, delta, pointer)
          : board.foundryInput(kind, boardX, boardY, pointer);
    } finally {
      collectingEffects = false;
    }
    if (outcome.accepted) {
      log("accept", { input: id, routeId: outcome.routeId }, now());
      pendingResponses.push(id);
      if (outcome.physicalTick !== undefined) {
        awaitingEligible.push({ input: id, targetTick: outcome.physicalTick });
      }
      if (outcome.external) {
        if (surface === "foundry" && !board.hasWaitingRoutes()) exhausted = true;
        const effect = effects.find((e) => e.routeId === outcome.routeId);
        if (effect) completeEffect(id, effect);
        else log("externalFailure", { input: id, reason: "dispatch emitted no matching effect" });
      }
    }
    if (!coldReleased) void flush().catch(console.error);
    return outcome.accepted;
  }

  function cancelPointer(pointer: number) {
    const surface = captured.get(pointer);
    if (!surface) return;
    captured.delete(pointer);
    board?.cancelPointer(surface, pointer);
    if (canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer);
  }

  function cancelPointers(surface?: Surface) {
    for (const [pointer, owner] of captured) if (!surface || owner === surface) cancelPointer(pointer);
  }

  function coords(e: MouseEvent) {
    const r = canvas.getBoundingClientRect();
    const cssX = e.clientX - r.left;
    const cssY = e.clientY - r.top;
    const w = canvas.width;
    const h = canvas.height;
    return [cssX, cssY, (cssX * w) / r.width, (cssY * h) / r.height] as const;
  }

  canvas.addEventListener("pointerdown", (e) => {
    const [cx, cy, bx, by] = coords(e);
    if (!e.isTrusted) return;
    cancelPointer(e.pointerId);
    const surface = bx >= 552 ? "workload" : "foundry";
    if (handle("press", e, cx, cy, bx, by)) {
      captured.set(e.pointerId, surface);
      canvas.setPointerCapture(e.pointerId);
    }
  });
  canvas.addEventListener("pointerup", (e) => {
    const [cx, cy, bx, by] = coords(e);
    if (!e.isTrusted) return;
    const surface = captured.get(e.pointerId);
    captured.delete(e.pointerId);
    handle("release", e, cx, cy, bx, by, 0, surface);
  });
  canvas.addEventListener("pointercancel", (e) => { if (e.isTrusted) cancelPointer(e.pointerId); });
  canvas.addEventListener("lostpointercapture", (e) => { if (e.isTrusted) cancelPointer(e.pointerId); });
  canvas.addEventListener("pointermove", (e) => {
    const [cx, cy, bx, by] = coords(e);
    handle("move", e, cx, cy, bx, by, 0, captured.get(e.pointerId));
  });
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      handle("wheel", e, undefined, undefined, 0, 0, e.deltaY);
    },
    { passive: false },
  );
  window.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") handle("key", e);
  });
  window.addEventListener("resize", () => {
    if (board && !finishing) board.resize();
  });
  document.querySelector("#rate")!.addEventListener("click", () => {
    if (!board || finishing) return;
    rate = rate === 1 ? 0.045 : 1;
    board.rate(rate);
    log("rateSwitch", { rate });
  });
  window.addEventListener("pagehide", () => {
    aimLifetime.abort();
    clearInterval(flushTimer);
    clearInterval(pollTimer);
  });

  // Paint the zero locator immediately so ScreenCaptureKit can locate the
  // canvas while the first board picture remains held for cold-start probes.
  mark(0);
  await calibrate();
  while ((await (await fetch("/ready")).text()) !== "yes") {
    await new Promise((r) => setTimeout(r, 50));
  }
  const fork = await loadRapier();
  const opened = now();
  board = measuredBoard(fork, (name, routeId) => {
    if (collectingEffects) effects.push({ name, routeId });
  });
  board.start();
  log(
    "open",
    {
      offsetMs: offset,
      clockErrorMs: errorMs,
      userAgent: navigator.userAgent,
      scale: devicePixelRatio,
      dimensions: [innerWidth, innerHeight],
    },
    opened,
  );
  await flush();
  // [LAW:effects-at-boundaries] The driver asks for a target only when it is
  // about to aim. The reply comes from the last completed displayed picture.
  async function serveAim() {
    while (board && !aimLifetime.signal.aborted) {
      const request = await fetch("/aim", { signal: aimLifetime.signal });
      if (!request.ok) throw Error("aim request refused");
      const { id } = await request.json();
      let targets = board?.targets();
      const deadline = performance.now() + 750;
      while (board && !targets?.routes.length && performance.now() < deadline && !aimLifetime.signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 16));
        targets = board?.targets();
      }
      const reply = await fetch("/aim", {
        method: "POST", body: JSON.stringify({ id, targets: targets ?? null }),
        signal: aimLifetime.signal,
      });
      if (!reply.ok) throw Error("aim reply refused");
    }
  }
  void serveAim().catch((error: unknown) => {
    if (!aimLifetime.signal.aborted) console.error(error);
  });
  requestAnimationFrame(frame);
}
