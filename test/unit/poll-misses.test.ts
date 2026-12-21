import { MailboxHistory } from "../../src/daemon/poll-misses";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import type { Monotonic } from "../../src/time";

test("a miss includes the pre-existing holder, reports the gap and times nested work only once", () => {
  const mailbox = new MailboxHistory(DEFAULT_RENDERER_NAME);
  mailbox.begin("start", null, 1, 0 as Monotonic);
  const waiting = mailbox.watch();
  mailbox.begin("config", null, 0, 2 as Monotonic);
  mailbox.end(10 as Monotonic, 4 as Monotonic);
  mailbox.end(15 as Monotonic, 1 as Monotonic);
  for (let i = 0; i < 100; i++) {
    mailbox.begin("due", null, 0, (20 + i) as Monotonic);
    mailbox.end((21 + i) as Monotonic, null);
  }
  const result = waiting();
  expect(result.turns[0]).toMatchObject({kind: "start", landingMs: 6});
  expect(result.omitted).toBeGreaterThan(0);
  expect(result.omitted + result.turns.length).toBe(102);
  expect(result.turns.at(-1)).toMatchObject({kind: "due", start: 119});
});
