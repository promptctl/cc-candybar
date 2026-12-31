import { pictureSurface, type Picture, type PictureHit } from "./picking.js";
import { completed } from "./operation.js";

type Release = () => undefined;
type Later<T> = T | PromiseLike<T>;

export interface DisplayResources {
  /** Register each acquisition as soon as it succeeds. */
  defer(release: Release): void;
  /** Report loss of this device or this surface. */
  lose(cause: unknown): void;
}

export type DisplayEnd =
  | { readonly kind: "disposed" }
  | { readonly kind: "device" | "surface"; readonly cause: unknown };

export interface DisplayFrame<
  V extends symbol,
  R extends symbol,
  W extends symbol,
> {
  readonly picture: Picture<V, R, W>;
  /** Fulfill on presentation, or reject on failure. Settle only after the backend's last use. */
  submit(): Later<void>;
}

export interface DisplaySurface<
  V extends symbol,
  R extends symbol,
  W extends symbol,
  Target,
> {
  readonly ended: Promise<DisplayEnd>;
  /** Prepare privately. Resolve false if the surface ends before display. */
  present(
    prepare: (target: Target) => Later<DisplayFrame<V, R, W>>,
  ): Promise<boolean>;
  read(): Picture<V, R, W> | undefined;
  pick(desktop: { readonly x: number; readonly y: number }): PictureHit<R, W>;
  dispose(): void;
}

/**
 * A retired scope may still be in use. Clear its releases before invoking
 * them, so a release can reenter the device without reviving old ownership.
 */
function resourceScope(release: (dispose: Release) => void) {
  let users = 0;
  let end: DisplayEnd | undefined;
  const releases: Release[] = [];
  function drain() {
    if (!end || users) return;
    for (const dispose of releases.splice(0).reverse()) release(dispose);
  }
  return {
    get end() {
      return end;
    },
    defer(dispose: Release) {
      releases.push(dispose);
      drain();
    },
    use(): Release {
      users++;
      return () => {
        users--;
        drain();
      };
    },
    retire(reason: DisplayEnd) {
      if (end) return;
      end = reason;
      return drain;
    },
  };
}

type EndSurface = (end: DisplayEnd) => (() => void) | undefined;

interface Generation<Device> {
  readonly ready: Promise<Device>;
  readonly scope: ReturnType<typeof resourceScope>;
  readonly surfaces: Set<EndSurface>;
}

const disposed = Object.freeze({ kind: "disposed" } as const);

function refuseOpen(end: DisplayEnd): never {
  throw end.kind === "disposed" ? Error("disposed display") : end.cause;
}

/** Share one acquisition among the surfaces that request this device. */
export function displayDevice<Device>(
  acquire: (resources: DisplayResources) => Later<Device>,
  reportCleanup: (error: unknown) => void,
) {
  let current: Generation<Device> | undefined;

  function release(dispose: Release) {
    try {
      completed(dispose());
    } catch (error) {
      try {
        reportCleanup(error);
      } catch {
        // Reporting cannot interrupt the remaining releases.
      }
    }
  }

  function retire(generation: Generation<Device>, end: DisplayEnd) {
    if (current !== generation) return;
    current = undefined;
    // Every picture loses authority before any provider callback can reenter.
    const drains = Array.from(generation.surfaces, (stop) => stop(end));
    const drain = generation.scope.retire(end);
    for (const clean of drains) clean?.();
    drain?.();
  }

  function device() {
    if (current) return current;
    const scope = resourceScope(release);
    // Publish the shared attempt before entering the provider.
    const ready = Promise.resolve().then(async () => {
      const done = scope.use();
      try {
        return await acquire({ defer: scope.defer, lose });
      } catch (cause) {
        lose(cause);
        throw cause;
      } finally {
        done();
      }
    });
    const generation: Generation<Device> = {
      ready,
      scope,
      surfaces: new Set(),
    };
    function lose(cause: unknown) {
      retire(generation, Object.freeze({ kind: "device", cause }));
    }
    current = generation;
    return generation;
  }

  return {
    open<V extends symbol, R extends symbol, W extends symbol, Target>(
      view: V,
      acquireSurface: (
        device: Device,
        resources: DisplayResources,
      ) => Later<Target>,
    ): Promise<DisplaySurface<V, R, W, Target>> {
      const generation = device();
      const scope = resourceScope(release);
      const output = pictureSurface<V, R, W>(view);
      let notify!: (reason: DisplayEnd) => void;
      const ended = new Promise<DisplayEnd>((resolve) => {
        notify = resolve;
      });

      function invalidate(reason: DisplayEnd) {
        const drain = scope.retire(reason);
        if (!drain) return;
        output.dispose();
        generation.surfaces.delete(invalidate);
        notify(reason);
        return drain;
      }

      function stop(reason: DisplayEnd) {
        const drain = invalidate(reason);
        if (!generation.surfaces.size) retire(generation, disposed);
        drain?.();
      }

      function lose(cause: unknown) {
        stop(Object.freeze({ kind: "surface", cause }));
      }

      function requireSurface() {
        if (scope.end) refuseOpen(scope.end);
      }

      async function connect(): Promise<DisplaySurface<V, R, W, Target>> {
        const value = await generation.ready;
        requireSurface();
        scope.defer(generation.scope.use());
        const connected = scope.use();
        try {
          const target = await acquireSurface(value, {
            defer: scope.defer,
            lose,
          });
          requireSurface();
          return {
            ended,
            read: output.read,
            pick: output.pick,
            async present(prepare) {
              if (scope.end) return false;
              const done = scope.use();
              try {
                const frame = await prepare(target);
                if (scope.end) return false;
                const { picture, submit } = frame;
                if (scope.end) return false;
                const ticket = output.submit(picture);
                if (scope.end) return false;
                try {
                  await submit.call(frame);
                } catch (cause) {
                  lose(cause);
                  return false;
                }
                return output.complete(ticket);
              } catch (cause) {
                if (scope.end) return false;
                throw cause;
              } finally {
                done();
              }
            },
            dispose() {
              stop(disposed);
            },
          };
        } catch (cause) {
          lose(cause);
          throw cause;
        } finally {
          connected();
        }
      }

      generation.surfaces.add(invalidate);
      return Promise.race([connect(), ended.then(refuseOpen)]);
    },
  };
}
