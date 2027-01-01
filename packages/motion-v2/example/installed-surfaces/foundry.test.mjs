import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  beginRefit,
  cellSourcesAt,
  createTimedWorld,
  displayDevice,
  pictureSurface,
  cut,
  emptyFit,
  fadeAt,
  finishRefit,
  mapCut,
  presenter,
  Region,
  restore,
  sampleInkPatch,
} from "@promptctl/candymotion";
import { loadRapier } from "@promptctl/candymotion/rapier";
import { BOARD_GEOMETRY, createFoundryBoard } from "./build/board.js";
import {
  createAlternateFont,
  createFoundryFont,
  perforatedBacking,
} from "./build/fonts.js";

const fork = await loadRapier();
const hostMs = (value) => ({ unit: "host ms", value });
const px = (value) => ({ unit: "px", value });
const near = (a, b, eps = 1e-9) =>
  assert.ok(Math.abs(a - b) <= eps, `expected ${a} ≈ ${b} (±${eps})`);

const evidence = {
  generatedAt: new Date().toISOString(),
  authors: {},
  checks: {},
  x35Comparison: {
    calibrationStatus: "unverified-headless",
    reason:
      "Headless Node installation run exercises accepted physics, completed-picture picking, retained ink, and deterministic timing without a calibrated 120 Hz / 60 Hz hardware display capture; MVP X35 visible-frame pacing remains explicitly unverified until measured on the reference machine.",
    thresholds: {
      minFreshFps: 60,
      p95InputToAcceptanceMs: 8,
      p99InputToAcceptanceMs: 16.67,
      p95InputToVisibleMs: 33.34,
      p99InputToVisibleMs: 50,
    },
  },
};

function physicalSignature(scene) {
  return {
    tick: scene.tick,
    backlog: scene.backlog,
    remainderMs: scene.remainderMs,
    trayCount: scene.trayCount,
    waitingCount: scene.waitingCount,
    wakeTick: scene.wakeTick,
    wakeCause: scene.wakeCause,
    ledger: scene.ledger.map(({ sequence, routeId, key, bay, tick, handlerTag }) => ({
      sequence,
      routeId,
      key,
      bay,
      tick,
      handlerTag,
    })),
    carriers: scene.carriers.map((c) => ({
      routeId: c.routeId,
      status: c.status,
      bodyLife: c.bodyLife,
      slotIndex: c.slotIndex,
      x: c.x,
      y: c.y,
      angle: c.angle,
      vx: c.vx,
      vy: c.vy,
      spin: c.spin,
      sleeping: c.sleeping,
    })),
  };
}

function projectCorner(board, camera, routeId, cornerX = -0.14, cornerY = 0.08) {
  const scene = board.read();
  const carrier = scene.carriers.find((c) => c.routeId === routeId);
  assert.ok(carrier, `missing carrier ${routeId}`);
  const c = Math.cos(carrier.angle);
  const s = Math.sin(carrier.angle);
  const wx = carrier.x + cornerX * c - cornerY * s;
  const wy = carrier.y + cornerX * s + cornerY * c;
  const pt = board.projectWorld(camera, [wx, wy, BOARD_GEOMETRY.cardZ]);
  assert.ok(pt, `could not project ${routeId} in ${camera}`);
  return pt;
}

