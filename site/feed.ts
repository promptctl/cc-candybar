// [LAW:effects-at-boundaries] Consume the same pushed answer as a terminal
// follower. Only the in-process writer can keep its signed cells for Inspect.
import { sameOrigins } from "./inspect";
import type { ServedDaemon } from "../src/daemon/daemon";
import type { Subscriber } from "../src/daemon/frame-feed";
import type { SessionId } from "../src/daemon/foundations/session-id";
import { WINDOW_GESTURES } from "../src/bar-window/page-engine";
import type { Hover } from "../src/click/gesture";
import type { OwnerFacts, Response } from "../src/daemon/foundations/protocol";
import type { Frame } from "../src/render/frame";

interface Picture {
  cells: Frame<string>;
  ansi(): string;
  beginWrite(): void;
  commit(): void;
}

export function followTerminal(
  daemon: Pick<ServedDaemon, "subscribe">,
  session: SessionId,
  changed: () => void,
  report: (owner: OwnerFacts) => Promise<unknown>,
) {
  let active = true;
  let latest: Picture | Error | undefined;
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  let queued: Parameters<Subscriber["frame"]>[1] | undefined;
  let writing: typeof queued;

  // [LAW:no-ambient-temporal-coupling] Replace only the queued picture.
  // Once xterm takes the bytes its own callback owns that one receipt.
  function offer(picture: Picture | Error, receipt?: typeof queued) {
    if (!active) return receipt?.(false);
    const first = !latest;
    const previous = queued;
    latest = picture;
    queued = receipt;
    previous?.(false);
    // The error is presented immediately, outside the xterm queue. Retire
    // the older write before it can acknowledge over the error.
    if (picture instanceof Error) writing?.(false);
    if (first) release();
    else changed();
  }

  // The browser can place controls over the actual cells. Its pointer
  // belongs to this subscription for exactly as long as those cells do.
  const id = crypto.randomUUID();
  const leave = daemon.subscribe(session, {
    sameCells: sameOrigins,
    lane: "statusline",
    owner: { id, pointer: { gestures: WINDOW_GESTURES, hover: null } },
    drawing: () => active,
    display: { kind: "placed", shown: () => active },
    refused: ({ error }) => offer(new Error(error)),
    frame(json, done, cells) {
      const reply: Response = JSON.parse(json);
      if (!reply.ok || !("output" in reply) || !cells) {
        offer(new Error(reply.ok ? "Missing terminal picture" : reply.error));
        // The error itself replaces the last confirmed answer, so returning
        // to the very same healthy bytes still delivers a recovery.
        done(true);
        return;
      }
      let receipt: typeof queued = done;
      function settle(delivered: boolean) {
        if (queued === settle) queued = undefined;
        if (writing === settle) writing = undefined;
        const complete = receipt;
        receipt = undefined;
        complete?.(delivered && active);
      }
      offer(
        {
          cells,
          ansi: () => reply.output,
          beginWrite() {
            if (queued === settle) {
              writing = settle;
              queued = undefined;
            }
          },
          commit: () => settle(true),
        },
        settle,
      );
    },
  });

  return {
    async hover(pointer: Hover) {
      if (active) await report({ id, gestures: [...WINDOW_GESTURES], ...pointer });
    },
    async read() {
      await ready;
      if (!active) return;
      if (latest instanceof Error) throw latest;
      return latest;
    },
    close() {
      active = false;
      leave();
      queued?.(false);
      writing?.(false);
      release();
    },
  };
}
