import { useLayoutEffect, useRef, useState } from "react";

// [LAW:one-source-of-truth] Highlight the mounted panes and their actual
// controls. The tour never drives the session to manufacture a screenshot.
const stops = [
  [
    "[data-area=prompt]",
    "A message from the box office",
    "Doors open in an hour. Nobody can get tickets. Your job is to get the site working. This terminal is where you’ll see evidence and talk to Qwen.",
  ],
  [
    ".bounds",
    "Start with Candybar",
    "The statusline already monitors the app, even with Qwen idle. Select a reading to see evidence in the terminal or reveal a related action.",
  ],
  [
    "[data-area=preview]",
    "Try the site",
    "This is the running homepage. Follow a link and watch the address and response code. Use the house icon to come back.",
  ],
  [
    "[data-area=editor]",
    "Watch the file change",
    "This read-only pane shows index.html. When Qwen edits it, you’ll see the draft. Each save changes what the server serves and checks.",
  ],
  [
    "[data-area=model]",
    "Bring in Qwen",
    "Qwen runs locally with WebGPU and half-precision shaders. The first download is about 870 MB. Use Load Qwen or send a first request to begin. The tour won’t download anything.",
  ],
  [
    "[data-area=prompt]",
    "Ask your own question",
    "Click the terminal, type a request at ❯ and press Enter. Watch Candybar for tool activity and usage. Ctrl+C interrupts the turn.",
  ],
  [
    "[data-inspect]",
    "Take a reading home",
    "Use Inspect to pick any segment for its template, live inputs and working config. Pick a workspace control to learn what it does without activating it.",
  ],
] as const;
const storageKey = "afterglow-tour:" + location.pathname;
function firstVisit() {
  try {
    return localStorage.getItem(storageKey) === null;
  } catch {
    return true;
  }
}

export function Tour({ available, model }: { available: boolean; model: string }) {
  const [step, go] = useState<number | null>(() => (firstVisit() ? 0 : null));
  const modal = useRef<HTMLDialogElement>(null);
  const replay = useRef<HTMLButtonElement>(null);
  const stop = step === null || !available ? null : stops[step]!;
  function finish() {
    go(null);
    try {
      localStorage.setItem(storageKey, "seen");
    } catch {
      /* A private tab can replay without storage. */
    }
    modal.current?.close();
    replay.current?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (!stop) return;
    const card = modal.current!;
    const target = card.closest(".terminal")!.querySelector<HTMLElement>(stop[0])!;
    if (!card.open) card.showModal();
    function place() {
      const box = target.getBoundingClientRect();
      const { innerWidth: w, innerHeight: h } = window;
      const width = card.offsetWidth,
        height = card.offsetHeight;
      const side = box.right + width + 36 < w || box.left > width + 36;
      const clamp = (v: number, max: number) => Math.max(10, Math.min(v, max - 10));
      const x = side
        ? box.right + width + 36 < w
          ? box.right + 20
          : box.left - width - 20
        : box.left + (box.width - width) / 2;
      const y = side
        ? box.top + (box.height - height) / 2
        : box.top > height + 28
          ? box.top - height - 18
          : box.bottom + 18;
      card.style.left = clamp(x, w - width) + "px";
      card.style.top = clamp(y, h - height) + "px";
      const ring = card.querySelector<HTMLElement>(".spot")!;
      Object.assign(ring.style, {
        left: box.left - 3 + "px",
        top: box.top - 3 + "px",
        width: box.width + 6 + "px",
        height: box.height + 6 + "px",
      });
    }
    const frame = requestAnimationFrame(() => {
      const rect = target.getBoundingClientRect();
      if (
        rect.top < 12 ||
        rect.bottom > innerHeight - 12 ||
        (rect.top < card.offsetHeight + 30 &&
          innerHeight - rect.bottom < card.offsetHeight + 30 &&
          rect.width + card.offsetWidth + 36 > innerWidth)
      )
        window.scrollBy({ top: rect.top - 16, behavior: "instant" });
      place();
      card.querySelector<HTMLElement>(".tour-next")!.focus({ preventScroll: true });
    });
    const observer = new ResizeObserver(place);
    observer.observe(target);
    observer.observe(card);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [stop]);

  const next = () => (step === stops.length - 1 ? finish() : go((step ?? 0) + 1));
  return (
    <>
      <button type="button" ref={replay} onClick={() => go(0)} disabled={!available}>
        Tour
      </button>
      <dialog
        className="tour"
        ref={modal}
        aria-labelledby="tour-title"
        aria-describedby="tour-text"
        onCancel={finish}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" && step) go(step - 1);
          if (e.key === "ArrowRight") next();
        }}
      >
        {stop && step !== null && (
          <>
            <div className="spot" aria-hidden="true" />
            <div className="tour-body" aria-live="polite">
              <div className="tour-count">
                Afterglow · {step + 1} / {stops.length}
              </div>
              <h3 id="tour-title">{stop[1]}</h3>
              <p id="tour-text">
                {stop[0] === "[data-area=model]" && model
                  ? model + ". You can explore the website, open readings and inspect the bar at any time."
                  : stop[2]}
              </p>
              <div className="tour-controls">
                <button type="button" onClick={finish}>
                  Skip tour
                </button>
                {step > 0 && (
                  <button type="button" onClick={() => go(step - 1)}>
                    Back
                  </button>
                )}
                <button className="tour-next" type="button" onClick={next}>
                  {step === stops.length - 1 ? "Explore" : "Next →"}
                </button>
              </div>
            </div>
          </>
        )}
      </dialog>
    </>
  );
}