test("§14.1 live hold, resize, stripe, refit, surviving vs recycled admission, detached keyboard, disabled refusal, and reduced motion (both authors)", () => {
  for (const variant of ["text", "emblem"]) {
    const font = variant === "text" ? createFoundryFont() : createAlternateFont();
    const overviewViewport =
      variant === "text"
        ? { width: px(760), height: px(420), focalLength: px(560) }
        : { width: px(640), height: px(360), focalLength: px(500) };
    const commandProvider =
      variant === "emblem"
        ? Object.freeze({
            name: "alternate-emblem-sorter",
            defaultHandlerTag: "emblem-sort-v1",
            commandName: (spec) => `Sort ${spec.emblem} -> ${spec.destination}`,
            effectName: (spec) => `sort:${spec.id}`,
          })
        : undefined;
    const board = createFoundryBoard(fork, {
      variant,
      font,
      commandProvider,
      overviewViewport,
      columns: variant === "text" ? 6 : 8,
    });
    try {
      // Advance a few ticks so tags are actively swinging.
      assert.equal(board.advance(4).accepted, true);
      board.submitPicture("overview", true);
      board.submitPicture("detail", true);

      const initial = board.read();
      // Adjacent identical "A" routes on different admissions!
      const [firstA, secondA, thirdRoute, fourthRoute] = initial.carriers;
      assert.equal(firstA.key, "A");
      assert.equal(secondA.key, "A");
      assert.notEqual(firstA.routeId, secondA.routeId);
      assert.notEqual(firstA.placementIdentity, secondA.placementIdentity);

      if (variant === "text") {
        // Verify accented cluster e\u0301 has separate base + accent patches and wide 界 occupies 2 cells.
        const accented = initial.carriers.find((c) => c.key === "e\u0301");
        assert.ok(accented?.layout);
        const accentedCluster = accented.layout.clusters.find((c) => c.text === "e\u0301");
        assert.ok(accentedCluster);
        assert.equal(
          new Set(accentedCluster.patches.map((p) => p.artwork)).size >= 2,
          true,
          "accented cluster must have separate base and accent patches",
        );
        const wide = initial.carriers.find((c) => c.key === "界");
        assert.ok(wide?.layout);
        const wideCluster = wide.layout.clusters.find((c) => c.text === "界");
        assert.equal(wideCluster?.columns, 2);
      } else {
        assert.ok(firstA.emblemRegion, "author 2 must supply direct vector emblem");
        assert.equal(firstA.layout, undefined, "author 2 uses direct artwork with no string");
      }

      // Perforated backing: hit on solid backing blocks; hit through central aperture reaches rear bay!
      const solidBackingPt = board.projectWorld("overview", [
        -1.45,
        BOARD_GEOMETRY.backingOriginY,
        BOARD_GEOMETRY.backingZ,
      ]);
      assert.ok(solidBackingPt);
      assert.equal(board.pick("overview", solidBackingPt).kind, "blocked");
      // Lower central aperture sits below the hanging cards and exposes the rear bay!
      const aperturePt = board.projectWorld("overview", [
        0,
        BOARD_GEOMETRY.backingOriginY + BOARD_GEOMETRY.apertureOffsetY,
        BOARD_GEOMETRY.backingZ,
      ]);
      assert.ok(aperturePt);
      const rearHit = board.pointerDown("overview", 99, aperturePt);
      assert.equal(rearHit.kind, "rear-bay");
      assert.equal(rearHit.activation?.kind, "completed");

      // Pending (uncompleted) picture must not alter hits on the currently displayed picture!
      const displayedBeforeMove = projectCorner(board, "overview", firstA.routeId, 0, 0);
      assert.equal(board.advance(2).accepted, true);
      const pendingPic = board.submitPicture("overview", false);
      const hitWhilePending = board.pick("overview", displayedBeforeMove);
      assert.equal(hitWhilePending.kind, "surface");
      assert.equal(board.completePicture("overview", pendingPic), true);

      // Focus first A and hold its corner in BOTH overview (pointer 1) and close-up detail (pointer 2)!
      assert.equal(board.selectRoute(firstA.routeId), true);
      board.submitPicture("detail", true);
      const heldCorner = projectCorner(board, "overview", firstA.routeId, -0.12, 0.06);
      const down = board.pointerDown("overview", 1, heldCorner);
      assert.equal(down.kind, "surface");
      assert.equal(down.routeId, firstA.routeId);
      const detailCorner = projectCorner(board, "detail", firstA.routeId, 0.06, -0.04);
      const detailDown = board.pointerDown("detail", 2, detailCorner);
      assert.equal(detailDown.kind, "surface");
      assert.equal(detailDown.routeId, firstA.routeId);
      assert.equal(board.read().pickedMark?.camera, "detail");
      // Losing capture on detail pointer leaves overview hold intact!
      const detailCancelled = board.pointerCancel("detail", 2);
      assert.equal(detailCancelled?.reason, "capture lost");
      assert.equal(detailCancelled?.click, false);
      assert.equal(board.read().heldRouteId, firstA.routeId);
      const vel = board.carrierPointVelocity(firstA.routeId, 0, 0.1);
      assert.ok(vel && Number.isFinite(vel.xPerSecond) && Number.isFinite(vel.yPerSecond));
      const heldIdentityBefore = board
        .read()
        .carriers.find((c) => c.routeId === firstA.routeId).placementIdentity;

      // Narrow the window while it swings, vary the material stripe, and change the surviving command handler.
      assert.equal(board.advance(3).accepted, true);
      board.resize(
        "overview",
        { width: px(410), height: px(320), focalLength: px(320) },
        { x: 0, y: 0, scale: 1 },
        variant === "text" ? 5 : 8,
      );
      const stripeBefore = board
        .read()
        .carriers.find((c) => c.routeId === firstA.routeId).stripeMaterial;
      board.setStripeOrigin(0.0625);
      const stripeAfter = board
        .read()
        .carriers.find((c) => c.routeId === firstA.routeId).stripeMaterial;
      assert.notEqual(stripeBefore, stripeAfter);

      const updatedTag = variant === "text" ? "foundry-dispatch-v2" : "emblem-sort-v2";
      board.replaceCommandHandler(firstA.routeId, updatedTag);

      // Refit another row during the hold — surviving held carrier and refitted row keep their placement identities!
      if (variant === "text") {
        const thirdIdentityBefore = board
          .read()
          .carriers.find((c) => c.routeId === thirdRoute.routeId).placementIdentity;
        const refitted = board.refitRowLabel(thirdRoute.routeId, " e\u0301·R2");
        assert.ok(refitted, "refitRowLabel must return the surviving placement");
        assert.equal(refitted.identity, thirdIdentityBefore);
        assert.equal(refitted.ink.routeId, thirdRoute.routeId);
      }
      const heldIdentityAfter = board
        .read()
        .carriers.find((c) => c.routeId === firstA.routeId).placementIdentity;
      assert.equal(heldIdentityAfter, heldIdentityBefore);

      // Complete the displayed press on the surviving action -> dispatches with the UPDATED handler once!
      const up = board.pointerUp("overview", 1, true);
      assert.equal(up?.activation?.kind, "completed");
      const afterFirst = board.read();
      assert.equal(afterFirst.trayCount, 1);
      assert.equal(afterFirst.ledger[0].routeId, firstA.routeId);
      assert.equal(afterFirst.ledger[0].handlerTag, updatedTag);
      const dispatchEffects = () =>
        board.effects().filter((e) => !e.name.startsWith("inspect:"));
      assert.equal(dispatchEffects().length, 1);
      if (variant === "emblem") {
        assert.equal(dispatchEffects()[0].name, `sort:${firstA.routeId}`);
      }

      // Advance so the dropped carrier visibly moves toward the tray and remaining queue shifts.
      assert.equal(board.advance(10).accepted, true);
      board.submitPicture("overview", true);
      board.submitPicture("detail", true);

      // Repeat after recycling second A's original admission (SAME key "A", wording, bounds) -> NO dispatch!
      const secondCorner = projectCorner(board, "overview", secondA.routeId, -0.08, 0.04);
      const downRecycled = board.pointerDown("overview", 2, secondCorner);
      assert.equal(downRecycled.kind, "surface");
      assert.equal(downRecycled.routeId, secondA.routeId);
      board.recycleAdmission(secondA.routeId, "recycled-same-key-A");
      const upRecycled = board.pointerUp("overview", 2, true);
      assert.equal(upRecycled?.activation?.kind, "refused");
      assert.equal(board.read().trayCount, 1, "recycled admission must not dispatch");
      assert.equal(dispatchEffects().length, 1);

      // Detach BOTH pictures and issue a separate keyboard dispatch on a surviving route!
      board.invalidatePicture("overview");
      board.invalidatePicture("detail");
      assert.equal(board.pictureOf("overview"), undefined);
      assert.equal(board.pictureOf("detail"), undefined);
      assert.equal(board.selectRoute(secondA.routeId), true);
      const kbActivation = board.pressKey("Enter");
      assert.equal(kbActivation?.kind, "completed");
      assert.equal(board.read().trayCount, 2);
      assert.equal(board.read().ledger[1].routeId, secondA.routeId);
      assert.equal(dispatchEffects().length, 2);

      // Disable a route and verify activation refuses cleanly.
      board.setAvailability(fourthRoute.routeId, false);
      const disabledAct = board.dispatchAccessible(fourthRoute.routeId);
      assert.equal(disabledAct?.kind, "unavailable");
      assert.equal(board.read().trayCount, 2);

      // Return with decorative motion disabled: ledger matches accepted departures and commands remain available.
      board.setReducedMotion(true);
      board.submitPicture("overview", true);
      board.submitPicture("detail", true);
      const reduced = board.read();
      assert.equal(reduced.reducedMotion, true);
      assert.equal(reduced.ledger.length, 2);
      assert.equal(board.highlightOpacity(50, 200).opacity, 0);
      assert.equal(board.highlightOpacity(50, 200).active, false);
      // Remaining available route still dispatches cleanly!
      assert.equal(board.selectRoute(thirdRoute.routeId), true);
      const thirdAct = board.dispatchSelected();
      assert.equal(thirdAct?.kind, "completed");
      assert.equal(board.read().trayCount, 3);

      evidence.authors[variant] = {
        fontName: font.name,
        commandProvider: board.commandProvider.name,
        routes: initial.carriers.map((c) => c.routeId),
        ledgerAfterCheck1: board.read().ledger,
        effectsCount: dispatchEffects().length,
      };
    } finally {
      board.dispose();
    }
  }
  evidence.checks.check1 = "passed";
});

