// A drawn frame encoded for its destination, as the renderer hands it to the
// host: the response's JSON text, which the host sends its client unread.

import type { Response } from "../daemon/foundations/protocol.js";
import { isBarLink } from "../click/wire.js";
import { actionTarget, hrefOfDrawnLink, type DrawnLink } from "./drawn-link.js";
import type { FeedEncoding, RenderEncoding } from "./encodings.js";
import { composeBar, type Frame } from "./frame.js";
import { hitMapOf } from "./hit-map.js";

// [LAW:dataflow-not-control-flow] A render's answer in each encoding, looked up
// by the value the request names. Keyed by the type, so a new encoding names
// its answer here or fails to compile.
const RENDER_ANSWERS: Readonly<
  Record<RenderEncoding, (frame: Frame<string>) => Response>
> = {
  ansi: (frame) => ({ ok: true, output: composeBar(frame) }),
  frame: (frame) => ({ ok: true, frame }),
};

// [LAW:dataflow-not-control-flow] A lane's pushed frame in each encoding its
// lane names (src/config/lanes.ts): a render's answer, or the ANSI with the
// hit map a hit-testing follower reads.
const FEED_ANSWERS: Readonly<
  Record<FeedEncoding, (frame: Frame<string>) => Response>
> = {
  ...RENDER_ANSWERS,
  "hit-mapped": (frame) => ({
    ok: true,
    output: composeBar(frame),
    hits: hitMapOf(frame),
  }),
};

// [LAW:single-enforcer] The one path from a draw to the bytes its client is
// sent. Each bar link ends with the tail `tailed` gives it (its daemon, its
// session and the daemon's token); a link of another scheme belongs to the
// terminal as drawn.
export function drawnAnswer(
  frame: Frame,
  encoding: FeedEncoding,
  tailed: (href: string) => string,
): string {
  const place = (link: DrawnLink): string => {
    const href = hrefOfDrawnLink(link);
    return isBarLink(href) ? tailed(href) : href;
  };
  return JSON.stringify(FEED_ANSWERS[encoding](placedFrame(frame, place)));
}

// A frame with each link at the address `place` gives it, and each region's
// other gestures as the links they open.
function placedFrame(
  frame: Frame,
  place: (link: DrawnLink) => string,
): Frame<string> {
  return {
    ...frame,
    rows: frame.rows.map((row) => ({
      ...row,
      runs: row.runs.map(({ link, ...run }) =>
        link === undefined
          ? run
          : {
              ...run,
              link: place(link),
              ...(typeof link !== "string" &&
                link.kind === "action" &&
                link.region !== undefined && {
                  region: {
                    name: link.region.name,
                    gestures: Object.fromEntries(
                      Object.entries(link.region.gestures).map(
                        ([gesture, effects]) => [
                          gesture,
                          place(actionTarget(effects)),
                        ],
                      ),
                    ),
                  },
                }),
            },
      ),
    })),
  };
}
