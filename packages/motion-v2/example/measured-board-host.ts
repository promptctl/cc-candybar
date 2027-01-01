import { presenter } from "@promptctl/candymotion";
import { loadRapier } from "@promptctl/candymotion/rapier";
import { measuredBoard } from "./measured-board.js";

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

  const mirror = document.querySelector<HTMLCanvasElement>("#mirror")!;
  const mirrorContext = mirror.getContext("2d")!;
  const makeMirror = () =>
    presenter<ImageData>(
      (draw) => {
        const id = requestAnimationFrame(draw);
        return () => cancelAnimationFrame(id);
      },
      (image) => mirrorContext.putImageData(image, 0, 0),
    );
  let secondary: ReturnType<typeof makeMirror> | undefined = makeMirror();

  const canvas = document.querySelector<HTMLCanvasElement>("#art")!;
  const marker = document.querySelector<HTMLCanvasElement>("#marker")!;
  const ctx = canvas.getContext("2d")!;
  const mctx = marker.getContext("2d")!;
  const log = (kind: string, fields: object = {}, ms = now()) =>
    events.push({ kind, ms, ...fields });

  async function calibrate() {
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
    errorMs = best / 2;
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
  function paint(pixels: Uint8Array, width: number, height: number): ImageData {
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
    ctx.putImageData(reusableImage, 0, 0);
    return reusableImage;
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

  function collectDisplayedPhysical(sampleMs: number): number[] {
    const shown: number[] = [];
    for (let i = awaitingPhysicalDisplay.length - 1; i >= 0; i--) {
      const item = awaitingPhysicalDisplay[i]!;
      if (sampleMs > (item.targetTick - 1) * 10) {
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
    secondary?.request(image);
    mark(picture.scene);
    const submitMs = now();
    const physical = collectDisplayedPhysical(simulationMs);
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
    return { scene: picture.scene, submitMs };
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
    if (cycle >= 100 && dispatched !== phase) {
      dispatched = phase;
      board.dispatch();
      board.reopen();
      board.resize();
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
          board.complete(n);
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
  ) {
    if (!event.isTrusted || !board || finishing) return;
    const id = ++input;
    const receiptMs = now();
    const eventMs = event.timeStamp + offset;
    const inputKind = kind === "release" ? "press" : kind;
    const coords =
      cssX !== undefined && cssY !== undefined ? { cssX, cssY } : {};
    log(
      "input",
      { input: id, inputKind, eventType: event.type, eventMs, ...coords },
      receiptMs,
    );
    const outcome = board.input(kind, boardX, boardY, delta);
    if (outcome.accepted) {
      log("accept", { input: id }, now());
      pendingResponses.push(id);
      if (outcome.physicalTick !== undefined) {
        awaitingEligible.push({ input: id, targetTick: outcome.physicalTick });
      }
      if (outcome.external) {
        setTimeout(() => {
          if (!finishing) log("external", { input: id }, now());
        }, 60);
      }
    }
    if (!coldReleased) void flush().catch(console.error);
  }

  function coords(e: MouseEvent) {
    const r = canvas.getBoundingClientRect();
    const cssX = e.clientX - r.left;
    const cssY = e.clientY - r.top;
    const w = board?.width ?? canvas.width;
    const h = board?.height ?? canvas.height;
    return [cssX, cssY, (cssX * w) / r.width, (cssY * h) / r.height] as const;
  }

  canvas.addEventListener("pointerdown", (e) => {
    const [cx, cy, bx, by] = coords(e);
    handle("press", e, cx, cy, bx, by);
  });
  canvas.addEventListener("pointerup", (e) => {
    const [cx, cy, bx, by] = coords(e);
    handle("release", e, cx, cy, bx, by);
  });
  canvas.addEventListener("pointermove", (e) => {
    const [cx, cy, bx, by] = coords(e);
    handle("move", e, cx, cy, bx, by);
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
  board = measuredBoard(fork);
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
  requestAnimationFrame(frame);
}