test("§14.1b reentrant activation inside onEffect refuses duplicate dispatch while adjacent A dispatches cleanly", () => {
  let effectCalls = 0;
  let reentrantResult;
  let board;
  board = createFoundryBoard(fork, {
    variant: "text",
    onEffect(_effectName, routeId) {
      effectCalls++;
      if (effectCalls === 1) {
        reentrantResult = board.dispatchAccessible(routeId);
      }
    },
  });
  try {
    assert.equal(board.selectRoute("route-a-north"), true);
    const first = board.dispatchSelected();
    assert.equal(first?.kind, "completed");
    assert.equal(reentrantResult?.kind, "unavailable");
    assert.equal(effectCalls, 1);
    const afterFirst = board.read();
    assert.equal(afterFirst.ledger.length, 1);
    assert.equal(afterFirst.ledger[0].sequence, 1);
    assert.equal(afterFirst.ledger[0].routeId, "route-a-north");

    // Adjacent identical "A" route still dispatches cleanly as sequence 2!
    assert.equal(board.selectRoute("route-a-east"), true);
    const second = board.dispatchSelected();
    assert.equal(second?.kind, "completed");
    assert.equal(effectCalls, 2);
    const afterSecond = board.read();
    assert.equal(afterSecond.ledger.length, 2);
    assert.equal(afterSecond.ledger[1].sequence, 2);
    assert.equal(afterSecond.ledger[1].routeId, "route-a-east");
  } finally {
    board.dispose();
  }
});

