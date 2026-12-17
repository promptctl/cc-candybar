import { RefreshLedger } from "../../src/utils/refresh-ledger";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NAME_PERIOD_MS, TmuxService } from "../../src/daemon/cache/tmux";
import { References } from "../../src/utils/references";
import { fixtureLauncher, meteredFixtureLauncher } from "../helpers/host";
import type { Launcher } from "../../src/proc/launcher";
import type { LaunchCategory } from "../../src/proc/launcher";
import type { LaunchStatsHandle } from "../../src/proc/stats-handle";
import type { TmuxHint } from "../../src/tmux-hint";
import { laneOutcome } from "../helpers/answered";
import { whenObserved } from "../helpers/observed-value";
import { testChanges } from "../helpers/test-end";
import { systemTimekeeper } from "../../scripts/lib/system-clock";

// [LAW:behavior-not-structure] A stub `tmux` on PATH answers every invocation
// with its own arguments, so the session name a lookup returns IS the server
// and pane it asked — the contract under test (brandon-tmux-tk7: the pane the
// session's client reported, never the daemon's own TMUX/TMUX_PANE). A socket
// path containing `refuse` exits non-zero, standing in for a server that is
// not there, and a `renamed` file beside the stub is the name tmux answers
// with from then on.
const bin = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-tmux-stub-"));
fs.writeFileSync(
  path.join(bin, "tmux"),
  '#!/bin/sh\ncase "$2" in *refuse*) echo "no server running on $2" >&2; exit 1;; esac\nif [ -f "$0.renamed" ]; then cat "$0.renamed"; else echo "$*"; fi\n',
  { mode: 0o755 },
);

// What the daemon's own children inherit: the stub first on PATH, and a shell
// that sits in some other pane of some other server.
const INHERITED: NodeJS.ProcessEnv = {
  ...process.env,
  PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
  TMUX: "/daemon/shell.sock,1,0",
  TMUX_PANE: "%99",
};

const hint = (socket: string, pane: string): TmuxHint => ({
  socket,
  pane,
  server: 1,
  truecolor: null,
});
// The stub echoes its argv: the lookup is the runner's one `if-shell` on the
// hint's server, which the stub does not decide.
const asked = (h: TmuxHint): string =>
  `-S ${h.socket} if-shell -F #{==:#{pid},${h.server}} 'display-message' '-p' '-t' '${h.pane}' '#S' ccb-server-replaced`;

let starts: LaunchCategory[];
let launches: ReturnType<typeof testChanges>;
let launcher: Launcher;
let ledger: RefreshLedger;
let svc: TmuxService;
let references: References;

// The case advances the period. The launched stub publishes its real I/O
// result on the same observable lane a client reads.
const fakeClock = (): void => {
  jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask"] });
};

afterAll(() => {
  fs.rmSync(bin, { recursive: true, force: true });
});

beforeEach(() => {
  fs.rmSync(path.join(bin, "tmux.renamed"), { force: true });
  starts = [];
  launches = testChanges();
  const handle: LaunchStatsHandle = {
    // A launcher's first launch starts its lifeline too, a spawn of its own.
    onStart: (category) => {
      if (category === "lifeline") return;
      starts.push(category);
      launches.notify();
    },
    onEnd: () => {},
    onRefused: () => {},
    onDrainOpen: () => {},
    onDrainClose: () => {},
    onDrainRead: () => {},
    onPipeError: () => {},
  };
  launcher = meteredFixtureLauncher({ inherited: INHERITED, stats: handle });
  ledger = new RefreshLedger();
  svc = new TmuxService({ ledger, launcher, clock: systemTimekeeper });
  references = new References();
});

afterEach(() => {
  svc.close();
  jest.useRealTimers();
});

