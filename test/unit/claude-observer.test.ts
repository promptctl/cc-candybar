// [LAW:behavior-not-structure] What a Claude Code instance says of itself,
// from what its hooks see, and how its sends reach the host: the hooks module
// of the cc-candybar plugin (plugin/hooks), driven by sights in the order
// Claude Code 2.1.332 delivers them.

import { Courier, retryWait, type Answer } from "../../plugin/hooks/courier";
import {
  CLAIM_RENEW_MS,
  socketOf,
  type Observation,
} from "../../plugin/hooks/observation";
import { Observer, type Sight } from "../../plugin/hooks/observer";

const said = (observer: Observer, sights: readonly Sight[]) =>
  sights.map((s) => observer.see(s)).filter((o) => o !== null);

const focus = (o: Observation) =>
  o.said.kind === "present" ? o.said.focus : "ended";

describe("an instance's observer", () => {
  it("is unknown at startup, where every instance says it is focused", () => {
    const a = new Observer(1, "a");
    const b = new Observer(2, "b");
    expect(said(a, [{ kind: "window", focused: true }]).map(focus)).toEqual([
      "unknown",
    ]);
    expect(said(b, [{ kind: "window", focused: true }]).map(focus)).toEqual([
      "unknown",
    ]);
  });

  it("knows its focus once the terminal has reported a blur", () => {
    const sent = said(new Observer(1, "a"), [
      { kind: "window", focused: true },
      { kind: "window", focused: false },
      { kind: "window", focused: true },
    ]);
    expect(sent.map(focus)).toEqual(["unknown", "blurred", "focused"]);
    expect(sent.map((o) => o.seq)).toEqual([1, 2, 3]);
  });

  it("is unknown while the band is collapsed, and focused again on expand", () => {
    const sent = said(new Observer(1, "a"), [
      { kind: "window", focused: false },
      { kind: "window", focused: true },
      { kind: "band", shown: false },
      // Expanding remounts the Client, which posts the engine's focus.
      { kind: "band", shown: true },
      { kind: "window", focused: true },
    ]);
    expect(sent.map(focus)).toEqual([
      "blurred",
      "focused",
      "unknown",
      "focused",
    ]);
  });

  it("refuses the stale read of a conversation /clear just ended", () => {
    const sent = said(new Observer(1, "a"), [
      { kind: "conversation", id: "old" },
      { kind: "end", reason: "clear", id: "old" },
      { kind: "conversation", id: "old" },
      { kind: "conversation", id: "new" },
    ]);
    expect(
      sent.map((o) => o.said.kind === "present" && o.said.conversation),
    ).toEqual(["old", null, "new"]);
  });

  it("takes a resume back to an earlier conversation", () => {
    const sent = said(new Observer(1, "a"), [
      { kind: "conversation", id: "one" },
      { kind: "end", reason: "clear", id: "one" },
      { kind: "conversation", id: "two" },
      { kind: "end", reason: "resume", id: "two" },
      { kind: "conversation", id: "one" },
    ]);
    expect(
      sent.map((o) => o.said.kind === "present" && o.said.conversation),
    ).toEqual(["one", null, "two", null, "one"]);
  });

  it("says it ended when its session ends for good", () => {
    const sent = said(new Observer(1, "a"), [
      { kind: "conversation", id: "c" },
      { kind: "end", reason: "prompt_input_exit", id: "c" },
    ]);
    expect(sent.map((o) => o.said)).toEqual([
      { kind: "present", focus: "unknown", conversation: "c" },
      { kind: "ended" },
    ]);
  });

  it("sends nothing when what it says has not changed", () => {
    const observer = new Observer(1, "a");
    observer.see({ kind: "conversation", id: "c" });
    expect(observer.see({ kind: "conversation", id: "c" })).toBeNull();
    expect(observer.see({ kind: "band", shown: true })).toBeNull();
    expect(observer.see({ kind: "window", focused: true })).toBeNull();
  });
});

describe("the socket a hooks module reaches", () => {
  it("is the session's CC_CANDYBAR_SOCKET, else the link under its HOME", () => {
    expect(socketOf({ socket: "/s", home: "/h" })).toBe("/s");
    expect(socketOf({ socket: undefined, home: "/h" })).toBe(
      "/h/.cc-candybar/socket",
    );
    expect(socketOf({ socket: undefined, home: undefined })).toBeNull();
  });
});

// A port whose every call is held until the test settles it.
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function harness() {
  const posts: { o: Observation; d: ReturnType<typeof deferred<Answer>> }[] =
    [];
  const sleeps: { ms: number; d: ReturnType<typeof deferred<void>> }[] = [];
  const failures: unknown[] = [];
  const courier = new Courier({
    post: (o) => {
      const d = deferred<Answer>();
      posts.push({ o, d });
      return d.promise;
    },
    sleep: (ms) => {
      const d = deferred<void>();
      sleeps.push({ ms, d });
      return d.promise;
    },
    failed: (e) => failures.push(e),
  });
  return { courier, posts, sleeps, failures };
}

// Settles every chain a settled port started: each step is a microtask.
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

const observation = (seq: number, focus: "focused" | "blurred") =>
  ({
    pid: 1,
    copy: "a",
    seq,
    said: { kind: "present", focus, conversation: "c" },
  }) as const;

// What the host answers an observation it took, one it refused because it is
// closing, and one it cannot read (a plugin of another build).
const TAKEN: Answer = { ok: true, status: 200, text: '{"ok":true}' };
const CLOSING: Answer = { ok: false, status: 500, text: '{"ok":false}' };
const UNREADABLE: Answer = { ok: false, status: 400, text: '{"ok":false}' };

