// A template string carries terminal colours and hyperlinks before layout.
// Keep the text between escapes intact, including tabs, line ends and bidi text.
import {
  AnsiDecoder,
  OSC8,
  RichText,
  Segment,
  Style,
  StyleSyntaxError,
} from "@promptctl/rich-js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { hrefOfDrawnLink, type LinkTarget } from "../render/drawn-link.js";
import { encodeSegments } from "../render/frame.js";
import { linkFromStyle, styleWithLink } from "../render/link-style.js";
import { resolvedStyle } from "../render/rich-theme.js";

const escapes = new RegExp(OSC8.source + "|(\\x1b\\[[0-9;:]*m)", "g");

// A terminal follows the URI. Candybar also needs the gesture bindings that
// produced it. Only an id issued in the current draw can recover those bindings.
export function drawnStringLinks(seed: string): () => DrawnStringLinks {
  const key = hexToBytes(seed);
  let draw = 0;
  return () => {
    const prefix = String(++draw) + "/";
    return new DrawnStringLinks((index) =>
      bytesToHex(hmac(sha256, key, new TextEncoder().encode(prefix + index))),
    );
  };
}

export class DrawnStringLinks {
  constructor(private readonly handle: (index: number) => string) {}
  private readonly ids = new Map<string, string>();
  private readonly targets = new Map<string, LinkTarget>();

  id(marker: string, target: LinkTarget): string {
    const known = this.ids.get(marker);
    if (known !== undefined) return known;
    const id = "id=" + this.handle(this.ids.size);
    this.ids.set(marker, id);
    this.targets.set(id, target);
    return id;
  }

  read(params: string, uri: string): LinkTarget | string {
    const target = this.targets.get(params);
    return target !== undefined && hrefOfDrawnLink(target) === uri
      ? target
      : uri;
  }
}

export function styledString(text: RichText, links?: DrawnStringLinks): string {
  const { plain, spans } = text;
  if (plain === "") return plain;
  const base = resolvedStyle(text.style);
  if (base.isNull && spans.length === 0) return plain;

  function encode(label: string, style: Style): string {
    const link = linkFromStyle(style);
    const uri = link === undefined ? undefined : hrefOfDrawnLink(link);
    // The terminal encoder seals bidi controls for their final destination.
    // Capture only its wrappers here. The label still belongs to the paragraph
    // the caller is assembling. A closing SGR or OSC 8 has no newline.
    const wrapper = encodeSegments(
      [new Segment("\n", style.withLink(uri))],
      "truecolor",
    );
    const at = wrapper.lastIndexOf("\n");
    const bytes = wrapper.slice(0, at) + label + wrapper.slice(at + 1);
    const id =
      typeof link === "object" ? links?.id(style.link!, link) : undefined;
    // SGR is final terminal paint. Alpha and explicit attribute clears still
    // need to compose with the enclosing segment's style after this capture.
    const layered =
      style.underline === false ||
      Object.values(style.attributes).includes(false) ||
      [style.color, style.bgcolor, style.underlineColor].some(
        (c) => (c?.value?.alpha ?? 1) < 1,
      );
    const paint = layered
      ? "paint=" + encodeURIComponent(style.withLink(undefined).toString())
      : undefined;
    if (id === undefined && paint === undefined) return bytes;
    if (uri === undefined)
      return `\x1b]8;${paint};\x1b\\${bytes}\x1b]8;;\x1b\\`;
    return bytes.replace(OSC8, (_open, params: string, url: string) => {
      const fields = [id ?? params, paint].filter(Boolean).join(":");
      return `\x1b]8;${fields};${url}\x1b\\`;
    });
  }

  if (spans.length === 0) return encode(plain, base);
  // Walk span boundaries in text order. Overlaps compose in declaration order.
  const events = new Map<number, number[]>();
  for (const [index, span] of spans.entries()) {
    for (const at of [span.start, span.end]) {
      const entries = events.get(at);
      if (entries === undefined) events.set(at, [index]);
      else entries.push(index);
    }
  }
  events.set(plain.length, events.get(plain.length) ?? []);
  const active = new Map<number, Style>();
  const parts: string[] = [];
  let start = 0;
  for (const end of [...events.keys()].sort((a, b) => a - b)) {
    if (end > start) {
      let style = base;
      for (const index of [...active.keys()].sort((a, b) => a - b))
        style = style.add(active.get(index));
      parts.push(encode(plain.slice(start, end), style));
    }
    for (const index of events.get(end)!) {
      const span = spans[index]!;
      if (span.end === end) active.delete(index);
      else active.set(index, resolvedStyle(span.style));
    }
    start = end;
  }
  return parts.join("");
}

export function fromStyledString(
  text: string,
  links?: DrawnStringLinks,
): RichText {
  if (!text.includes("\x1b") && !text.includes("\x9d"))
    return new RichText(text);
  const parts: RichText[] = [];
  let sgr = Style.null();
  let paint: Style | undefined;
  let link: LinkTarget | string | undefined;
  let decoder: AnsiDecoder | undefined;
  let start = 0;
  function append(end: number): void {
    if (end > start)
      parts.push(
        new RichText(text.slice(start, end), {
          style:
            link === undefined
              ? (paint ?? sgr)
              : styleWithLink(paint ?? sgr, link),
        }),
      );
  }
  for (const match of text.matchAll(escapes)) {
    append(match.index);
    const [, params, uri, codes] = match;
    if (codes !== undefined) {
      decoder ??= new AnsiDecoder();
      const sample = decoder.decodeLine(codes + "x");
      sgr = resolvedStyle(sample.spans[0]?.style ?? sample.style);
    } else {
      const fields = params!.split(":");
      const id = fields.find((field) => field.startsWith("id=")) ?? "";
      link = uri ? (links?.read(id, uri) ?? uri) : undefined;
      const look = fields.find((field) => field.startsWith("paint="));
      paint = undefined;
      if (look !== undefined) {
        // OSC parameters from external text may be malformed. Its ordinary
        // SGR and URI still describe the look a terminal draws.
        try {
          paint = Style.parse(decodeURIComponent(look.slice(6))).withLink(
            undefined,
          );
        } catch (error) {
          if (!(error instanceof URIError || error instanceof StyleSyntaxError))
            throw error;
        }
      }
    }
    start = match.index + match[0].length;
  }
  append(text.length);
  if (parts.length === 1) return parts[0]!;
  // A style boundary is inside one logical text. Appending separate RichTexts
  // would close the bidi embedding at every boundary.
  const result = new RichText(parts.map((part) => part.plain).join(""));
  let offset = 0;
  for (const part of parts) {
    const end = offset + part.plain.length;
    result.stylize(part.style, offset, end);
    offset = end;
  }
  return result;
}