test("§14.2 late Rapier refusal at 25 ms, zero-time retry with changed input vs uninterrupted run, interrupted fit & device handoff, retained print through disposal, and continuation", () => {
  // 1. Late refusal at 25 ms (1×, 10 ms step): 1 accepted tick, 1 owed tick, 5 ms remainder.
  let vetoActive = true;
  const vetoed = createFoundryBoard(fork, {
    variant: "text",
    refuseOnTick: (tick) => vetoActive && tick === 2,
  });
  const uninterrupted = createFoundryBoard(fork, { variant: "text" });
  try {
    const startSteps = vetoed.read().nativeSteps;
    const prefix = vetoed.elapse(hostMs(25));
    assert.equal(prefix.accepted, false);
    assert.equal(prefix.completed, 1);
    const held = vetoed.read();
    assert.equal(held.tick, 1);
    assert.equal(held.backlog, 1);
    assert.equal(held.remainderMs, "5");
    assert.ok(held.nativeSteps >= startSteps + 2, "must have run real proposed Rapier step before veto");
    assert.equal(held.trayCount, 0, "no speculative release");
    assert.equal(vetoed.effects().length, 0, "no duplicate host effect");

    // Change an admitted physical input BEFORE zero-time retry!
    const targetRoute = held.carriers[0].routeId;
    assert.equal(vetoed.strikeCarrier(targetRoute, 0.9, -0.2).accepted, true);
    vetoActive = false;
    const retried = vetoed.elapse(hostMs(0));
    assert.equal(retried.accepted, true);
    assert.equal(retried.completed, 1);
    assert.equal(vetoed.read().tick, 2);
    assert.equal(vetoed.read().backlog, 0);
    assert.equal(vetoed.read().remainderMs, "5");

    // Uninterrupted control: tick 1, same admitted input at tick 1 boundary, then tick 2!
    assert.equal(uninterrupted.elapse(hostMs(10)).accepted, true);
    assert.equal(uninterrupted.strikeCarrier(targetRoute, 0.9, -0.2).accepted, true);
    assert.equal(uninterrupted.elapse(hostMs(15)).accepted, true);
    assert.deepEqual(
      physicalSignature(vetoed.read()),
      physicalSignature(uninterrupted.read()),
    );

    // Continue both for 8 more ticks and confirm full trajectory parity.
    assert.equal(vetoed.advance(8).accepted, true);
    assert.equal(uninterrupted.advance(8).accepted, true);
    assert.deepEqual(
      physicalSignature(vetoed.read()),
      physicalSignature(uninterrupted.read()),
    );

    // 2. Separately interrupt a fit: stale request must return { kind: "stale" } and keep prior valid fit.
    const baseFit = emptyFit();
    const s1 = Symbol("row-1");
    const s2 = Symbol("row-2");
    const p1 = beginRefit(baseFit);
    const firstValid = finishRefit(
      p1,
      p1.request,
      [{ source: s1, destination: { x: 0, y: 0 }, ink: "valid-1" }],
      (x) => x,
    );
    assert.equal(firstValid.kind, "fitted");
    const interrupted = beginRefit(firstValid.fit);
    const newer = beginRefit(interrupted);
    // Old fit arrives late -> stale!
    const staleRes = finishRefit(
      newer,
      interrupted.request,
      [{ source: s1, destination: { x: 99, y: 0 }, ink: "stale" }],
      (x) => x,
    );
    assert.equal(staleRes.kind, "stale");
    // Repaired newer fit publishes atomically as one publication, preserving s1's identity!
    const repaired = finishRefit(
      newer,
      newer.request,
      [
        { source: s1, destination: { x: 10, y: 0 }, ink: "repaired-1" },
        { source: s2, destination: { x: 20, y: 0 }, ink: "repaired-2" },
      ],
      (x) => x,
    );
    assert.equal(repaired.kind, "fitted");
    assert.equal(repaired.fit.placements[0].identity, firstValid.fit.placements[0].identity);

    // 3. Separately interrupt a device handoff: pending submission invalidated -> pre-loss hit stays invalid, recovery without effect replay.
    vetoed.submitPicture("overview", true);
    const preLossPt = projectCorner(vetoed, "overview", targetRoute, 0, 0);
    const preLossHit = vetoed.pick("overview", preLossPt);
    assert.equal(preLossHit.kind, "surface");
    const pendingTicket = vetoed.submitPicture("overview", false);
    vetoed.invalidatePicture("overview");
    assert.equal(vetoed.completePicture("overview", pendingTicket), false);
    // Pre-loss displayed action must report invalidated and never fire an effect!
    const staleAct = preLossHit.action.activate(vetoed.world, () => {
      throw Error("effect must not run on invalidated pre-loss hit");
    });
    assert.equal(staleAct.kind, "invalidated");
    assert.equal(vetoed.effects().length, 0);
    // Recover latest complete drawing cleanly.
    vetoed.submitPicture("overview", true);
    assert.ok(vetoed.pictureOf("overview"));
    assert.equal(vetoed.effects().length, 0);

    // 4. Preserve a retained print (text layout + vector ring cut) through font provider retirement!
    const retainedLayout = vetoed.read().carriers[0].layout;
    assert.ok(retainedLayout);
    const sampleCluster = retainedLayout.clusters.find((c) => c.patches.length > 0);
    assert.ok(sampleCluster);
    const samplePt = sampleCluster.patches[0].vertices[0];
    const beforeRetirePatch = sampleInkPatch(sampleCluster.patches[0], samplePt.x, samplePt.y);
    const beforeRetireSources = cellSourcesAt(retainedLayout, samplePt.x, samplePt.y);
    vetoed.font.retire();
    assert.equal(vetoed.font.retired, true);
    assert.deepEqual(
      sampleInkPatch(sampleCluster.patches[0], samplePt.x, samplePt.y),
      beforeRetirePatch,
    );
    assert.deepEqual(
      cellSourcesAt(retainedLayout, samplePt.x, samplePt.y),
      beforeRetireSources,
    );
    // Direct vector ring cut correspondence survives independently.
    const ringFrame = Symbol("ring");
    const splitFrame = Symbol("split-ring");
    const ringFace = { id: Symbol("ring-face"), representation: ringFrame, domain: "face" };
    const ring = perforatedBacking(ringFrame, 2, 2, 1, 1);
    const parts = cut(ring, { frame: ringFrame, x: 0, y: -3 }, { frame: ringFrame, x: 0, y: 3 });
    assert.equal(parts.length, 2);
    const corr = mapCut(ringFace, splitFrame, parts);
    const leftMapped = corr.pieces
      .map((piece) =>
        corr.sourceAt({
          face: piece.front,
          local: { frame: splitFrame, x: -1.5, y: 0 },
        }),
      )
      .find((hit) => hit !== undefined);
    assert.ok(leftMapped && leftMapped !== "new surface");
    assert.equal(leftMapped.face.id, ringFace.id);
    assert.equal(leftMapped.local.x, -1.5);
    const wall = corr.pieces[0].walls[0];
    assert.ok(wall);
    assert.equal(
      corr.sourceAt({
        face: wall.face,
        local: {
          frame: splitFrame,
          x: (wall.start.x + wall.end.x) / 2,
          y: (wall.start.y + wall.end.y) / 2,
        },
      }),
      "new surface",
    );

    // 5. Unsupported native continuation reports the responsible participant; supported pure continuation restores cleanly!
    const unsupported = vetoed.world.checkpoint({
      guarantee: "exact",
      version: "signal-foundry-1",
    });
    assert.equal(unsupported.accepted, false);
    assert.equal(unsupported.cause, "continuation unavailable");
    assert.equal(unsupported.target, vetoed.rigidActuation);

    // Supported continuation on a fresh pure timed world with fresh bindings:
    const pureScope = Symbol("pure-ledger");
    const pureWorld = createTimedWorld(pureScope, { unit: "simulation ms", value: 10 });
    const countRef = pureWorld.install({ id: Symbol("dispatches"), initial: 2 }).result;
    assert.equal(pureWorld.set(countRef, 3).accepted, true);
    const saved = pureWorld.checkpoint({ guarantee: "exact", version: "foundry-ledger-v1" });
    assert.equal(saved.accepted, true);
    pureWorld.dispose();
    const restoredScope = Symbol("restored-ledger");
    const resumed = restore(saved.result, restoredScope, "foundry-ledger-v1", (d, pair) => {
      const freshCount = pair(countRef, d.install({ id: Symbol("fresh-dispatches"), initial: 0 }));
      return [freshCount];
    });
    assert.equal(resumed.accepted, true);
    const { world: nextWorld, bindings: [freshCountRef] } = resumed.result;
    assert.equal(nextWorld.read(freshCountRef).result, 3);
    nextWorld.dispose();

    evidence.checks.check2 = {
      status: "passed",
      refusedTick: held.tick,
      owedTicks: held.backlog,
      remainderMs: held.remainderMs,
      nativeStepsAtRefusal: held.nativeSteps,
      unsupportedCause: unsupported.cause,
    };
  } finally {
    vetoed.dispose();
    uninterrupted.dispose();
  }
});