describe("the courier", () => {
  it("sends a report once and holds nothing", async () => {
    const { courier, posts, sleeps } = harness();
    courier.send(observation(1, "blurred"));
    expect(posts).toHaveLength(1);
    expect(sleeps).toHaveLength(0);
  });

  it("says where a report found no host", async () => {
    const { courier, posts, failures } = harness();
    courier.send(observation(1, "blurred"));
    posts[0]!.d.reject(new Error("ENOENT"));
    await flush();
    expect(failures).toEqual([new Error("ENOENT")]);
  });

  it("sends a report that found no host again at the next sight, and only it", async () => {
    const { courier, posts } = harness();
    const report = observation(1, "blurred");
    courier.send(report);
    courier.again();
    expect(posts).toHaveLength(1);
    posts[0]!.d.reject(new Error("ENOENT"));
    await flush();
    courier.again();
    expect(posts.map((p) => p.o)).toEqual([report, report]);
    posts[1]!.d.resolve(TAKEN);
    await flush();
    courier.again();
    expect(posts).toHaveLength(2);
  });

  it("sends a report the host refused again at the next sight", async () => {
    const { courier, posts, failures } = harness();
    const report = observation(1, "blurred");
    courier.send(report);
    posts[0]!.d.resolve(CLOSING);
    await flush();
    expect(failures).toEqual([
      expect.objectContaining({ message: expect.stringContaining("500") }),
    ]);
    courier.again();
    expect(posts.map((p) => p.o)).toEqual([report, report]);
  });

  it("says once that the host cannot read a report, and does not send it again", async () => {
    const { courier, posts, failures } = harness();
    courier.send(observation(1, "blurred"));
    posts[0]!.d.resolve(UNREADABLE);
    await flush();
    expect(failures).toEqual([
      expect.objectContaining({ message: expect.stringContaining("400") }),
    ]);
    courier.again();
    expect(posts).toHaveLength(1);
  });

  it("sends only the newest observation again", async () => {
    const { courier, posts } = harness();
    courier.send(observation(1, "blurred"));
    courier.send(observation(2, "blurred"));
    posts[0]!.d.reject(new Error("ENOENT"));
    await flush();
    courier.again();
    expect(posts.map((p) => p.o.seq)).toEqual([1, 2]);
  });

  it("renews a claim with the same observation before the engine's abort", async () => {
    const { courier, posts, sleeps } = harness();
    const claim = observation(1, "focused");
    courier.send(claim);
    expect(sleeps.map((s) => s.ms)).toEqual([CLAIM_RENEW_MS]);
    sleeps[0]!.d.resolve();
    await flush();
    expect(posts.map((p) => p.o)).toEqual([claim, claim]);
    // The host ends the renewed request when the renewal arrives; that answer
    // stops nothing.
    posts[0]!.d.resolve(TAKEN);
    await flush();
    sleeps[1]!.d.resolve();
    await flush();
    expect(posts).toHaveLength(3);
  });

  it("stops renewing once a newer observation is sent", async () => {
    const { courier, posts, sleeps } = harness();
    courier.send(observation(1, "focused"));
    courier.send(observation(2, "blurred"));
    sleeps[0]!.d.resolve();
    await flush();
    expect(posts.map((p) => p.o.seq)).toEqual([1, 2]);
  });

  it("retries a claim that found no host, doubling the wait, while it is newest", async () => {
    const { courier, posts, sleeps } = harness();
    courier.send(observation(1, "focused"));
    posts[0]!.d.reject(new Error("ECONNRESET"));
    await flush();
    expect(sleeps.map((s) => s.ms)).toEqual([CLAIM_RENEW_MS, retryWait(0)]);
    // The first renewal belongs to the failed attempt and must not fire.
    sleeps[0]!.d.resolve();
    await flush();
    expect(posts).toHaveLength(1);
    sleeps[1]!.d.resolve();
    await flush();
    expect(posts).toHaveLength(2);
    posts[1]!.d.reject(new Error("ECONNRESET"));
    await flush();
    expect(sleeps.at(-1)!.ms).toBe(retryWait(1));
    expect(retryWait(1)).toBe(2 * retryWait(0));
    expect(retryWait(30)).toBe(30_000);
  });

  it("retries a claim the host refused, as one that found no host", async () => {
    const { courier, posts, sleeps } = harness();
    const claim = observation(1, "focused");
    courier.send(claim);
    posts[0]!.d.resolve(CLOSING);
    await flush();
    expect(sleeps.map((s) => s.ms)).toEqual([CLAIM_RENEW_MS, retryWait(0)]);
    sleeps[1]!.d.resolve();
    await flush();
    expect(posts.map((p) => p.o)).toEqual([claim, claim]);
  });

  it("rests a claim the host cannot read, and says so", async () => {
    const { courier, posts, sleeps, failures } = harness();
    courier.send(observation(1, "focused"));
    posts[0]!.d.resolve(UNREADABLE);
    await flush();
    sleeps[0]!.d.resolve();
    await flush();
    expect(posts).toHaveLength(1);
    expect(sleeps).toHaveLength(1);
    expect(failures).toHaveLength(1);
  });

  it("drops a pending retry once the instance blurs", async () => {
    const { courier, posts, sleeps } = harness();
    courier.send(observation(1, "focused"));
    posts[0]!.d.reject(new Error("ECONNRESET"));
    await flush();
    courier.send(observation(2, "blurred"));
    for (const s of sleeps) s.d.resolve();
    await flush();
    expect(posts.map((p) => p.o.seq)).toEqual([1, 2]);
  });

  it("rests a claim the host answered while it was live", async () => {
    const { courier, posts, sleeps } = harness();
    courier.send(observation(1, "focused"));
    posts[0]!.d.resolve(TAKEN);
    await flush();
    sleeps[0]!.d.resolve();
    await flush();
    expect(posts).toHaveLength(1);
  });
});
