import {
  AnsiDecoder,
  OSC8,
  RichText,
  RichTextBuilder,
  Style,
  type TextStyle,
} from "@promptctl/rich-js";
import { isBarLink } from "../click/wire.js";

const formatting = new RegExp(OSC8.source + "|\\x1b\\[[0-9;:]*m", "g");

// A separator preserves the boundary between visible pieces when scanning
// format tokens. An empty replacement gives the scalar the template publishes.
export const withoutInputFormatting = (
  source: string,
  separator = "",
): string => source.replace(formatting, separator);

// [LAW:single-enforcer] External data may carry ordinary URLs, never internal
// `cc-candybar://` control addresses that publication would sign.
function stripBarLink(style: TextStyle | undefined): TextStyle | undefined {
  return style instanceof Style &&
    style.link !== undefined &&
    isBarLink(style.link.toLowerCase())
    ? style.withLink(undefined)
    : style;
}

// [LAW:effects-at-boundaries] Source strings may carry terminal paint and
// ordinary URLs. Read those attributes without running the label through a
// terminal line editor: tabs, directional controls and trailing lines belong
// to the segment's layout. Native template output never crosses this boundary.
export function inputText(source: string): RichText {
  if (!source.includes("\x1b") && !source.includes("\x9d"))
    return new RichText(source);
  const text = new RichTextBuilder();
  const decoder = new AnsiDecoder();
  let style: TextStyle | undefined;
  let start = 0;
  for (const match of source.matchAll(formatting)) {
    text.append(source.slice(start, match.index), style);
    // Decode one character to read the active style after this escape.
    const sample = decoder.decodeLine(match[0] + "x");
    style = stripBarLink(sample.spans[0]?.style ?? sample.style);
    start = match.index + match[0].length;
  }
  text.append(source.slice(start), style);
  // A wrapping style can be replaced by an enclosing paint or link function.
  const [span] = text.spans;
  if (
    text.spans.length === 1 &&
    span?.start === 0 &&
    span.end === text.plain.length
  )
    return new RichText(text.plain, { style: span.style });
  return text.finish();
}