test("§14.3 exact 22.5 ms across zero/one/two/irregular views × 1×/.045×/switch rates for both authors", () => {
  const schedules = [
    {
      name: "1x",
      run(board) {
        return board.elapse(hostMs(22.5));
      },
      expectedRateAfter: 1,
    },
    {
      name: "0.045x",
      run(board) {
        assert.equal(board.setRate(0.045).accepted, true);
        return board.elapse(hostMs(500));
      },
      expectedRateAfter: 0.045,
    },
    {
      name: "switch",
      run(board) {
        assert.equal(board.elapse(hostMs(9)).accepted, true);
        assert.equal(board.setRate(0.045).accepted, true);
        return board.elapse(hostMs(300));
      },
      expectedRateAfter: 0.045,
    },
  ];
  const viewModes = ["zero", "one", "two", "irregular"];
  const matrixSummary = {};

  for (const variant of ["text", "emblem"]) {
    let baseline;
    const presentationLog = [];

    for (const viewMode of viewModes) {
      for (const schedule of schedules) {
        let vetoActive = true;
        const board = createFoundryBoard(fork, {
          variant,
          recordReceipts: true,
          refuseOnTick: (tick) => vetoActive && tick === 2,
        });
        try {
          if (viewMode === "zero") {
            board.invalidatePicture("overview");
            board.invalidatePicture("detail");
          } else if (viewMode === "one") {
            board.invalidatePicture("detail");
          }
          if (viewMode === "irregular") {
            // Detach through refusal and retry!
            board.invalidatePicture("overview");
            board.invalidatePicture("detail");
          }

          const refused = schedule.run(board);
          assert.equal(refused.accepted, false, `${variant}/${viewMode}/${schedule.name} must refuse tick 2`);
          assert.equal(refused.completed, 1);
          const atRefusal = board.read();
          assert.equal(atRefusal.tick, 1);
          assert.equal(atRefusal.backlog, 1);
          assert.equal(atRefusal.remainderMs, "2.5");

          // Change the same admitted physical input and retry with zero new time!
          const targetId = atRefusal.carriers[0].routeId;
          assert.equal(board.strikeCarrier(targetId, 0.75, 0).accepted, true);
          vetoActive = false;
          const retried = board.elapse(hostMs(0));
          assert.equal(retried.accepted, true);
          assert.equal(retried.completed, 1);
          assert.equal(board.read().tick, 2);
          assert.equal(board.read().backlog, 0);
          assert.equal(board.read().remainderMs, "2.5");

          // Reattach irregular views after retry; check host deadline at its own rate.
          if (viewMode === "irregular" || viewMode === "two") {
            board.submitPicture("overview", true);
            board.submitPicture("detail", true);
          } else if (viewMode === "one") {
            board.submitPicture("overview", true);
          }

          const wake = board.wake;
          assert.ok(wake, "swinging carrier should request next simulation wake");
          assert.equal(wake.tick.value, 3);
          // Remaining to tick 3 is 7.5 ms sim time -> 7.5 ms at 1x, 7.5/0.045 = 166.667 ms at 0.045x!
          const expectedDelay = 7.5 / schedule.expectedRateAfter;
          near(wake.delay.value, expectedDelay, 0.01);

          // Record presentation instant separately from simulation history.
          presentationLog.push({
            variant,
            viewMode,
            schedule: schedule.name,
            simTick: board.read().tick,
            hostDelayMs: Number(wake.delay.value.toFixed(3)),
            presentedViews:
              (board.pictureOf("overview") ? 1 : 0) +
              (board.pictureOf("detail") ? 1 : 0),
          });

          // Dispatch route 0 via the resolved command in all runs and advance 3 ticks.
          assert.equal(board.selectRoute(targetId), true);
          assert.equal(board.dispatchSelected()?.kind, "completed");
          assert.equal(board.advance(3).accepted, true);

          const sig = physicalSignature(board.read());
          const receipts = board.receipts();
          assert.ok(receipts.length > 0, "verification must record accepted intervals");
          if (!baseline) {
            baseline = { sig, receipts };
          } else {
            assert.deepEqual(sig, baseline.sig, `mismatch in ${variant}/${viewMode}/${schedule.name}`);
            assert.deepEqual(receipts, baseline.receipts);
          }
        } finally {
          board.dispose();
        }
      }
    }
    matrixSummary[variant] = {
      combinationsVerified: viewModes.length * schedules.length,
      presentationLog,
    };
  }
  evidence.checks.check3 = { status: "passed", matrixSummary };
});

