import { useLayoutEffect, useRef, useState } from "react";
import { Icon } from "./icons";

const storageKey = "afterglow-tour:" + location.pathname;
type Stage = "offer" | "closed" | 1 | 2 | 3;

function firstVisit(): Stage {
  try {
    if (localStorage.getItem(storageKey)) return "closed";
  } catch {
    /* The workspace still works without persistent storage. */
  }
  return "offer";
}

interface Model {
  requirement: string;
  progress?: string;
  loaded?: boolean;
}

function firstRequest({ requirement, progress, loaded }: Model) {
  if (requirement)
    return "Try buying a ticket, then open Tests in Candybar to see what failed. The site and its checks work without Qwen.";
  if (progress)
    return "Follow Qwen’s progress in Candybar. Try buying a ticket in the web app to check the result.";
  return (
    "Try buying a ticket. " +
    (loaded ? "Type" : "Choose Load Qwen, then type") +
    " a request in the terminal and press Enter. Check the result in the web app."
  );
}

// [LAW:one-source-of-truth] A label moves with its pane. The Candybar
// arrow uses the same box as the interactive cells, even after a reflow.
export function Pointer({ children }: { children: string }) {
  return (
    <span className="tour-pointer" aria-hidden="true">
      <svg
        viewBox="0 0 46 28"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M44 3 Q15 2 4 23 M3 12 L3 24 L15 23" />
      </svg>
      {children}
    </span>
  );
}

export function useTour(picking: boolean, model: Model) {
  const [stage, set] = useState(firstVisit);
  const panel = useRef<HTMLDivElement>(null);
  const replay = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const active = typeof stage === "number";

  function dismiss() {
    set("closed");
    try {
      localStorage.setItem(storageKey, "seen");
    } catch {
      /* Dismissal still lasts for this session. */
    }
  }
  function finish() {
    returnFocus.current = true;
    dismiss();
  }
  useLayoutEffect(() => {
    if (picking && stage !== "closed") dismiss();
  }, [picking, stage]);

  useLayoutEffect(() => {
    if (returnFocus.current) {
      returnFocus.current = false;
      replay.current?.focus({ preventScroll: true });
    }
    if (!active) return;
    const card = panel.current!;
    card.querySelector<HTMLButtonElement>(".tour-next")!.focus({ preventScroll: true });
    // On a short display the map needs the space the tool row takes.
    const lab = card.closest(".lab")!;
    if (lab.clientHeight <= innerHeight) lab.scrollIntoView({ block: "nearest" });
    else (stage === 2 ? card : lab).scrollIntoView({ block: "start" });
  }, [active, stage]);

  const next = () => (stage === 3 ? finish() : set(stage === 1 ? 2 : 3));
  const back = () => set(stage === 3 ? 2 : 1);

  return {
    dismiss,
    map: stage === 2,
    control: !active && (
      <button
        ref={replay}
        type="button"
        onClick={stage === "closed" ? () => set(1) : finish}
        disabled={picking}
      >
        {stage === "closed" ? "Tour" : "Skip tour"}
      </button>
    ),
    // [LAW:effects-at-boundaries] A click inside the preview iframe cannot
    // bubble out. One sibling button receives the first gesture over all panes.
    invitation: stage === "offer" && (
      <button className="tour-start" type="button" onClick={() => set(1)}>
        <span>
          Start tour <Icon name="next" />
        </span>
      </button>
    ),
    panel: active && (
      <div
        className="tour"
        role="region"
        aria-label="Workspace tour"
        ref={panel}
        onKeyDown={(e) => {
          if (e.key === "Escape") finish();
          if (e.key === "ArrowLeft" && stage > 1) back();
          if (e.key === "ArrowRight") next();
        }}
      >
        <div aria-live="polite" aria-atomic="true">
          <div className="tour-heading">
            <span>{stage} / 3</span>
            <h3>
              {stage === 1
                ? "Run a coding agent in your browser"
                : stage === 2
                  ? "Your workspace"
                  : "Get ticket sales working"}
            </h3>
          </div>
          {stage === 1 && (
            <p>
              Use Qwen and Candybar to work on this web app. After the first download (about 870 MB), Qwen
              runs 100% offline in your browser.
            </p>
          )}
          {stage === 2 && (
            <p>
              Only Qwen can edit the source. Use Candybar to track Qwen’s session, the app’s status and test
              results. Select a reading to rerun tests or restart the server.
            </p>
          )}
          {stage === 3 && (
            <p>
              {firstRequest(model)} Use <strong>Inspect</strong> to see how a reading works.
            </p>
          )}
        </div>
        <div className="tour-controls">
          {stage < 3 && (
            <button className="tour-skip" type="button" onClick={finish}>
              Skip tour
            </button>
          )}
          {stage > 1 && (
            <button type="button" onClick={back}>
              Back
            </button>
          )}
          <button className="tour-next" type="button" onClick={next}>
            {stage === 3 ? (
              "Done"
            ) : (
              <>
                Next <Icon name="next" />
              </>
            )}
          </button>
        </div>
      </div>
    ),
  };
}