describe("TmuxService", () => {
  it("asks the server and pane the client reported, not the daemon's env", async () => {
    const h = hint("/client/a.sock", "%7");
    expect(await laneOutcome(svc.declare(references, h), "the tmux segment answer")).toEqual({
      kind: "ok",
      value: asked(h),
    });
  });

  it("a read takes the stored name: tmux is asked once between periods", async () => {
    const h = hint("/client/a.sock", "%7");
    await laneOutcome(svc.declare(references, h), "the tmux segment answer");
    await laneOutcome(svc.declare(references, h), "the tmux segment answer");
    await laneOutcome(svc.declare(references, { ...h, truecolor: "1" }), "the tmux segment answer");
    expect(ledger.snapshot()).toMatchObject([
      { name: "tmux", refreshes: { first: 1 } },
    ]);
    expect(starts).toEqual(["tmux"]);
  });

  it("concurrent calls for one pane share one invocation", async () => {
    const h = hint("/client/a.sock", "%7");
    const [a, b] = await Promise.all([
      laneOutcome(svc.declare(references, h), "the tmux segment answer"),
      laneOutcome(svc.declare(references, h), "the tmux segment answer"),
    ]);
    expect(a).toBe(b);
    expect(starts).toEqual(["tmux"]);
  });

  it("learns a renamed session on its period while referenced, drawing the old name meanwhile", async () => {
    fakeClock();
    const h = hint("/client/a.sock", "%7");
    const old = await laneOutcome(svc.declare(references, h), "the tmux segment answer");
    fs.writeFileSync(path.join(bin, "tmux.renamed"), "renamed\n");

    await jest.advanceTimersByTimeAsync(NAME_PERIOD_MS - 1);
    expect(await laneOutcome(svc.declare(references, h), "the tmux segment answer")).toBe(old);
    expect(starts).toEqual(["tmux"]);

    await jest.advanceTimersByTimeAsync(1);
    expect(starts).toEqual(["tmux", "tmux"]);
    const refreshed = svc.declare(references, h);
    await whenObserved(
      () => {
        const result = refreshed.current();
        return result.kind === "ok" && result.value === "renamed";
      },
      "the rename's arrival",
    );
    expect(await laneOutcome(svc.declare(references, h), "the tmux segment answer")).toEqual({
      kind: "ok",
      value: "renamed",
    });
    expect(svc.getStats().refreshes).toEqual({
      first: 1,
      period: 1,
      change: 0,
      supersede: 0,
    });
  });

  it("a pane nobody references costs no spawn on its period", async () => {
    fakeClock();
    const h = hint("/client/a.sock", "%7");
    await laneOutcome(svc.declare(references, h), "the tmux segment answer");
    references.declare(() => {});
    await jest.advanceTimersByTimeAsync(NAME_PERIOD_MS * 3);
    expect(starts).toEqual(["tmux"]);
    expect(svc.getStats()).toMatchObject({ entries: 1, referenced: 0 });
  });

  it("two panes of one server each get their own answer", async () => {
    const a = hint("/client/a.sock", "%1");
    const b = hint("/client/a.sock", "%2");
    expect(await laneOutcome(svc.declare(references, a), "the tmux segment answer")).toEqual({
      kind: "ok",
      value: asked(a),
    });
    expect(await laneOutcome(svc.declare(references, b), "the tmux segment answer")).toEqual({
      kind: "ok",
      value: asked(b),
    });
    expect(starts).toEqual(["tmux", "tmux"]);
  });

  it("one pane id on two servers is two panes", async () => {
    const a = hint("/client/a.sock", "%1");
    const b = hint("/client/b.sock", "%1");
    expect(await laneOutcome(svc.declare(references, a), "the tmux segment answer")).toEqual({
      kind: "ok",
      value: asked(a),
    });
    expect(await laneOutcome(svc.declare(references, b), "the tmux segment answer")).toEqual({
      kind: "ok",
      value: asked(b),
    });
  });

  it("a server that refuses is a failure naming tmux's reason, logged once and asked again on its period", async () => {
    fakeClock();
    const lines: string[] = [];
    svc.close();
    svc = new TmuxService({
      launcher,
      clock: systemTimekeeper,
      ledger: new RefreshLedger((level, msg) => lines.push(`${level} ${msg}`)),
    });
    const h = hint("/client/refuse.sock", "%1");
    const first = await laneOutcome(svc.declare(references, h), "the tmux segment answer");
    expect(first.kind).toBe("failed");
    expect(first).toMatchObject({
      reason: expect.stringContaining(
        "no server running on /client/refuse.sock",
      ),
    });
    expect(await laneOutcome(svc.declare(references, h), "the tmux segment answer")).toBe(first);
    expect(starts).toEqual(["tmux"]);
    expect(lines).toEqual([
      expect.stringMatching(
        /^warn tmux refresh pane=%1 server=1 socket=\/client\/refuse.sock sharedBy=\d+ by=first outcome=failed reason=".*no server running on \/client\/refuse.sock.*" took=\d+ms$/,
      ),
    ]);

    await jest.advanceTimersByTimeAsync(NAME_PERIOD_MS);
    await launches.waitFor(() => starts.length === 2, "the second start");
  });
});
