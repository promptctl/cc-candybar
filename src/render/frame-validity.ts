import { Segment, type RenderOptions } from "@promptctl/rich-js";
import { frameDeadline } from "./frame-deadline.js";

// [LAW:single-enforcer] A cell that survives the fit and a layout hold
// with no visible cells both constrain when this drawing must be redone.
export function drawingValidity() {
  let until = Infinity;
  const options: Pick<RenderOptions, "onValidity" | "onStyleError"> = {
    onValidity: ({ validUntil }) => {
      until = frameDeadline(until, validUntil);
    },
    onStyleError: (error) => {
      throw error;
    },
  };
  return {
    options,
    deadline: (segments: readonly Segment[]) =>
      frameDeadline(Segment.validUntil(segments), until),
  };
}
