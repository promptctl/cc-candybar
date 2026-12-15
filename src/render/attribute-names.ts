// [LAW:one-source-of-truth] The style attributes a frame carries, by name:
// the frame, its decoder and the window panel's wire all read this list. It
// imports nothing, so the page loads it too. The frame checks it against
// rich-js's attributes at compile time, so one rich-js adds fails the build,
// not a frame's decode.
export const ATTRIBUTE_NAMES = [
  "reverse",
  "frame",
  "bold",
  "dim",
  "italic",
  "blink",
  "rapidBlink",
  "conceal",
  "strike",
  "encircle",
  "overline",
] as const;
export type Attribute = (typeof ATTRIBUTE_NAMES)[number];
