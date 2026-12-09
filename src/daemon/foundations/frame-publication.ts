import type { FrameSource, LinkSigner } from "../../click/link-signer.js";
import {
  actionTarget,
  publishedHref,
  type DrawnLink,
} from "../../render/drawn-link.js";
import { isBarLink } from "../../click/wire.js";
import { parseFrame, type Frame, type WireFrame } from "../../render/frame.js";

export type PublishFrame = (
  wire: WireFrame,
  source: FrameSource,
) => Frame<string>;

// [LAW:single-enforcer] Both host presentation paths publish the same
// clickable addresses before encoding. Links of other schemes belong to the
// terminal as drawn. The caller supplies the daemon or preview signer.
export function publishingFrames(
  signer: Pick<LinkSigner, "sign" | "signLink">,
) {
  return (wire: WireFrame, source?: FrameSource): Frame<string> => {
    const frame = parseFrame(wire);
    return {
      ...frame,
      rows: frame.rows.map((row) => ({
        ...row,
        runs: row.runs.map(({ link, ...run }) => {
          if (link === undefined) return run;
          return {
            ...run,
            link: publishLink(link, signer, source),
            ...(typeof link !== "string" &&
              link.kind === "action" &&
              link.region !== undefined && {
                region: {
                  name: link.region.name,
                  gestures: Object.fromEntries(
                    Object.entries(link.region.gestures).map(
                      ([gesture, effects]) => [
                        gesture,
                        publishLink(actionTarget(effects), signer, source),
                      ],
                    ),
                  ),
                },
              }),
          };
        }),
      })),
    };
  };
}

// The host publishes the same captured action for ANSI runs and for a
// gesture from the trusted child that actually displayed a window run.
export function publishLink(
  link: DrawnLink,
  signer: Pick<LinkSigner, "sign" | "signLink">,
  source?: FrameSource,
): string {
  const href = publishedHref(link, signer.sign);
  const issuer =
    typeof link === "string" || link.kind === "href" ? undefined : source;
  return isBarLink(href) ? signer.signLink(href, issuer) : href;
}
