import pages from "../../studio.json" with { type: "json" };
import { fromLink } from "./transfer";
export { withCurve } from "./transfer";

// [LAW:one-way-deps] The Shatter page can transfer a shape without loading
// the other renderers. Each receiving track owns its units and endpoints.
export const shatterTrack = { from: 0.5, to: 2 };
export const destinations = pages.filter(page => page.slug !== "shatter");
export function destination(slug: string) {
  const page = pages.find(page => page.slug === slug);
  if (!page) throw Error("Register the studio destination for " + slug);
  return page;
}
// A transferred shape is an edit, so refreshing after another edit should
// restore the new draft. Named anchors such as #relay are ordinary navigation.
export function consumeCurve() {
  const curve = fromLink(location.hash);
  if (curve) history.replaceState(history.state, "", location.pathname + location.search);
  return curve;
}
