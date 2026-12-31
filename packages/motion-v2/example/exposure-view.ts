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
  draw: (picture: T, exposure: Exposure) => void,
  clock: PresentationClock,
) {
  let latest: T | undefined;
  let flash: Flash | undefined;
  let cancel: (() => void) | undefined;
  let failure: Subscription["failure"];
  let reader: Subscription | undefined;

  function dispose() {
    const pending = cancel;
    cancel = undefined;
    flash = undefined;
    latest = undefined;
    reader?.unsubscribe();
    reader = undefined;
    pending?.();
  }

  function fail(error: unknown) {
    failure = { error };
    dispose();
  }

  function request() {
    if (!reader || !latest || cancel) return;
    try {
      cancel = clock.request(paint);
    } catch (error) {
      fail(error);
    }
  }

  function paint() {
    cancel = undefined;
    if (!latest) return;
    try {
      const exposure = flash ? exposureAt(flash, clock.now()) : neutral;
      if (exposure.measured === gray && exposure.stops === 0) flash = undefined;
      draw(latest, exposure);
      if (flash) request();
    } catch (error) {
      fail(error);
    }
  }

  reader = observe((picture) => {
    latest = picture;
    request();
  });
  // A subscription can supply its initial picture before it returns.
  request();

  return {
    get failure() {
      return failure ?? reader?.failure;
    },
    flash() {
      if (!reader) return;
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
