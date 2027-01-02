import assert from "node:assert/strict";
import test from "node:test";
import {
  chooseDisplay,
  firstPictureGate,
  normalize,
  reduceCapture,
  sequence,
} from "./run.mjs";

test("the hardware target wins over the largest display and an undersized screen is unusable", () => {
  const fixed = {
    width: 2200,
    height: 1440,
    builtIn: false,
    scale: 1,
    refreshHz: 59.94,
    maximumHz: 60,
  };
  const reference = {
    width: 1600,
    height: 1000,
    builtIn: true,
    scale: 2,
    maximumHz: 120,
    refreshHz: 0,
  };
  assert.equal(chooseDisplay([fixed, reference], "reference120"), reference);
  assert.equal(chooseDisplay([reference, fixed], "fixed60"), fixed);
  assert.equal(
    chooseDisplay([{ ...reference, width: 1200 }], "reference120"),
    undefined,
  );
});

test("opening and a locator jointly start the cold probe, before any presentation", () => {
  const locator = { kind: "locator", x: 5, y: 28 };
  const open = { kind: "open" };
  for (const order of [
    [open, locator],
    [locator, open],
  ]) {
    const issued = [];
    const gate = firstPictureGate((point, actions) => {
      assert.equal(point, locator);
      for (const a of actions) issued.push(a.kind);
    });
    gate.observe(order[0]);
    assert.deepEqual(issued, []);
    gate.observe(order[1]);
    gate.observe(locator);
    assert.deepEqual(issued, ["key", "keyUp", "move", "press", "up", "wheel"]);
    for (const eventType of ["keydown", "pointermove", "pointerdown", "wheel"])
      gate.observe({ kind: "input", eventType });
    gate.observe({ kind: "osInput", inputKind: "up" });
    assert.equal(gate.released, false);
    gate.observe({ kind: "input", eventType: "pointerup" });
    assert.equal(gate.released, true);
  }
});

test("the active script spans the long queue and holds through each ten-second refit", () => {
  const steps = sequence(300000);
  assert.ok(steps.filter((e) => e.kind !== "keyUp").length >= 200);
  assert.deepEqual(
    steps,
    steps.toSorted((a, b) => a.at - b.at),
  );
  assert.equal(
    steps.filter((e) => e.kind === "wheel" && e.delta < 0 && e.at < 10000)
      .length,
    14,
  );
  for (let ms = 10000; ms < 300000; ms += 10000) {
    assert.equal(steps.findLast((e) => e.at < ms)?.kind, "press");
    assert.equal(steps.find((e) => e.at > ms)?.kind, "up");
  }
  assert.ok(steps.some((e) => e.at === 62223 && e.kind === "press"));
  assert.ok(steps.every((e) => [1, 25].includes(e.x)));
});

function rawCapture() {
  // Mach is 100 ms behind the Node clock. Keep an intentionally worse
  // calibration sample, a final offset check and two separate pointer edges.
  return [
    { kind: "clockSample", side: "start", sentMs: 180, ms: 190, machMs: 82 },
    {
      kind: "clockSample",
      side: "start",
      sentMs: 199.75,
      ms: 200.25,
      machMs: 100,
    },
    {
      kind: "clockSample",
      side: "end",
      sentMs: 1599.5,
      ms: 1600.5,
      machMs: 1500.125,
    },
    { kind: "open", ms: 210, offsetMs: 40, clockErrorMs: 0.25 },
    { kind: "clockCheck", ms: 1500, offsetMs: 40.25, clockErrorMs: 0.25 },
    {
      kind: "captureStarted",
      mach: true,
      ms: 80,
      display: 7,
      window: 8,
      refreshHz: 60,
    },
    { kind: "locator", mach: true, ms: 200, x: 5, y: 28 },
    {
      kind: "slots",
      mach: true,
      ms: Array.from({ length: 25 }, (_, i) => 900 + (i * 1000) / 60),
    },
    {
      kind: "present",
      mach: true,
      ms: 900.25,
      scene: "1",
      pixels: "a",
      status: "complete",
    },
    { kind: "captureStatus", mach: true, ms: 917, status: "idle" },
    {
      kind: "present",
      mach: true,
      ms: 950,
      scene: "2",
      pixels: "b",
      status: "complete",
    },
    {
      kind: "command",
      ms: 400,
      inputKind: "press",
      id: 11,
      cssX: 1,
      cssY: 1,
    },
    { kind: "command", ms: 450, inputKind: "up", id: 12, cssX: 1, cssY: 1 },
    { kind: "osInput", mach: true, ms: 301, inputKind: "press", id: 11 },
    { kind: "osInput", mach: true, ms: 351, inputKind: "up", id: 12 },
    {
      kind: "input",
      ms: 456,
      eventMs: 453,
      input: 2,
      inputKind: "press",
      eventType: "pointerup",
      cssX: 1,
      cssY: 1,
    },
    {
      kind: "input",
      ms: 405,
      eventMs: 402,
      input: 1,
      inputKind: "press",
      eventType: "pointerdown",
      cssX: 1,
      cssY: 1,
    },
    { kind: "captureStopped", mach: true, ms: 1501 },
    { kind: "processMemory", ms: 1200, gpuAttributed: false },
  ];
}

