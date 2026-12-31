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

/** A fresh tracker for one view's completed output and displayed input. */
export interface DisplayOutput<Picture, Hit> {
  read(): Picture | undefined;
  /** Use active for the query and for any action retained from its result. */
  pick(
    desktop: { readonly x: number; readonly y: number },
    active: () => boolean,
  ): Hit;
  submit(picture: Picture): symbol;
  complete(ticket: symbol): boolean;
  discard(ticket: symbol): boolean;
  /** Synchronously invalidate the picture, pending tickets and held hits. */
  dispose(): void;
}

/** Report the actual outcome of this frame once. */
export interface DisplayReport {
  displayed(): boolean;
  discard(): boolean;
}

export interface DisplayFrame<Picture> {
  readonly picture: Picture;
  /** Report display or discard separately from the backend's last use. */
  submit(report: DisplayReport): { readonly lastUse: Later<void> };
}

export interface DisplaySurface<Picture, Hit, Target> {
  readonly ended: Promise<DisplayEnd>;
  read(): Picture | undefined;
  pick(desktop: { readonly x: number; readonly y: number }): Hit;
  dispose(): void;
  /** Wait for the display outcome and last use. Resolve false if the frame never displayed. */
  present(
    prepare: (target: Target) => Later<DisplayFrame<Picture>>,
  ): Promise<boolean>;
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
    // Record loss for every output before calling any authored tracker.
    const drain = generation.scope.retire(end);
    const close = Array.from(generation.surfaces, (stop) => stop(end));
    for (const dispose of close) dispose?.();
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
    async open<Picture, Hit, Target>(
      makeOutput: () => DisplayOutput<Picture, Hit>,
      acquireSurface: (
        device: Device,
        resources: DisplayResources,
      ) => Later<Target>,
    ): Promise<DisplaySurface<Picture, Hit, Target>> {
      const output = makeOutput();
      const generation = device();
      const scope = resourceScope(release);
      const active = () => !scope.end && !generation.scope.end;
      // Only waiters for an unreported display outcome need a loss notification.
      const awaitingDisplay = new Set<() => void>();
      let notify!: (reason: DisplayEnd) => void;
      const ended = new Promise<DisplayEnd>((resolve) => {
        notify = resolve;
      });

      function invalidate(reason: DisplayEnd) {
        const drain = scope.retire(reason);
        if (!drain) return;
        generation.surfaces.delete(invalidate);
        for (const abandon of awaitingDisplay) abandon();
        notify(reason);
        return () => {
          try {
            completed(output.dispose());
          } catch (error) {
            report(error);
          }
          drain();
        };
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

      function track(ticket: symbol) {
        let settle!: (shown: boolean) => void;
        const outcome = new Promise<boolean>((resolve) => {
          settle = resolve;
        });
        function finish(shown: boolean) {
          awaitingDisplay.delete(abandon);
          settle(shown);
        }
        function abandon() {
          finish(false);
        }
        const publication: DisplayReport = {
          displayed() {
            if (scope.end || !output.complete(ticket)) return false;
            finish(true);
            return true;
          },
          discard() {
            if (scope.end || !output.discard(ticket)) return false;
            abandon();
            return true;
          },
        };
        awaitingDisplay.add(abandon);
        return { outcome, publication };
      }

      async function connect(): Promise<DisplaySurface<Picture, Hit, Target>> {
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
            read() {
              if (!active()) return;
              const picture = output.read();
              return active() ? picture : undefined;
            },
            pick(desktop) {
              return output.pick(desktop, active);
            },
            async present(prepare) {
              if (scope.end) return false;
              const done = scope.use();
              try {
                const frame = await prepare(target);
                if (scope.end) return false;
                const { picture, submit } = frame;
                if (typeof submit !== "function")
                  throw TypeError("invalid display submission");
                if (scope.end) return false;
                const ticket = output.submit(picture);
                if (scope.end) {
                  output.discard(ticket);
                  return false;
                }
                const { outcome, publication } = track(ticket);
                try {
                  await submit.call(frame, publication).lastUse;
                } catch (cause) {
                  lose(cause);
                }
                return outcome;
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
