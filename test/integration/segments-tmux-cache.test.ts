import { RefreshLedger } from "../../src/utils/refresh-ledger";
import { NAME_PERIOD_MS, TmuxService } from "../../src/daemon/cache/tmux";
import { References } from "../../src/utils/references";
import type { TmuxHint } from "../../src/tmux-hint";
import { laneOutcome } from "../helpers/answered";
import { whenObserved } from "../helpers/observed-value";
import { systemTimekeeper } from "../../scripts/lib/system-clock";

const hint = (socket: string, pane: string): TmuxHint => ({
  socket,
  pane,
  server: 1,
  truecolor: null,
});
const asked = (h: TmuxHint) => JSON.stringify([h.socket, h.server, h.pane]);
const release = jest.fn();
const retain = jest.fn((_socket: string) => release);
const name = jest.fn(async (h: TmuxHint) => {
  if (h.socket.includes("refuse"))
    throw Error("no server running on " + h.socket);
  return asked(h);
});
const tmux = { retain, name };
let ledger: RefreshLedger;
let svc: TmuxService;
let references: References;

const fakeClock = (): void => {
  jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask"] });
};

beforeEach(() => {
  jest.clearAllMocks();
  ledger = new RefreshLedger();
  svc = new TmuxService({ ledger, tmux, clock: systemTimekeeper });
  references = new References();
});

afterEach(() => {
  references.close();
  svc.close();
  jest.useRealTimers();
});

describe("TmuxService", () => {
  it("asks the server and pane the client reported, not the daemon's env", async () => {
    const h = hint("/client/a.sock", "%7");
    expect(
      await laneOutcome(svc.declare(references, h), "the tmux segment answer"),
    ).toEqual({
      kind: "ok",
      value: asked(h),
    });
  });

  it("a read takes the stored name: tmux is asked once between periods", async () => {
    const h = hint("/client/a.sock", "%7");
    await laneOutcome(svc.declare(references, h), "the tmux segment answer");
    await laneOutcome(svc.declare(references, h), "the tmux segment answer");
    await laneOutcome(
      svc.declare(references, { ...h, truecolor: "1" }),
      "the tmux segment answer",
    );
    expect(ledger.snapshot()).toMatchObject([
      { name: "tmux", refreshes: { first: 1 } },
    ]);
    expect(name).toHaveBeenCalledTimes(1);
  });

  it("concurrent calls for one pane share one invocation", async () => {
    const h = hint("/client/a.sock", "%7");
    const [a, b] = await Promise.all([
      laneOutcome(svc.declare(references, h), "the tmux segment answer"),
      laneOutcome(svc.declare(references, h), "the tmux segment answer"),
    ]);
    expect(a).toBe(b);
    expect(name).toHaveBeenCalledTimes(1);
  });

  it("learns a renamed session on its period while referenced, drawing the old name meanwhile", async () => {
    fakeClock();
    const h = hint("/client/a.sock", "%7");
    const old = await laneOutcome(
      svc.declare(references, h),
      "the tmux segment answer",
    );
    name.mockResolvedValueOnce("renamed");

    await jest.advanceTimersByTimeAsync(NAME_PERIOD_MS - 1);
    expect(
      await laneOutcome(svc.declare(references, h), "the tmux segment answer"),
    ).toBe(old);
    expect(name).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(1);
    expect(name).toHaveBeenCalledTimes(2);
    const refreshed = svc.declare(references, h);
    await whenObserved(() => {
      const result = refreshed.current();
      return result.kind === "ok" && result.value === "renamed";
    }, "the rename's arrival");
    expect(
      await laneOutcome(svc.declare(references, h), "the tmux segment answer"),
    ).toEqual({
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
    expect(release).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(NAME_PERIOD_MS * 3);
    expect(name).toHaveBeenCalledTimes(1);
    expect(svc.getStats()).toMatchObject({ entries: 1, referenced: 0 });
  });

  it("two panes of one server each get their own answer", async () => {
    const a = hint("/client/a.sock", "%1");
    const b = hint("/client/a.sock", "%2");
    expect(
      await laneOutcome(svc.declare(references, a), "the tmux segment answer"),
    ).toEqual({
      kind: "ok",
      value: asked(a),
    });
    expect(
      await laneOutcome(svc.declare(references, b), "the tmux segment answer"),
    ).toEqual({
      kind: "ok",
      value: asked(b),
    });
    expect(name).toHaveBeenCalledTimes(2);
    expect(retain).toHaveBeenCalledTimes(1);
  });

  it("one pane id on two servers is two panes", async () => {
    const a = hint("/client/a.sock", "%1");
    const b = hint("/client/b.sock", "%1");
    expect(
      await laneOutcome(svc.declare(references, a), "the tmux segment answer"),
    ).toEqual({
      kind: "ok",
      value: asked(a),
    });
    expect(
      await laneOutcome(svc.declare(references, b), "the tmux segment answer"),
    ).toEqual({
      kind: "ok",
      value: asked(b),
    });
  });

  it("a server that refuses is a failure naming tmux's reason, logged once and asked again on its period", async () => {
    fakeClock();
    const lines: string[] = [];
    svc.close();
    svc = new TmuxService({
      tmux,
      clock: systemTimekeeper,
      ledger: new RefreshLedger((level, msg) => lines.push(`${level} ${msg}`)),
    });
    const h = hint("/client/refuse.sock", "%1");
    const first = await laneOutcome(
      svc.declare(references, h),
      "the tmux segment answer",
    );
    expect(first.kind).toBe("failed");
    expect(first).toMatchObject({
      reason: expect.stringContaining(
        "no server running on /client/refuse.sock",
      ),
    });
    expect(
      await laneOutcome(svc.declare(references, h), "the tmux segment answer"),
    ).toBe(first);
    expect(name).toHaveBeenCalledTimes(1);
    expect(lines).toEqual([
      expect.stringMatching(
        /^warn tmux refresh pane=%1 server=1 socket=\/client\/refuse.sock sharedBy=\d+ by=first outcome=failed reason=".*no server running on \/client\/refuse.sock.*" took=\d+ms$/,
      ),
    ]);

    await jest.advanceTimersByTimeAsync(NAME_PERIOD_MS);
    expect(name).toHaveBeenCalledTimes(2);
  });
});
