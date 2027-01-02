import {
  createWriteStream,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { execFile, execFileSync, spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { promisify } from "node:util";
import { analyze, distribution, finalizeVerdict } from "./report.mjs";
import { boardServer, bundleInstalledBoard, domEvent, firstPictureGate, linesOfMemory, now, sequence } from "./workload.mjs";
export { bundleInstalledBoard, firstPictureGate, probes, sequence } from "./workload.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const run = (file, args) => execFileSync(file, args, { encoding: "utf8", cwd: root }).trim();
const lines = (s) =>
  s
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
export function chooseDisplay(screens, mode) {
  const fits = screens.filter((s) => s.width >= 1300 && s.height >= 700);
  const matches = (s) =>
    mode === "reference120"
      ? s.builtIn && s.scale === 2 && s.maximumHz >= 120
      : Math.abs(s.refreshHz - 60) <= 1;
  return fits.find(matches) ?? fits[0];
}

// A round trip bounds the error of a clock sample. Use the shortest round
// trip per endpoint and retain every raw observation for independent replay.
function clock(events) {
  const samples = (side) =>
    events
      .filter((e) => e.kind === "clockSample" && e.side === side)
      .map((e) => ({
        offset: (e.ms + e.sentMs) / 2 - e.machMs,
        error: (e.ms - e.sentMs) / 2,
      }))
      .filter((s) => Number.isFinite(s.offset) && s.error >= 0)
      .sort((a, b) => a.error - b.error);
  const before = samples("start")[0],
    after = samples("end")[0];
  const open = events.find((e) => e.kind === "open");
  const close = events.find((e) => e.kind === "clockCheck");
  const offset = before?.offset ?? 0;
  const complete = Boolean(
    before &&
      after &&
      [open, close].every(
        (e) =>
          Number.isFinite(e?.offsetMs) &&
          Number.isFinite(e.clockErrorMs) &&
          e.clockErrorMs >= 0,
      ),
  );
  const errorMs = complete
    ? Math.max(before.error, after.error + Math.abs(after.offset - offset)) +
      Math.max(
        open.clockErrorMs,
        close.clockErrorMs + Math.abs(close.offsetMs - open.offsetMs),
      )
    : undefined;
  return { offset, errorMs };
}

function nearestSlot(times, ms) {
  let lo = 0,
    hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((times[mid] ?? Infinity) < ms) lo = mid + 1;
    else hi = mid;
  }
  if (!times.length) return undefined;
  if (lo === 0) return 0;
  const prev = times[lo - 1] ?? 0;
  const curr = times[lo] ?? Infinity;
  return lo === times.length || ms - prev < curr - ms ? lo - 1 : lo;
}

function correlateInputs(events, missing, errorMs) {
  const sent = events.filter((e) => e.kind === "osInput");
  const planned = events.filter((e) => e.kind === "command");
  const commands = new Map(planned.map((e) => [e.id, e]));
  const inputs = events.filter((e) => e.kind === "input");
  if (
    commands.size !== planned.length ||
    commands.size !== sent.length ||
    sent.some(
      (e, i) =>
        e.id !== planned[i]?.id || planned[i]?.inputKind !== e.inputKind,
    ) ||
    events.some((e) => e.kind === "inputBlocked")
  )
    missing.add("OS input not delivered to measured window");
  if (inputs.some((e) => ![...domEvent.values()].includes(e.eventType)))
    missing.add("unknown DOM input");
  for (const [kind, type] of domEvent) {
    const posts = sent.filter((e) => e.inputKind === kind);
    const received = inputs.filter((e) => e.eventType === type);
    const used = new Set();
    for (const os of posts) {
      const command = commands.get(os.id);
      // WebKit may round an event timestamp by a few milliseconds. Match
      // within that bound and the calibrated clock error, at the posted point.
      const tolerance = 4 + errorMs;
      const candidates = received
        .filter((e) =>
          !used.has(e) && command &&
          os.ms + errorMs >= command.ms && os.ms <= e.ms &&
          Number.isFinite(e.eventMs) && e.eventMs <= e.ms + errorMs &&
          Math.abs(e.eventMs - os.ms) <= tolerance &&
          e.inputKind === (kind === "up" ? "press" : kind) &&
          (!type.startsWith("pointer") ||
            (Math.abs(e.cssX - command.cssX) < 1 && Math.abs(e.cssY - command.cssY) < 1)),
        )
        .sort((a, b) => Math.abs(a.eventMs - os.ms) - Math.abs(b.eventMs - os.ms));
      if (!candidates.length ||
          (candidates.length > 1 &&
           Math.abs(candidates[0].eventMs - os.ms) === Math.abs(candidates[1].eventMs - os.ms))) {
        missing.add("OS and DOM counts differ for " + type);
        continue;
      }
      const e = candidates[0];
      used.add(e);
      if (command.routeId && (type === "pointerdown" || type === "pointerup") &&
          !events.some((a) => a.kind === "accept" && a.input === e.input && a.routeId === command.routeId))
        missing.add("aimed Foundry route was not pressed");
      e.domMs = e.ms;
      e.ms = os.ms;
      e.osId = os.id;
    }
    for (const e of received) {
      if (used.has(e)) continue;
      if (kind === "move") {
        // Keep the observation without crediting it as a scripted input.
        // An uncommanded change to the board invalidates the measurement.
        e.kind = "incidentalInput";
        if (events.some((a) => a.kind === "accept" && a.input === e.input))
          missing.add("uncommanded movement affected measured board");
      } else {
        e.unmatched = true;
        missing.add("unmatched trusted " + type);
      }
    }
  }
}

// [LAW:effects-at-boundaries] Pure normalization takes the actual native,
// driver and browser observations. It cannot issue a command or earn a frame.
export function normalize(raw) {
  const missing = new Set();
  const { offset, errorMs } = clock(raw);
  const stamps = raw
    .filter((e) => e.kind === "slots")
    .flatMap((e) => e.ms.map((t) => t + offset));
  const events = raw
    .filter((e) => e.kind !== "slots")
    .map((e) => ({ ...e, ms: e.mach ? e.ms + offset : e.ms }))
    .sort((a, b) => a.ms - b.ms);
  const gaps = stamps.slice(1).map((t, i) => t - (stamps[i] ?? t));
  const periodMs = distribution(gaps)?.p50;
  const calibrated = Boolean(
    periodMs !== undefined &&
      periodMs > 0 &&
      stamps.length > 20 &&
      gaps.every((g) => g > 0) &&
      errorMs !== undefined &&
      errorMs < periodMs / 2,
  );
  if (!calibrated)
    missing.add("monotonic clock correlation and display opportunities");
  correlateInputs(events, missing, errorMs ?? 0);
  for (const e of events) {
    if (e.kind === "present" || (e.kind === "captureStatus" && e.status === "idle"))
      e.slot = nearestSlot(stamps, e.ms);
  }
  for (const [slot, ms] of stamps.entries())
    events.push({ kind: "opportunity", ms, slot });
  const first = events.find((e) => e.kind === "present");
  if (first) events.push({ kind: "firstPicture", ms: first.ms });
  const calibration = calibrated
    ? {
        clock: "monotonic",
        capture: "windowserver",
        hz: 1000 / (periodMs ?? 1),
        periodMs,
        errorMs,
      }
    : undefined;
  return {
    events: events.sort((a, b) => a.ms - b.ms),
    calibration,
    missing: [...missing],
  };
}

function metadata(
  host,
  mode,
  smoke,
  screen,
  window,
  events,
  calibration,
  missing,
) {
  function read(file, args) {
    try {
      return run(file, args);
    } catch {
      missing.push("unavailable manifest detail from " + file);
      return "";
    }
  }
  const info = events.find((e) => e.kind === "captureStarted");
  const declaration = events.find((e) => e.kind === "schedule");
  const machine = read("/usr/sbin/sysctl", ["-n", "machdep.cpu.brand_string"]);
  const power = read("/usr/bin/pmset", ["-g", "batt"]).split("\n")[0] ?? "";
  const settings = read("/usr/bin/pmset", ["-g", "custom"]);
  const ac = settings.split("AC Power:")[1]?.split(/^\S/m)[0] ?? "";
  const powerMode = ac.match(/^\s*powermode\s+(\d+)\s*$/m)?.[1];
  return {
    mode,
    host,
    revision: read("/usr/bin/git", ["rev-parse", "HEAD"]),
    machine:
      machine === "Apple M4 Max" && power.includes("AC Power") && powerMode === "0"
        ? "M4 Max on mains standard power"
        : machine,
    display:
      info?.builtIn && info.scale === 2 ? "built-in-2x" : "non-reference",
    cadenceMs: declaration?.cadenceMs,
    calibration,
    environment: {
      os: read("/usr/bin/sw_vers", []),
      machine,
      power,
      powerMode,
      display: info,
      screen,
      browser:
        host === "browser"
          ? read(chrome, ["--version"])
          : events.find((e) => e.kind === "open")?.userAgent,
      fonts: "system UI; V12 deterministic board face",
      dimensions: window,
      smoke,
    },
  };
}

export function reduceCapture(events, config, missing, attributedMemory = false) {
  const info = events.find((e) => e.kind === "captureStarted");
  const result = analyze(events, config);
  const extra = [...missing];
  let invalidateCalibration = false;
  if (
    !info ||
    info.display !== config.environment?.screen?.id ||
    info.window !== config.environment?.dimensions?.id
  ) {
    extra.push("selected display and captured window disagree");
    invalidateCalibration = true;
  }
  if (config.mode === "fixed60" && !(Math.abs(info?.refreshHz - 60) <= 1)) {
    extra.push("fixed 60 Hz display mode unconfirmed");
    invalidateCalibration = true;
  }
  if (!events.some((e) => e.kind === "captureStopped"))
    extra.push("capture shutdown not observed");
  if (!events.some((e) => e.kind === "exit" && e.role === config.host))
    extra.push("host shutdown not observed");
  if (!events.some((e) => e.kind === "locator"))
    extra.push("first-picture locator not observed");
  if (!attributedMemory && events.some((e) => e.kind === "processMemory" && !e.gpuAttributed))
    extra.push("attributed GPU and shared WebKit memory");
  return finalizeVerdict(result, extra, { invalidateCalibration });
}

// [LAW:one-way-deps] Pack and install @promptctl/candymotion into an isolated
// consumer directory so both native and browser measurements exercise only
// public installed package exports.
async function main(args) {
  const [host, mode, output, flag] = args;
  if (
    !["native", "browser"].includes(host ?? "") ||
    !["reference120", "fixed60"].includes(mode ?? "") ||
    !output ||
    (flag && flag !== "--smoke")
  )
    throw Error(
      "usage: node run.mjs native|browser reference120|fixed60 NEW_DIRECTORY [--smoke]",
    );
  if (process.platform !== "darwin")
    throw Error("the visible capture requires macOS");
  const out = resolve(output);
  mkdirSync(out);
  const scratch = mkdtempSync(join(tmpdir(), "signal-foundry-"));
  const binary = join(scratch, "host");
  const stream = createWriteStream(join(out, "events.jsonl"));
  const raw = [],
    missing = [],
    timers = new Set();
  const duration = flag ? 8000 : 300000;
  let screen, window, application, capture, driver, locator, clockReply;
  let commands = Promise.resolve();
  let ready = false,
    displayed = 0,
    serial = 0;
  const done = Promise.withResolvers();
  let stopping = false,
    memory;
  function record(e) {
    raw.push(e);
    stream.write(JSON.stringify(e) + "\n");
  }
  function stop(reason = "") {
    if (reason) missing.push(reason);
    stopping = true;
    done.resolve(undefined);
  }
  function schedule(ms, fn) {
    const timer = setTimeout(
      () => {
        timers.delete(timer);
        if (!stopping) fn();
      },
      Math.max(0, ms),
    );
    timers.add(timer);
  }
  function launch(file, spawnArgs, role, receive) {
    const p = spawn(file, spawnArgs, {
      cwd: root,
      stdio: ["pipe", "pipe", "inherit"],
    });
    const closed = new Promise((res) => p.once("close", res));
    p.on("error", (error) => stop(String(error)));
    p.stdin.on("error", (error) => stop(String(error)));
    p.on("close", (code, signal) => {
      record({ kind: "exit", role, ms: now(), code, signal });
      if (!stopping || (code !== 0 && signal !== "SIGTERM"))
        stop(role + " exited unexpectedly");
    });
    const reader = createInterface({ input: p.stdout });
    reader.on("line", (line) => {
      try {
        receive({ ...JSON.parse(line), mach: true });
      } catch (error) {
        stop(role + " output: " + error);
      }
    });
    return { p, closed };
  }
  async function close(child, terminate = false) {
    if (!child) return;
    if (child.p.exitCode !== null || child.p.signalCode !== null)
      return child.closed;
    if (terminate) child.p.kill();
    else child.p.stdin.end();
    const timeout = setTimeout(() => {
      missing.push("incomplete process shutdown");
      child.p.kill("SIGKILL");
    }, 3000);
    try {
      await child.closed;
    } finally {
      clearTimeout(timeout);
    }
  }
  async function finishClock() {
    if (ready && driver?.p.exitCode === null) await calibrate("end");
  }
  function tell(command) {
    driver.p.stdin.write(JSON.stringify(command) + "\n");
  }
  async function calibrate(side) {
    for (let i = 0; i < 7; i++) {
      const id = ++serial;
      const stamp = Promise.withResolvers();
      const timeout = setTimeout(
        () => stamp.reject(Error("native clock unavailable")),
        2000,
      );
      const sentMs = now();
      clockReply = (e) => {
        if (e.id !== id) return;
        record({
          kind: "clockSample",
          side,
          id,
          sentMs,
          ms: now(),
          machMs: e.ms,
        });
        stamp.resolve(undefined);
      };
      tell({ kind: "clock", id });
      try {
        await stamp.promise;
      } finally {
        clearTimeout(timeout);
        clockReply = undefined;
      }
    }
  }
  function drive(actions, origin, liveTargets = true) {
    for (const a of actions) {
      const targetMs = origin + a.at;
      schedule(targetMs - now(), () => {
        // Preserve press/up order while an aim request crosses the boundary.
        commands = commands.then(async () => {
          if (stopping) return;
          const { cssX, cssY, routeId } = await target(a, liveTargets);
          const id = ++serial;
          const x = window.x + locator.x + cssX;
          const y = window.y + locator.y + 8 + cssY;
          record({ kind: "command", id, inputKind: a.kind, ms: now(), targetMs,
            cssX, cssY, x, y, delta: a.delta, routeId });
          tell({ kind: a.kind, id, x, y, delta: a.delta });
        }).catch((error) => stop(String(error)));
      });
    }
  }
  const gate = firstPictureGate((point, actions) => {
    locator = point;
    drive(actions, now(), false);
    schedule(5000, () => {
      if (!gate.released) stop("missing cold input: " + gate.pending.join(", "));
    });
  });
  function stats() {
    // Only the launched app tree is attributable here. WebKit services
    // and GPU allocations require separate observations.
    memory = promisify(execFile)("/bin/ps", ["-axo", "pid=,ppid=,rss="])
      .then(({ stdout }) => {
        const processes = linesOfMemory(stdout, application.p.pid);
        record({
          kind: "processMemory",
          ms: now(),
          processes,
          gpuAttributed: false,
        });
        if (!stopping) schedule(5000, stats);
      })
      .catch((error) => stop(String(error)));
  }
  function observe(e) {
    record(e);
    if (stopping) return;
    if (e.kind === "captureStarted") {
      driver = launch(
        binary,
        ["input", String(window.pid), String(window.id)],
        "driver",
        (message) => {
          if (message.kind === "clockReply") clockReply?.(message);
          else record(message);
        },
      );
      void calibrate("start")
        .then(() => {
          if (stopping) return;
          ready = true;
          stats();
        })
        .catch((error) => stop(String(error)));
    }
    if (e.kind === "locator") gate.observe(e);
    if (e.kind === "marker" && locator) locator = e;
    if (e.kind === "present") {
      if (!gate.released) stop("picture preceded cold probes");
      displayed = Number(e.scene);
    }
  }
  function fromPage(e) {
    record(e);
    if (stopping) return;
    if (e.kind === "open" || e.kind === "input") gate.observe(e);
    if (e.kind === "active") {
      if (!gate.released) stop("active trial preceded cold probes");
      else drive(sequence(duration), e.ms);
    }
    if (e.kind === "release") stop();
  }
  const { server, target } = boardServer(scratch, duration, {
    ready: () => ready, displayed: () => displayed, gate, record, fromPage, stop,
  });
  try {
    run("/usr/bin/swiftc", [
      "-O",
      "-target",
      (process.arch === "arm64" ? "arm64" : "x86_64") + "-apple-macos14.0",
      "-o",
      binary,
      join(here, "main.swift"),
      join(here, "artwork-hash.swift"),
    ]);
    bundleInstalledBoard(scratch);
    screen = chooseDisplay(lines(run(binary, ["screens"])), mode);
    if (!screen) throw Error("no display large enough for the board");
    const cadenceMs =
      mode === "reference120" ? 1000 / 120 : 1000 / (screen.refreshHz || 60);
    record({
      kind: "schedule",
      ms: now(),
      mode,
      duration,
      cadenceMs,
      display: screen.id,
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw Error("no listening port");
    const url = "http://127.0.0.1:" + address.port + "/";
    application =
      host === "native"
        ? launch(binary, ["native", url, String(screen.id)], "native", record)
        : launch(
            chrome,
            [
              "--user-data-dir=" + join(scratch, "chrome"),
              "--no-first-run",
              "--no-default-browser-check",
              "--window-position=" + (screen.x + 40) + "," + (screen.y + 60),
              "--window-size=1210,650",
              "--app=" + url,
            ],
            "browser",
            record,
          );
    function find() {
      try {
        window = lines(run(binary, ["list"])).find(
          (w) => w.pid === application.p.pid && w.width >= 1200 && w.height >= 600,
        );
        if (!window) {
          schedule(250, find);
          return;
        }
        capture = launch(
          binary,
          ["capture", String(window.id), String(screen.id)],
          "capture",
          observe,
        );
      } catch (error) {
        stop(String(error));
      }
    }
    schedule(250, find);
    schedule(25000, () => {
      if (!gate.released) stop("first-picture probe unavailable");
    });
    schedule(duration + 30000, () => stop("capture or host timed out"));
    await done.promise;
  } catch (error) {
    stop(String(error));
    process.exitCode = 1;
  } finally {
    for (const timer of timers) clearTimeout(timer);
    await finishClock().catch((error) => missing.push(String(error)));
    await memory;
    await Promise.all([close(capture), close(driver)]);
    await close(application, host === "browser");
    server.close();
    stream.end();
    await once(stream, "finish");
    rmSync(scratch, { recursive: true, force: true });
  }
  const normalized = normalize(raw);
  const config = metadata(
    host,
    mode,
    !!flag,
    screen,
    window,
    normalized.events,
    normalized.calibration,
    missing,
  );
  const result = reduceCapture(normalized.events, config, [
    ...missing,
    ...normalized.missing,
  ]);
  writeFileSync(join(out, "manifest.json"), JSON.stringify(config, null, 2));
  writeFileSync(join(out, "report.json"), JSON.stringify(result, null, 2));
  writeFileSync(
    join(out, "normalized.jsonl"),
    normalized.events.map((e) => JSON.stringify(e)).join("\n") + "\n",
  );
  console.log(
    JSON.stringify(
      {
        status: result.status,
        certified: result.certified,
        calibrationStatus: result.calibrationStatus,
        failures: result.failures,
        missing: result.missing,
        out,
      },
      null,
      2,
    ),
  );
  if (result.status !== "pass") process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main(process.argv.slice(2));
