import { useLayoutEffect, useRef, useState } from "react";
import { Icon } from "./icons";

const storageKey = "afterglow-tour:" + location.pathname;
// [LAW:types-are-the-program] Only numbered stages show the tour.
type Stage = "offer" | "closed" | 1 | 2 | 3;

function firstVisit(): Stage {
  try {
    if (localStorage.getItem(storageKey)) return "closed";
  } catch (error) {
    console.warn("Cannot read the saved tour preference", error);
  }
  return "offer";
}

const invitations = [
  "You want some candy?",
  "Try it now!",
  "Give it a shot!",
  "I want candy!",
  "Pick a flavor!",
  "Unwrap Candybar!",
  "Take a bite!",
  "Help yourself!",
];

function invitation() {
  // [LAW:one-source-of-truth] Store the phrase itself. Reordering the list
  // or adding new options never changes a returning visitor’s invitation.
  const key = "cc-candybar-invitation=";
  try {
    const saved = document.cookie.split("; ").find((pair) => pair.startsWith(key));
    if (saved) return decodeURIComponent(saved.slice(key.length));
    const phrase = invitations[Math.floor(Math.random() * invitations.length)]!;
    document.cookie = key + encodeURIComponent(phrase) + "; Path=/; Max-Age=34560000; SameSite=Lax";
    return phrase;
  } catch (error) {
    console.warn("Cannot access the tour invitation cookie", error);
    return invitations[0]!;
  }
}

function Invitation({ start, picking }: { start: () => void; picking: boolean }) {
  const [phrase] = useState(invitation);
  return (
    <button
      className="tour-start"
      type="button"
      disabled={picking}
      aria-label={phrase + " Start tour"}
      onClick={start}
    >
      <span>{phrase}</span> <Icon name="next" />
    </button>
  );
}

interface Workspace {
  picking: boolean;
  terminal: "loading" | "unavailable" | "ready";
  requirement: string;
  progress?: string;
  loaded?: boolean;
}

function firstRequest({ requirement, progress, loaded }: Workspace) {
  if (requirement)
    return "Try buying a ticket, then open Tests in Candybar to see what failed. The site and its checks work without Qwen.";
  if (progress)
    return "Follow Qwen’s progress in Candybar. When it’s idle, send a request in the terminal or try buying a ticket again.";
  return (
    "Try buying a ticket. " +
    (loaded ? "" : "Click the red light to download Qwen. Wait for “Qwen ready”. ") +
    "Type a request in the terminal and press Enter. Try the link again."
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

export function useTour(workspace: Workspace) {
  const { picking, terminal } = workspace;
  const [stage, set] = useState(firstVisit);
  const panel = useRef<HTMLDivElement>(null);
  const replay = useRef<HTMLButtonElement>(null);
  const active = typeof stage === "number";

  function dismiss() {
    set("closed");
    try {
      localStorage.setItem(storageKey, "seen");
    } catch (error) {
      console.warn("Cannot save the tour preference", error);
    }
  }
  function finish() {
    dismiss();
    replay.current?.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    if (!active) return;
    const card = panel.current!;
    card.querySelector<HTMLButtonElement>(".tour-next")!.focus({ preventScroll: true });
    // On a short display the map needs the space the tool row takes.
    const lab = card.closest(".lab")!;
    if (lab.clientHeight <= innerHeight) lab.scrollIntoView({ block: "nearest" });
    else (stage === 2 ? card : lab).scrollIntoView({ block: "start" });
  }, [active, stage]);

  // [LAW:no-ambient-temporal-coupling] Both keyboard and pointer navigation
  // need the first committed bar before they can reveal the four targets.
  const showMap = terminal === "ready" ? () => set(2) : undefined;
  const waiting = terminal === "loading" ? "Loading terminal…" : "Terminal unavailable";
  const next = stage === 1 ? showMap : stage === 2 ? () => set(3) : finish;
  const back = stage === 3 ? showMap : () => set(1);

  return {
    dismiss,
    map: stage === 2,
    control: {
      ref: replay,
      play: stage === "closed",
      label: stage === "closed" ? "Start tour" : "Skip tour",
      onClick: stage === "closed" ? () => set(1) : finish,
    },
    // [LAW:effects-at-boundaries] A click inside the iframe cannot bubble
    // out. The invitation’s hit area covers the contents of the window.
    // Reserve its space during Inspect without intercepting a pick or recording a skip.
    offering: stage === "offer" && !picking,
    invitation: stage === "offer" && <Invitation picking={picking} start={() => set(1)} />,
    panel: active && (
      <div
        className="tour"
        role="region"
        aria-label="Workspace tour"
        ref={panel}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            finish();
          }
          if (e.key === "ArrowLeft" && stage > 1) back?.();
          if (e.key === "ArrowRight") next?.();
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
              {firstRequest(workspace)} Use <strong>Inspect</strong> to see how a reading works.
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
            <button type="button" aria-disabled={!back} onClick={back}>
              {back ? "Back" : waiting}
            </button>
          )}
          <button className="tour-next" type="button" aria-disabled={!next} onClick={next}>
            {!next ? (
              waiting
            ) : stage === 3 ? (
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
