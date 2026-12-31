import type { Subscription } from "@promptctl/candymotion";

export interface Exposure {
  readonly stops: number;
  readonly measured: number;
  readonly reference: number;
}

export interface PresentationClock {
  /** Monotonic presentation milliseconds. */
  now(): number;
  /** Request a later paint and return its cancellation. */
  request(paint: () => void): () => void;
}

interface Flash {
  readonly start: number;
  readonly initialStops: number;
}

const gray = 0.2;
const bright = 0.8;
const darkTarget = Math.log2(gray / bright);
const neutral: Exposure = Object.freeze({
  stops: 0,
  measured: gray,
  reference: gray,
});

function adapt(stops: number, target: number, seconds: number) {
  return Math.max(stops - 2 * seconds, Math.min(target, stops + seconds));
}

// Integrate from the announced change instants. A paint can miss the
// entire bright span and still land at the correct point in recovery.
function exposureAt(flash: Flash, now: number): Exposure {
  const seconds = (now - flash.start) / 1000;
  const darkened = adapt(flash.initialStops, darkTarget, Math.min(seconds, 1));
  const stops =
    seconds < 1 ? darkened : adapt(darkened, neutral.stops, seconds - 1);
  return {
    stops,
    measured: seconds < 1 ? bright : gray,
    reference: gray * 2 ** stops,
  };
}

/** Each window observes retained accepted pictures and owns its own exposure. */
export function exposureView<T extends object>(
  observe: (show: (picture: T) => void) => Subscription,
  draw: (picture: T, exposure: Exposure) => undefined,
  clock: PresentationClock,
) {
  let latest: T | undefined;
  let flash: Flash | undefined;
  let cancel: (() => void) | undefined;
  let failure: Subscription["failure"];
  let reader: Subscription | "opening" | undefined = "opening";

  function dispose() {
    const pending = cancel;
    const attached = reader;
    reader = undefined;
    cancel = undefined;
    flash = undefined;
    latest = undefined;
    pending?.();
    if (attached !== "opening") attached?.unsubscribe();
  }

  function fail(error: unknown) {
    failure = { error };
    dispose();
  }

  function observing() {
    if (!reader || reader === "opening") return false;
    const stopped = reader.failure;
    if (!stopped) return true;
    fail(stopped.error);
    return false;
  }

  function request() {
    if (!latest || !observing() || cancel) return;
    try {
      cancel = clock.request(paint);
    } catch (error) {
      fail(error);
    }
  }

  function paint() {
    cancel = undefined;
    if (!latest || !observing()) return;
    try {
      const exposure = flash ? exposureAt(flash, clock.now()) : neutral;
      if (exposure.measured === gray && exposure.stops === 0) flash = undefined;
      const result: unknown = draw(latest, exposure);
      if (result !== undefined) {
        // A JavaScript painter can return a promise from another window.
        // Observe its rejection even though this view closes immediately.
        void Promise.resolve(result).catch(() => undefined);
        throw TypeError("expected a synchronous paint returning undefined");
      }
      if (flash) request();
    } catch (error) {
      fail(error);
    }
  }

  try {
    reader = observe((picture) => {
      if (!reader) return;
      latest = picture;
      request();
    });
    // A subscription can supply its initial picture before it returns.
    request();
  } catch (error) {
    fail(error);
  }

  return {
    get failure() {
      return failure ?? (reader === "opening" ? undefined : reader?.failure);
    },
    flash() {
      if (!observing()) return;
      const start = clock.now();
      flash = {
        start,
        initialStops: flash ? exposureAt(flash, start).stops : neutral.stops,
      };
      request();
    },
    resize: request,
    dispose,
  };
}