test("§14.4 reattach image, highlight expiry over sleeping carriers, 360,000 quiet ticks + strike, and reverse disposal order", () => {
  const board = createFoundryBoard(fork, { variant: "text" });
  let settledTick = 0;
  try {
    // [LAW:behavior-not-structure] Release East Pier, then Relay Gate while
    // the queue is closing. Two ledger entries alone cannot prove either landed.
    assert.equal(board.advance(20).accepted, true);
    const initial = board.read().carriers;
    assert.equal(initial.length, 5);
    assert.ok(initial.every((c) => Math.abs(c.angle) > 0.01));
    const [north, east, relay] = initial;
    assert.equal(board.dispatchAccessible(east.routeId)?.kind, "completed");
    assert.equal(board.advance(50).accepted, true);
    assert.equal(board.selectRoute(relay.routeId), true);
    assert.equal(board.pressKey("Enter")?.kind, "completed");
    assert.equal(board.advance(300).accepted, true);
    const pair = board.read();
    assert.deepEqual(pair.ledger.map((entry) => entry.routeId), [east.routeId, relay.routeId]);
    assert.equal(pair.selectedRouteId, north.routeId);
    const waiting = pair.carriers.filter((c) => c.status === "waiting");
    assert.equal(waiting.length, 3);
    for (const [index, c] of waiting.entries()) {
      near(c.anchorX, initial[index + 1].anchorX, 0.01);
      assert.ok(Math.abs(c.angle) < Math.PI / 4 && Math.abs(c.spin) < 3);
    }
    const inTray = (c) =>
      Math.abs(c.x) < BOARD_GEOMETRY.trayHalfW &&
      c.y > BOARD_GEOMETRY.trayY && c.y < 0;
    assert.ok(inTray(pair.carriers[1]) && inTray(pair.carriers[2]));

    // Rapid sends must still leave five bodies on the tray floor or stacked.
    for (const c of waiting) {
      assert.equal(board.selectRoute(c.routeId), true);
      assert.equal(board.dispatchSelected()?.kind, "completed");
      assert.equal(board.advance(15).accepted, true);
    }
    // Step until every carrier settles and world.time.wake becomes undefined.
    let steps = 0;
    while (board.wake && steps < 600) {
      assert.equal(board.advance(10).accepted, true);
      steps += 10;
    }
    const settled = board.read();
    assert.equal(board.wake, undefined, "all tray carriers must settle to sleep");
    assert.ok(settled.carriers.every((c) => c.sleeping), "all carriers sleeping");
    assert.ok(settled.carriers.every(inTray));
    settledTick = settled.tick;

    // Reattach view and verify first reattached image reflects current accepted state.
    board.invalidatePicture("overview");
    board.submitPicture("overview", true);
    const reattached = board.pictureOf("overview");
    assert.ok(reattached && reattached.layers.length >= 5);

    // 200 ms presentation highlight over sleeping carriers (ages 0, 100, 200 ms -> 1, 0.5, 0).
    assert.equal(fadeAt(hostMs(0), hostMs(200)).opacity, 1);
    assert.equal(fadeAt(hostMs(100), hostMs(200)).opacity, 0.5);
    assert.equal(fadeAt(hostMs(200), hostMs(200)).opacity, 0);
    assert.equal(fadeAt(hostMs(200), hostMs(200)).active, false);

    // Skip midpoint and reattach after expiry -> zero flash, zero recurring draws, zero physical steps!
    const callbacks = [];
    const schedule = (fn) => {
      callbacks.push(fn);
      return () => {};
    };
    let draws = 0;
    const p1 = presenter(schedule, (age) => {
      draws++;
      const f = fadeAt(hostMs(age), hostMs(200));
      if (f.active) p1.request(age + 100);
    });
    p1.request(0);
    callbacks.shift()();
    p1.dispose();
    // Expired reattachment at age 200 ms draws once with active=false and schedules nothing further.
    const p2 = presenter(schedule, (age) => {
      draws++;
      assert.equal(fadeAt(hostMs(age), hostMs(200)).active, false);
    });
    p2.request(200);
    callbacks.pop()();
    p2.dispose();
    assert.equal(draws, 2);
    assert.equal(board.read().nativeSteps, settled.nativeSteps, "presentation fade must not step physics");

    // Skip 360,000 quiet ticks (1 full hour at 10 ms/tick) with ZERO native steps!
    const nativeBeforeQuiet = board.read().nativeSteps;
    assert.equal(board.advance(360_000).accepted, true);
    const afterQuiet = board.read();
    assert.equal(afterQuiet.tick, settledTick + 360_000);
    assert.equal(afterQuiet.nativeSteps, nativeBeforeQuiet, "360,000 quiet ticks must cost zero native steps");
    assert.equal(board.wake, undefined);

    // Strike the surviving carrier in the tray and observe its first affected interval!
    const target = afterQuiet.carriers[0];
    assert.equal(board.strikeCarrier(target.routeId, 2.4, 1.8).accepted, true);
    assert.equal(board.advance(1).accepted, true);
    const woken = board.read();
    assert.equal(woken.tick, settledTick + 360_000 + 1);
    assert.equal(woken.nativeSteps, nativeBeforeQuiet + 1);
    const wokenCarrier = woken.carriers.find((c) => c.routeId === target.routeId);
    assert.equal(wokenCarrier.sleeping, false);
    assert.ok(
      Math.hypot(wokenCarrier.vx, wokenCarrier.vy) > 0.5,
      "struck carrier must visibly move on first affected interval",
    );

    evidence.checks.check4 = {
      status: "passed",
      settledTick,
      quietTicksSkipped: 360_000,
      nativeStepsDuringQuiet: 0,
      wokenTick: woken.tick,
      wokenSpeed: Number(Math.hypot(wokenCarrier.vx, wokenCarrier.vy).toFixed(4)),
    };
  } finally {
    // Reverse disposal order check!
    board.dispose(true);
    const stats = board.cacheStats();
    assert.ok(stats.releases > 0, "retained cache must release on reverse disposal");
  }

  // Persist structured evidence artifact for clean-install verification.
  const evidenceDir = join(
    fileURLToPath(new URL(".", import.meta.url)),
    "evidence",
  );
  mkdirSync(evidenceDir, { recursive: true });
  writeFileSync(
    join(evidenceDir, "foundry-verification.json"),
    JSON.stringify(evidence, null, 2) + "\n",
  );
});

