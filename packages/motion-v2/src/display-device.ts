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

/** A backend reports whether a settled submission actually displayed. */
export type DisplayOutcome = "presented" | "discarded";

// [LAW:locality-or-seam] Device lifecycle uses only the completed-output
// operations and does not depend on how any picture is drawn or picked.
export interface DisplayOutput<Frame, Hit> {
  read(): Frame | undefined;
  submit(next: Frame): symbol;
  discard(ticket: symbol): boolean;
  complete(ticket: symbol): boolean;
  pick(desktop: { readonly x: number; readonly y: number }): Hit;
  dispose(): void;
}

export interface DisplayFrame<Frame> {
  readonly picture: Frame;
  /** Settle after the backend's last use with whether this picture displayed. Reject on failure. */
  submit(): Later<DisplayOutcome>;
}

export interface DisplaySurface<Frame, Hit, Target> {
  readonly ended: Promise<DisplayEnd>;
  /** Prepare privately. Resolve false if the surface ends before display or the submission is discarded. */
  present(
    prepare: (target: Target) => Later<DisplayFrame<Frame>>,
  ): Promise<boolean>;
  read(): Frame | undefined;
  pick(desktop: { readonly x: number; readonly y: number }): Hit;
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
      let active = true;
      return () => {
        if (!active) return;
        active = false;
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

  function report(error: unknown) {
    try {
      reportCleanup(error);
    } catch {
      // Reporting cannot interrupt the remaining releases.
    }
  }

  function release(dispose: Release) {
    try {
      completed(dispose());
    } catch (error) {
      report(error);
    }
  }

  function retire(generation: Generation<Device>, end: DisplayEnd) {
    if (current !== generation) return;
    current = undefined;
    // [LAW:single-enforcer] Every picture loses authority before any provider callback can reenter.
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
    open<Frame, Hit, Target>(
      createOutput: () => DisplayOutput<Frame, Hit>,
      acquireSurface: (
        device: Device,
        resources: DisplayResources,
      ) => Later<Target>,
    ): Promise<DisplaySurface<Frame, Hit, Target>> {
      const generation = device();
      const scope = resourceScope(release);
      let output: DisplayOutput<Frame, Hit> | undefined;
      let notify!: (reason: DisplayEnd) => void;
      const ended = new Promise<DisplayEnd>((resolve) => {
        notify = resolve;
      });

      function invalidate(reason: DisplayEnd) {
        const drain = scope.retire(reason);
        if (!drain) return;
        if (output) {
          try {
            output.dispose();
          } catch (error) {
            report(error);
          }
        }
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

      async function connect(): Promise<DisplaySurface<Frame, Hit, Target>> {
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
          const surface = createOutput();
          if (scope.end) {
            try {
              surface.dispose();
            } catch (error) {
              report(error);
            }
            refuseOpen(scope.end);
          }
          output = surface;
          return {
            ended,
            read() {
              return surface.read();
            },
            pick(desktop) {
              return surface.pick(desktop);
            },
            async present(prepare) {
              if (scope.end) return false;
              const done = scope.use();
              let ticket: symbol | undefined;
              try {
                const frame = await prepare(target);
                if (scope.end) return false;
                const { picture, submit } = frame;
                if (typeof submit !== "function")
                  throw TypeError("invalid display submission");
                if (scope.end) return false;
                ticket = surface.submit(picture);
                if (scope.end) return false;
                let outcome: DisplayOutcome;
                try {
                  outcome = await submit.call(frame);
                } catch (cause) {
                  ticket = undefined;
                  lose(cause);
                  return false;
                }
                if (scope.end) return false;
                const pending = ticket;
                ticket = undefined;
                if (outcome === "presented") return surface.complete(pending);
                if (outcome === "discarded") {
                  surface.discard(pending);
                  return false;
                }
                surface.discard(pending);
                throw RangeError("invalid display outcome");
              } catch (cause) {
                if (ticket !== undefined && !scope.end) surface.discard(ticket);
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
