import {
  FrameSequence,
  RichText,
  Style,
  Segment,
  type Renderable,
  type RenderOptions,
} from "@promptctl/rich-js";
import { MOVING_FPS } from "../config/lanes.js";

const glyphs = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
const sequence = new FrameSequence(
  glyphs.map((glyph) => ({
    seconds: 1 / MOVING_FPS,
    text: new RichText(glyph),
  })),
);
const mark = "candybar.rendererSpinner";
const style = Style.fromMeta({ [mark]: true });
const marked = (s: unknown): s is Style =>
  s instanceof Style && s.meta?.[mark] === true;

// [LAW:one-source-of-truth] A spinner fits and receives pointer bindings as
// one ordinary cell. Both terminal and window draws sample this same sequence.
export const spinnerText = () => new RichText(glyphs[0], { style });

export class SpinnerStrip implements Renderable {
  constructor(readonly content: Renderable) {}

  static place(strip: Renderable, cells: readonly RichText[]): Renderable {
    const present = cells.some(
      (cell) =>
        cell.plain.includes(glyphs[0]) &&
        (marked(cell.style) || cell.spans.some((span) => marked(span.style))),
    );
    return present ? new SpinnerStrip(strip) : strip;
  }

  layoutSnapshot() {
    return this.content.layoutSnapshot?.();
  }

  *render(options: RenderOptions): Iterable<Segment> {
    const at = options.frame?.time ?? 0;
    for (const part of this.content.render(options)) {
      if (!marked(part.style) || !part.text.includes(glyphs[0])) {
        yield part;
        continue;
      }
      const validity = {
        validFrom: sequence.validFrom(at),
        validUntil: sequence.validUntil(at),
      };
      options.onValidity?.(validity);
      yield new Segment(
        part.text.replaceAll(glyphs[0], sequence.at(at).plain),
        part.style.add(new Style({ validity })),
        part.control,
      );
    }
  }
}
