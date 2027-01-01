import {
  rasterPicture,
  RasterUpload,
  type DisplayReport,
  type DisplayResources,
  type DisplaySurface,
  type RasterHit,
  type RasterPicture,
  type Tick,
} from "@promptctl/candymotion";
import {
  shadeView,
  type Screen,
  type SparkSet,
  type SurfaceSample,
} from "./shadow-light.js";

export interface LightingScene {
  readonly sources: SparkSet;
  readonly screen: Screen;
  readonly when: Tick;
}

export interface RasterTarget {
  submit(
    bytes: Uint8Array,
    report: DisplayReport,
  ): {
    readonly lastUse: void | PromiseLike<void>;
  };
}

export const shadowDrawWork = () => ({
  lightSamples: 0,
  selectionVisits: 0,
  visited: 0,
  rejected: 0,
  rays: 0,
  fillTerms: 0,
  uploads: 0,
  uploadedBytes: 0,
  released: 0,
  damagePixels: 0,
  previousRasterBytesCopied: 0,
  submittedBytes: 0,
});

export function shadowRaster<V extends symbol>(
  view: V,
  samples: readonly SurfaceSample[],
  nominated: symbol | undefined,
  resources: DisplayResources,
  cost: ReturnType<typeof shadowDrawWork>,
) {
  const bounds = { width: samples.length, height: 1 };
  let measured: LightingScene | undefined;
  let shade: ReturnType<typeof shadeView> | undefined;
  let uploads: ReadonlyArray<{
    readonly ink: RasterUpload;
    readonly byte: number;
  }> = [];
  function release(ink: RasterUpload) {
    ink.dispose();
    cost.released++;
  }
  resources.defer(() => {
    for (const { ink } of uploads) release(ink);
    uploads = [];
    measured = undefined;
    shade = undefined;
  });

  return {
    async paint(
      surface: DisplaySurface<
        RasterPicture<V, symbol>,
        RasterHit<symbol>,
        RasterTarget
      >,
      scene: LightingScene,
      pan: number,
    ) {
      return surface.present((target) => {
        if (scene !== measured) {
          const selected =
            shade && scene.sources === measured?.sources
              ? shade
              : shadeView(scene.sources, nominated);
          if (selected !== shade)
            cost.selectionVisits += selected.selectionVisits;
          // [LAW:effects-at-boundaries] Resolve the complete lighting reading
          // before changing the retained ink. A later swatch can fail.
          const bytes = samples.map((site) => {
            const { value, work } = selected.sample(
              site,
              scene.when,
              scene.screen,
            );
            cost.lightSamples++;
            cost.visited += work.visited;
            cost.rejected += work.rejected;
            cost.rays += work.rays;
            cost.fillTerms += work.fillTerms;
            return Math.round(255 * (value / (1 + value)));
          });
          uploads = bytes.map((byte, i) => {
            const prior = uploads[i];
            if (prior?.byte === byte) return prior;
            if (prior) release(prior.ink);
            const ink = new RasterUpload({
              x: 0,
              y: 0,
              width: 1,
              height: 1,
              pixels: Uint8Array.of(byte),
            });
            cost.uploads++;
            cost.uploadedBytes += ink.byteLength;
            return { ink, byte };
          });
          shade = selected;
          measured = scene;
        }
        const mapping = { x: pan, y: 0, scale: 1 };
        const next = rasterPicture<V, symbol>(
          view,
          mapping,
          bounds,
          uploads.map(({ ink }, x) => ({
            ink,
            destination: { x, y: 0 },
            blend: "over",
            targets: [],
          })),
          // [LAW:one-source-of-truth] Only an actually displayed raster can
          // serve as the basis of a subsequent paint on this surface.
          surface.read(),
        );
        return {
          picture: next,
          submit(report) {
            const bytes = next.pixels();
            const submission = target.submit(bytes, report);
            cost.damagePixels +=
              (next.damage?.width ?? 0) * (next.damage?.height ?? 0);
            cost.previousRasterBytesCopied += next.copiedBytes;
            cost.submittedBytes += bytes.byteLength;
            return submission;
          },
        };
      });
    },
  };
}
