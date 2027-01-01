import { parseCurve, type Curve } from "./easing";

export function withCurve(file: string, curve: Curve) {
  return file + "#curve=" + encodeURIComponent(JSON.stringify(curve));
}
export function fromLink(hash: string) {
  const text = new URLSearchParams(hash.slice(1)).get("curve");
  return text === null ? undefined : parseCurve(JSON.parse(text));
}