test("normalization correlates native time, OS delivery and trusted admission without filling gaps", () => {
  const raw = rawCapture();
  const { events, calibration, missing } = normalize(raw);
  assert.deepEqual(missing, []);
  assert.equal(calibration?.errorMs, 1.125);
  assert.ok(Math.abs((calibration?.hz ?? 0) - 60) < 1e-6);
  assert.deepEqual(
    events
      .filter((e) => e.kind === "input")
      .map((e) => [e.osId, e.ms, e.domMs, e.input]),
    [
      [11, 401, 405, 1],
      [12, 451, 456, 2],
    ],
  );
  assert.equal(events.find((e) => e.kind === "firstPicture")?.ms, 1000.25);
  assert.equal(events.filter((e) => e.kind === "opportunity").length, 25);
  assert.deepEqual(
    events.filter((e) => e.kind === "present").map((e) => e.slot),
    [0, 3],
  );
  assert.equal(events.find((e) => e.kind === "captureStatus")?.slot, 1);
  assert.equal(raw.find((e) => e.kind === "input")?.ms, 456);
});

test("an unhandled up, a misdirected down and missing end correlation retain the failures", () => {
  const raw = rawCapture().filter(
    (e) => e.kind !== "clockCheck" && e.eventType !== "pointerup",
  );
  const press = raw.find((e) => e.eventType === "pointerdown");
  assert.ok(press);
  press.cssX = 25;
  const { events, calibration, missing } = normalize(raw);
  assert.equal(calibration, undefined);
  assert.ok(missing.includes("OS and DOM counts differ for pointerup"));
  assert.ok(missing.includes("unmatched trusted pointerdown"));
  assert.ok(events.find((e) => e.kind === "input")?.unmatched);
});

test("an aimed route must match the accepted route on both pointer edges", () => {
  /** @type {Array<Record<string, unknown>>} */
  const raw = rawCapture().map((e) => ({ ...e, routeId: e.kind === "command" ? "east" : undefined }));
  raw.push({ kind: "accept", ms: 410, input: 1, routeId: "east" });
  const missingUp = normalize(raw).missing;
  assert.ok(missingUp.includes("aimed Foundry route was not pressed"));
  const up = { kind: "accept", ms: 460, input: 2 };
  assert.ok(normalize([...raw, { ...up, routeId: "west" }]).missing.includes("aimed Foundry route was not pressed"));
  assert.ok(!normalize([...raw, { ...up, routeId: "east" }]).missing.includes("aimed Foundry route was not pressed"));
});

test("incidental pointer movement cannot borrow a command or change the board unnoticed", () => {
  const raw = rawCapture();
  raw.push(
    { kind: "command", ms: 500, inputKind: "move", id: 13, cssX: 20, cssY: 30 },
    { kind: "osInput", mach: true, ms: 401, inputKind: "move", id: 13 },
    { kind: "input", ms: 490, eventMs: 489, input: 3, inputKind: "move",
      eventType: "pointermove", cssX: 20, cssY: 30 },
    { kind: "input", ms: 505, eventMs: 502, input: 4, inputKind: "move",
      eventType: "pointermove", cssX: 20, cssY: 30 },
  );
  const clean = normalize(raw);
  assert.deepEqual(clean.missing, []);
  assert.equal(clean.events.find((e) => e.input === 3)?.kind, "incidentalInput");
  assert.equal(clean.events.find((e) => e.input === 4)?.osId, 13);
  const affected = normalize([...raw, { kind: "accept", ms: 491, input: 3 }]);
  assert.ok(affected.missing.includes("uncommanded movement affected measured board"));
  const lost = normalize(raw.filter((e) => e.kind !== "input" || e.input !== 4));
  assert.ok(lost.missing.includes("OS and DOM counts differ for pointermove"));
});

