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

interface RetainedInk {
  readonly scene: LightingScene;
  readonly shade: ReturnType<typeof shadeView>;
  readonly uploads: ReadonlyArray<{
    readonly ink: RasterUpload;
    readonly byte: number;
  }>;
}

export function shadowRaster<V extends symbol>(
  view: V,
  samples: readonly SurfaceSample[],
  nominated: symbol | undefined,
  resources: DisplayResources,
  cost: ReturnType<typeof shadowDrawWork>,
) {
  const bounds = { width: samples.length, height: 1 };
  let retained: RetainedInk | undefined;
  function release(ink: RasterUpload) {
    ink.dispose();
    cost.released++;
  }
  resources.defer(() => {
    for (const { ink } of retained?.uploads ?? []) release(ink);
    retained = undefined;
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
        if (retained?.scene !== scene) {
          const previous = retained;
          const selected =
            previous?.scene.sources === scene.sources
              ? previous.shade
              : shadeView(scene.sources, nominated);
          if (selected !== previous?.shade)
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
          const uploads = bytes.map((byte, i) => {
            const prior = previous?.uploads[i];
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
          retained = { scene, shade: selected, uploads };
        }
        const mapping = { x: pan, y: 0, scale: 1 };
        const next = rasterPicture<V, symbol>(
          view,
          mapping,
          bounds,
          retained.uploads.map(({ ink }, x) => ({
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
