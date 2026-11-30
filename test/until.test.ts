import { holdsWithin, until } from "../scripts/lib/until";
import { eventually } from "./helpers/test-end";

// A probe that has not answered yet, as a tmux call still in flight.
const unanswered = () => new Promise<boolean>(() => {});

test("a wait that holds returns", async () => {
  await expect(
    eventually(() => true, "a held answer"),
  ).resolves.toBeUndefined();
  await expect(
    eventually(() => Promise.resolve(true), "an answer that arrives"),
  ).resolves.toBeUndefined();
});

test("a wait its budget cuts off throws naming what it waited for and what it last saw", async () => {
  let probes = 0;
  await expect(
    until(
      () => {
        probes += 1;
        return unanswered();
      },
      () => "the guardian's answer; probes: " + probes,
      1,
    ),
  ).rejects.toThrow("the guardian's answer; probes: 1 did not hold within 1ms");
});

// A fixture torn down at a test's end answers nothing a probe could trust.
test("a wait whose bound ends between probes probes no more", async () => {
  const stop = new AbortController();
  let probes = 0;
  const held = holdsWithin(() => {
    probes += 1;
    queueMicrotask(() => stop.abort());
    return false;
  }, stop.signal);
  await expect(held).resolves.toBe(false);
  expect(probes).toBe(1);
});

test("a probe that throws fails the wait with its own error", async () => {
  const lost = new Error("no server running on the private socket");
  await expect(
    eventually(() => {
      throw lost;
    }, "the server's answer"),
  ).rejects.toBe(lost);
  await expect(
    eventually(() => Promise.reject(lost), "the server's answer"),
  ).rejects.toBe(lost);
});
