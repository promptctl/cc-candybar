// The pane a session draws, read as a client of its feed reads it: each frame
// as it arrives, with the time it came, and the links a frame draws. Shared by
// the daemon's process tests and the benchmarks, so a fix to how a feed's
// refusal or a link is read lands in one place.

import { decodeAnsi, Style } from "@promptctl/rich-js";

import { effectsOf, type DecodedEffect } from "../../src/click/read.js";
import {
  openFrameStream,
  type StreamEnd,
} from "../../src/daemon/client-frames.js";
import type { Response } from "../../src/daemon/foundations/protocol.js";
import { systemTimekeeper } from "./system-clock.js";
import { ObservedChanges } from "./observed-changes.js";

type FrameWait = (
  wait: (end: AbortSignal) => Promise<void>,
  what: () => string,
) => Promise<void>;

export const urlsOfAnsi = (output: string): string[] =>
  decodeAnsi(output).spans.flatMap(({ style }) =>
    style instanceof Style && style.link !== undefined ? [style.link] : [],
  );

export function observePane(
  sockPath: string,
  session: string,
  within: FrameWait,
) {
  // Each message with the time it arrived, on the machine's monotonic clock.
  const frames: Array<{ readonly message: Response; readonly at: number }> = [];
  const changes = new ObservedChanges();
  let ended: StreamEnd | null = null;
  const stream = openFrameStream(
    sockPath,
    session,
    "pane",
    (message) => {
      frames.push({ message, at: systemTimekeeper.monotonic() });
      changes.notify();
    },
    (end) => {
      ended = end;
      changes.notify();
    },
  );
  const outputs = () =>
    frames.flatMap(({ message, at }) =>
      message.ok && "output" in message ? [{ ansi: message.output, at }] : [],
    );
  // The first frame at or after `since` whose text `matches`.
  const waitForFrame = async (
    matches: (text: string) => boolean,
    wanted: string,
    since = -Infinity,
  ): Promise<{ readonly ansi: string; readonly at: number }> => {
    const found = () =>
      outputs().find(
        ({ ansi, at }) => at >= since && matches(decodeAnsi(ansi).plain),
      );
    const seen = () =>
      `${wanted} (last pane message: ${JSON.stringify(ended ?? frames.at(-1)?.message)})`;
    await within(
      (end) =>
        changes.until(() => found() !== undefined || ended !== null, end),
      seen,
    );
    const match = found();
    if (match === undefined) throw new Error(seen());
    return match;
  };
  return {
    waitFor: async (
      matches: (text: string) => boolean,
      wanted: string,
    ): Promise<string> => (await waitForFrame(matches, wanted)).ansi,
    // The frame as it arrived, and when: a frame faster than the ask is found.
    waitForFrame,
    // The newest frame's ANSI, null before any has come.
    latest: (): string | null => outputs().at(-1)?.ansi ?? null,
    close: stream.close,
  };
}

// [LAW:single-enforcer] THE search over rendered affordances: decode each
// URL's effects and keep the first the predicate accepts. Every caller asks
// "which link DOES this?" — by verb, key and value, the facts the daemon acts
// on — rather than by the link's text or its position in the bar, so a
// re-glyphed or re-ordered control does not move the test. A URL that fails to
// decode is not a candidate (a rendered link this codec cannot read is not an
// affordance the daemon would honor either).
export function findUrl(
  urls: readonly string[],
  match: (effects: DecodedEffect[]) => boolean,
): string | undefined {
  return urls.find((u) => {
    try {
      return match(effectsOf(u));
    } catch {
      return false;
    }
  });
}
