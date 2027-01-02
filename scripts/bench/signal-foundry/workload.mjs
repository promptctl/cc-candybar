// [LAW:one-source-of-truth] Installed content, input scheduling and live
// target selection belong to the workload, independent of the observing host.
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { receiveEffect } from "./effect.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
export const now = () => Number(process.hrtime.bigint()) / 1e6;
const run = (file, args, cwd = root) =>
  execFileSync(file, args, { encoding: "utf8", cwd }).trim();
export const domEvent = new Map([
  ["move", "pointermove"],
  ["press", "pointerdown"],
  ["up", "pointerup"],
  ["wheel", "wheel"],
  ["key", "keydown"],
]);

// [LAW:one-source-of-truth] Both hosts receive the same OS actions. A zero
// marker locates the blank canvas while the page holds its first picture.
export const probes = [
  { at: 0, kind: "key" },
  { at: 20, kind: "keyUp" },
  { at: 60, kind: "move", x: 1 },
  { at: 100, kind: "press", x: 1 },
  { at: 160, kind: "up", x: 1 },
  { at: 220, kind: "wheel", delta: -20 },
];

// Flush each trusted handler before polling the gate. Neither a scripted
// post nor the locator itself proves that an input reached the page.
export function firstPictureGate(drive) {
  const pending = new Set(
    probes.map((p) => domEvent.get(p.kind)).filter(Boolean),
  );
  let opened = false,
    locator,
    sent = false;
  return {
    observe(e) {
      if (e.kind === "open") opened = true;
      if (e.kind === "locator") locator = e;
      if (sent && e.kind === "input") pending.delete(e.eventType);
      if (opened && locator && !sent) {
        sent = true;
        drive(locator, probes);
      }
    },
    get released() {
      return sent && !pending.size;
    },
    get pending() {
      return [...pending];
    },
  };
}

export function sequence(duration) {
  const steps = [];
  const cycle = duration < 300000 ? 2000 : 10000;
  for (let base = 0; base < duration; base += cycle) {
    const add = (at, kind, x = 1, delta = 0, surface = "foundry") =>
      steps.push({ at: base + at, kind, x, delta, surface });
    add(250, "move", 25);
    add(450, "key");
    add(480, "keyUp");
    const workloadColumn = (base / cycle) % 2 ? 25 : 1;
    add(650, "move", workloadColumn, 0, "workload");
    add(850, "wheel", 1, -20);
    add(1100, "press", workloadColumn, 0, "workload");
    add(1150, "up", workloadColumn, 0, "workload");
    add(1400, "wheel", 1, 20);
    if (cycle === 10000) {
      add(1800, "key", 1, 0, "workload");
      add(1830, "keyUp", 1, 0, "workload");
      // Ten slow ticks take 2222.22 host ms. Move to the target before the
      // press so the browser does not synthesize an extra pointermove.
      add(2200, "move", 25);
      add(2223, "press", 25);
      add(2280, "up", 25);
      if (base === 0) {
        for (let i = 0; i < 26; i++)
          add(3000 + 180 * i, "wheel", 1, i < 13 ? -20 : 20);
      }
    }
    if (base + cycle < duration) {
      if (cycle === 10000) add(cycle - 170, "move", 1);
      add(cycle - 150, "press", 1);
      add(cycle + 50, "up", 1);
    }
  }
  return steps;
}

export function bundleInstalledBoard(scratch) {
  const pkgDir = join(root, "packages/motion-v2");
  const consumer = join(scratch, "consumer");
  mkdirSync(consumer);
  writeFileSync(join(consumer, "package.json"), '{"type":"module"}\n');
  function installArchive(directory) {
    const archive = run("npm", [
      "pack", "--silent", "--pack-destination", consumer, directory,
    ]).split("\n").at(-1);
    if (!archive) throw Error("failed to pack " + directory);
    run("npm", [
      "install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund",
      "./" + archive,
    ], consumer);
  }
  installArchive(pkgDir);
  // The application chooses the pinned solver. Install its archive beside
  // the core package so the measured board resolves the same public entry.
  const solver = realpathSync(join(pkgDir, "node_modules/@promptctl/rapier2d-compat"));
  const expected = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"))
    .devDependencies["@promptctl/rapier2d-compat"];
  const installed = JSON.parse(readFileSync(join(solver, "package.json"), "utf8"));
  if (installed.version !== expected) throw Error("unexpected Rapier version");
  installArchive(solver);
  const entry = join(consumer, "entry.ts");
  writeFileSync(
    entry,
    'import { startMeasuredBoardHost } from "./node_modules/@promptctl/candymotion/example/measured-board-host.ts";\nvoid startMeasuredBoardHost();\n',
  );
  run(
    join(root, "node_modules/.bin/esbuild"),
    [
      entry,
      "--bundle",
      "--format=esm",
      "--outfile=" + join(scratch, "board.js"),
    ],
    consumer,
  );
  return {
    package: JSON.parse(readFileSync(join(consumer, "node_modules/@promptctl/candymotion/package.json"), "utf8")).version,
    rapier: installed.version,
    bundleSha256: createHash("sha256").update(readFileSync(join(scratch, "board.js"))).digest("hex"),
  };
}