test("shared device loss retires both board views and recovers the latest accepted pictures", async () => {
  const board = createFoundryBoard(fork, { variant: "text" });
  const releases = [];
  let device;
  let finishUse;
  let submitted;
  const entered = new Promise((resolve) => { submitted = resolve; });
  const lastUse = new Promise((resolve) => { finishUse = resolve; });
  let generation = 0;
  const shared = displayDevice(({ defer, lose }) => {
    const id = ++generation;
    defer(() => { releases.push(id); });
    device = { id, lose };
    return device;
  }, (error) => { throw error; });
  const open = (camera) => shared.open(
    () => pictureSurface(board.pictureOf(camera).view),
    (target) => target,
  );
  const show = (surface, camera) => surface.present(() => ({
    picture: board.pictureOf(camera),
    submit(report) {
      assert.equal(report.displayed(), true);
      return { lastUse: undefined };
    },
  }));
  let overview, detail;
  try {
    [overview, detail] = await Promise.all([open("overview"), open("detail")]);
    assert.equal(generation, 1);
    await show(overview, "overview");
    await show(detail, "detail");
    const route = board.read().carriers[0].routeId;
    const point = projectCorner(board, "overview", route, 0, 0);
    const hit = overview.pick(point);
    assert.equal(hit.kind, "surface");
    assert.ok(hit.action);
    const pending = overview.present(() => ({
      picture: board.pictureOf("overview"),
      submit() {
        submitted();
        return { lastUse };
      },
    }));
    await entered;
    device.lose(Error("controlled shared display loss"));
    assert.equal((await overview.ended).kind, "device");
    assert.equal((await detail.ended).kind, "device");
    assert.equal(overview.pick(point).kind, "miss");
    assert.equal(hit.action.activate(board.world, () => undefined).kind, "invalidated");
    assert.deepEqual(releases, [], "backend still owns the pending submission");
    finishUse();
    assert.equal(await pending, false);
    assert.deepEqual(releases, [1]);

    assert.equal(board.advance(2).accepted, true);
    board.submitPicture("overview", true);
    board.submitPicture("detail", true);
    [overview, detail] = await Promise.all([open("overview"), open("detail")]);
    assert.equal(generation, 2);
    await show(overview, "overview");
    await show(detail, "detail");
    const fresh = overview.pick(projectCorner(board, "overview", route, 0, 0));
    assert.equal(fresh.kind, "surface");
    assert.equal(fresh.action.activate(board.world, () => undefined).kind, "completed");
    assert.equal(board.read().trayCount, 1);
  } finally {
    finishUse();
    overview?.dispose();
    detail?.dispose();
    board.dispose();
  }
  assert.deepEqual(releases, [1, 2]);
});
