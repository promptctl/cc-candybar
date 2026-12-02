// A client's end of a connection to a daemon, read as the responses it is sent.
// Shared by the cases over a stand-in daemon and the cases over one built in the
// worker, so both read a connection the same way.

import {
  encodeFrame,
  makeFrameReader,
  type Request,
  type Response,
} from "../../src/daemon/foundations/protocol";
import { ObservedChanges } from "../../scripts/lib/observed-changes";
import { nameOf, type What } from "../../scripts/lib/until";
import { untilTestEnds } from "./test-end";
import type { memoryConnection } from "./memory-connection";

export interface Opened {
  readonly client: ReturnType<typeof memoryConnection>["client"];
  readonly received: Response[];
  waitFor(reached: () => boolean, what: What): Promise<void>;
  send(req: Request): void;
  // Whether the daemon's side ended the connection.
  ended(): boolean;
}

export const openedOn = (client: Opened["client"]): Opened => {
  const received: Response[] = [];
  const replies = new ObservedChanges();
  let over = false;
  client.on(
    "data",
    makeFrameReader(
      (frame) => {
        received.push(frame as Response);
        replies.notify();
        return "more";
      },
      (err) => {
        throw err;
      },
    ),
  );
  client.on("end", () => {
    over = true;
    replies.notify();
  });
  client.on("close", () => replies.notify());
  return {
    client,
    received,
    waitFor: (reached, what) =>
      untilTestEnds(
        (end) =>
          replies.until(() => {
            if (reached()) return true;
            if (over || client.destroyed)
              throw new Error(
                `${nameOf(what)}: connection ended; received ${JSON.stringify(received)}`,
              );
            return false;
          }, end),
        what,
      ),
    send: (req) => client.write(encodeFrame(req)),
    ended: () => over,
  };
};
