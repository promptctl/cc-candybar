import { useLayoutEffect, useRef, useState } from "react";
import type { Project } from "../../examples/plugins/service/projects.mjs";
import { Icon } from "./icons";

type Stage = 0 | 1 | 2 | 3;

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

interface Workspace {
  terminal: "loading" | "unavailable" | "ready";
  requirement: string;
  progress?: string;
  loaded?: boolean;
  project: Pick<Project, "title" | "goal" | "act">;
}

// [LAW:one-source-of-truth] The chosen project names the first thing to
// try. The guidance around it is the same for every project.
function firstRequest({ requirement, progress, loaded, project }: Workspace) {
  if (requirement)
    return project.act + ", then open Tests in Candybar to see what failed. The site and its checks work without Qwen.";
  if (progress)
    return "Follow Qwen’s progress in Candybar. When it’s idle, send a request in the terminal or try the preview again.";
  return (
    project.act +
    ". " +
    (loaded ? "" : "Your next message will reload Qwen. ") +
    "Edit the request in the terminal and press Enter. Then try the preview again."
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
  const { terminal } = workspace;
  const [stage, set] = useState<Stage>(0);
  const [phrase] = useState(invitation);
  const panel = useRef<HTMLDivElement>(null);
  const replay = useRef<HTMLButtonElement>(null);
  const active = stage !== 0;
  const dismiss = () => set(0);
  function finish() {
    dismiss();
    replay.current?.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    if (!active) return;
    const card = panel.current!;
    card.querySelector<HTMLButtonElement>(".tour-next")!.focus({ preventScroll: true });
    card.closest(".lab")!.scrollIntoView({ block: "nearest" });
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
      label: active ? "Stop tutorial" : "Start tutorial",
      title: active ? "Stop tutorial" : "Start tutorial · " + phrase,
      onClick: active ? finish : () => set(1),
    },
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
                  : workspace.project.title}
            </h3>
          </div>
          {stage === 1 && (
            <p>
              Use Qwen and Candybar to work on this web app. After the first download, your chosen model
              runs locally in your browser.
            </p>
          )}
          {stage === 2 && (
            <p>
              Only Qwen can edit index.html. Use Candybar to track Qwen’s session, the app’s status and test
              results. Select a reading to rerun tests or restart the server.
            </p>
          )}
          {stage === 3 && (
            <p>
              {workspace.project.goal} {firstRequest(workspace)} Use <strong>⌖ Inspect</strong> to see how a
              reading works.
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