test("loss of display targeting and RSS-only attribution cannot certify the capture", () => {
  const { events, calibration, missing } = normalize(rawCapture());
  const report = reduceCapture(
    events,
    {
      host: "browser",
      mode: "fixed60",
      calibration,
      environment: { screen: { id: 9 }, dimensions: { id: 8 } },
    },
    missing,
  );
  assert.equal(report.status, "unverified");
  assert.equal(report.certified, false);
  assert.equal(report.calibrationStatus, "uncalibrated");
  assert.equal(report.calibration, null);
  assert.ok(
    report.missing.includes("selected display and captured window disagree"),
  );
  assert.ok(
    report.missing.includes("attributed GPU and shared WebKit memory"),
  );
});

test("a short OS-to-present trace reports the real response and the distinct lost slots", () => {
  const raw = [
    ...rawCapture(),
    { kind: "active", ms: 1000, name: "smoke", end: 1080 },
    { kind: "layout", ms: 995 },
    { kind: "prepare", ms: 996, scene: 1 },
    {
      kind: "submit",
      ms: 997,
      scene: 1,
      revision: 1,
      tick: 1,
      fingerprint: "art-a",
    },
    { kind: "command", ms: 1040, inputKind: "key", id: 13 },
    { kind: "osInput", mach: true, ms: 941, inputKind: "key", id: 13 },
    {
      kind: "input",
      ms: 1043,
      eventMs: 1042,
      input: 3,
      inputKind: "key",
      eventType: "keydown",
    },
    { kind: "accept", ms: 1045, input: 3 },
    { kind: "layout", ms: 1046 },
    { kind: "prepare", ms: 1047, scene: 2 },
    {
      kind: "submit",
      ms: 1048,
      scene: 2,
      revision: 2,
      tick: 6,
      fingerprint: "art-b",
      responses: [3],
    },
  ];
  const { events, calibration, missing } = normalize(raw);
  const report = reduceCapture(
    events,
    {
      host: "native",
      mode: "fixed60",
      calibration,
      environment: { screen: { id: 7 }, dimensions: { id: 8 }, smoke: true },
    },
    missing,
  );
  assert.equal(report.status, "unverified");
  assert.equal(report.certified, false);
  assert.equal(report.latency.admissionMs?.max, 2);
  assert.equal(report.latency.acceptanceMs?.max, 4);
  assert.equal(report.latency.visibleMs?.max, 9);
  assert.equal(report.phases[0].opportunities, 5);
  assert.equal(report.phases[0].uncaptured, 2);
  assert.equal(report.phases[0].missed, 3);
  assert.equal(report.presentations.repeated, 1);
});

test("refitting waits for a completed route before issuing the held press", {timeout: 5000}, async () => {
  const { boardServer } = await import("./workload.mjs");
  /** @type {Array<{ scene: number }>} */
  const aims = [];
  const { server, target } = boardServer(".", 8000, {
    ready: () => true, displayed: () => 0, gate: { released: true },
    record: event => aims.push(event), fromPage: assert.fail, stop: assert.fail,
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = "http://127.0.0.1:" + address.port + "/aim";
    const point = target({ kind: "press", x: 1 }, true, 3000);
    for (const targets of [null, { scene: 19, selected: "A", routes: [{ id: "A", x: 80, y: 43 }] }]) {
      assert.equal(aims.length, 0);
      const { id } = JSON.parse(await (await fetch(url)).text());
      const response = await fetch(url, { method: "POST", body: JSON.stringify({ id, targets }) });
      assert.equal(response.status, 200);
    }
    assert.deepEqual(await point, { cssX: 80, cssY: 43, routeId: "A" });
    assert.equal(aims.length, 1);
    assert.equal(aims[0]?.scene, 19);
    assert.deepEqual(await target({kind: "up"}, true), await point);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