// [LAW:one-source-of-truth] Both drivers use the installed page's completed
// targets and the same CSS coordinates. Only the input transport differs.
export function boardServer(scratch, duration, { ready, displayed, gate, record, fromPage, stop }) {
  let aimWaiter, aimPending, pressedPoint, serial = 0;
  // [LAW:effects-at-boundaries] A long poll requests the last completed
  // picture only for an impending aim. Moving tags cannot use cached centers.
  function deliverAim() {
    if (!aimWaiter || !aimPending) return;
    const waiter = aimWaiter;
    aimWaiter = undefined;
    waiter.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    waiter.end(JSON.stringify({ id: aimPending.id }));
  }
  function requestAim(timeoutMs) {
    const id = ++serial;
    const pending = Promise.withResolvers();
    const timeout = setTimeout(() => {
      if (aimPending?.id === id) aimPending = undefined;
      pending.reject(Error("displayed target unavailable"));
    }, timeoutMs);
    aimPending = { id, resolve: pending.resolve };
    deliverAim();
    return pending.promise.finally(() => clearTimeout(timeout));
  }
  async function target(a, liveTargets, waitMs = 1000) {
    const workload = a.kind === "wheel" || a.surface === "workload";
    let route;
    if (liveTargets && !workload && (a.kind === "move" || a.kind === "press")) {
      // A resize invalidates the completed picture. Only query again while
      // no live target exists. No input has been issued at this point.
      const deadline = now() + waitMs;
      let targets;
      do {
        targets = await requestAim(deadline - now());
      } while (!targets?.routes.length && now() < deadline);
      route = a.x === 25
        ? targets?.routes.find((r) => r.id !== targets.selected)
        : targets?.routes.find((r) => r.id === targets.selected);
      route ??= targets?.routes[0];
      if (!route) throw Error("no displayed Foundry route to aim at");
      record({ kind: "aim", ms: now(), scene: targets.scene, routeId: route.id, x: route.x, y: route.y });
    }
    const fallback = { x: a.x === 25 ? 189 : 113, y: 90 };
    const point = a.kind === "up" && pressedPoint ? pressedPoint : route ?? fallback;
    // The fitted controls pick their printed ink. Aim at the wide glyph
    // in either of the first two placements of the fifth visible row.
    // Those placements have the same geometry at every scroll position.
    const cssX = workload ? 552 + (a.x === 25 ? 101 : 37) : Math.round(point.x);
    const cssY = workload ? 17 : Math.round(point.y);
    if (a.kind === "press") pressedPoint = { x: cssX, y: cssY, routeId: route?.id };
    const routeId = route?.id ?? (a.kind === "up" ? pressedPoint?.routeId : undefined);
    if (a.kind === "up") pressedPoint = undefined;
    return { cssX, cssY, routeId };
  }
  const server = createServer((request, response) => {
    function send(body, type = "text/plain") {
      response.writeHead(200, {
        "content-type": type,
        "cache-control": "no-store",
      });
      response.end(body);
    }
    switch (request.url) {
      case "/aim": {
        if (request.method === "GET") {
          aimWaiter = response;
          response.on("close", () => { if (aimWaiter === response) aimWaiter = undefined; });
          deliverAim();
          return;
        }
        let body = "";
        request.setEncoding("utf8");
        request.on("data", (chunk) => { body += chunk; });
        request.on("end", () => {
          try {
            const reply = JSON.parse(body);
            if (!aimPending || reply.id !== aimPending.id) throw Error("unexpected aim reply");
            const pending = aimPending;
            aimPending = undefined;
            pending.resolve(reply.targets);
            send("ok");
          } catch (error) {
            response.writeHead(400);
            response.end(String(error));
          }
        });
        return;
      }
      case "/effect":
        void receiveEffect(request, response, (effect) =>
          record({ kind: "effectReceipt", ms: now(), ...effect }));
        return;
      case "/clock":
        return send(String(now()));
      case "/ready":
        return send(ready() ? "yes" : "no");
      case "/cold":
        return send(gate.released ? "yes" : "no");
      case "/displayed":
        return send(String(displayed()));
      case "/duration":
        return send(String(duration));
      case "/events": {
        let body = "";
        request.setEncoding("utf8");
        request.on("data", (chunk) => {
          body += chunk;
        });
        request.on("end", () => {
          try {
            for (const e of JSON.parse(body)) fromPage(e);
            send("ok");
          } catch (error) {
            response.writeHead(400);
            response.end();
            stop(String(error));
          }
        });
        return;
      }
      case "/":
        return send(readFileSync(join(here, "index.html")), "text/html");
      case "/board.js":
        return send(readFileSync(join(scratch, "board.js")), "text/javascript");
      default:
        response.writeHead(404);
        response.end();
    }
  });
  return { server, target };
}

export function linesOfMemory(stdout, pid) {
  const rows = stdout
    .trim()
    .split("\n")
    .map((line) => {
      const [p, ppid, rssKiB] = line.trim().split(/\s+/).map(Number);
      return { pid: p, ppid, rssKiB };
    });
  const owned = new Set([pid]);
  for (let changed = true; changed; ) {
    changed = false;
    for (const row of rows)
      if (owned.has(row.ppid) && !owned.has(row.pid)) {
        owned.add(row.pid);
        changed = true;
      }
  }
  return rows.filter((row) => owned.has(row.pid));
}
