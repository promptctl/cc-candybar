import { Region } from "@promptctl/candymotion";

// A provider can return fresh point objects for each traversal.
export class CopiedRegion<S extends symbol> extends Region<S> {
  override get contours() {
    return Object.freeze(
      super.contours.map((loop) =>
        Object.freeze(loop.map((point) => Object.freeze({ ...point }))),
      ),
    );
  }
}
