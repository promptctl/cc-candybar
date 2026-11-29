import { until } from "../../scripts/lib/until";
import { eventually } from "../helpers/test-end";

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

// The test-end form is this wait bound to its test's signal, so a signal its
// owner aborts here stands for the test's end.
test("a wait its signal cuts off throws naming what it waited for and what it last saw", async () => {
  const ended = new AbortController();
  let probes = 0;
  const waiting = until(
    () => {
      probes += 1;
      return unanswered();
    },
    () => "the guardian's answer; probes: " + probes,
    ended.signal,
  );
  ended.abort(new Error("its test ended"));
  await expect(waiting).rejects.toThrow(
    "the guardian's answer; probes: 1 did not hold before its test ended",
  );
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
