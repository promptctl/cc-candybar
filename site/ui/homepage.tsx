import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Target } from "./inspect";

// [LAW:one-source-of-truth] The floating terminal is the workspace terminal.
// A modal puts the existing window and site above the guide, keeping both
// browsing contexts, focus handling and the running session intact.
export function useHomepage() {
  const lab = useRef<HTMLDialogElement>(null);
  const green = useRef<HTMLButtonElement>(null);
  const [mode, show] = useState<"workspace" | "preview" | "hint">("workspace");
  const home = mode !== "workspace";
  const leave = () => show("workspace");

  useLayoutEffect(() => {
    if (!home) return;
    const dialog = lab.current!;
    dialog.close();
    // [LAW:effects-at-boundaries] Outside elements become inert while
    // modal. Keep action results and their Dismiss button in the active layer.
    const notice = document.getElementById("notice")!;
    dialog.append(notice);
    dialog.showModal();
    green.current!.focus({ preventScroll: true });
    return () => {
      document.body.append(notice);
      dialog.close();
      dialog.open = true;
      green.current?.focus({ preventScroll: true });
    };
  }, [home]);

  return {
    home,
    green,
    hint: mode === "hint",
    toggleHint: () => show(mode === "hint" ? "preview" : "hint"),
    enter: () => show("preview"),
    dialog: {
      ref: lab,
      open: true,
      // [LAW:single-enforcer] The modal owns Escape. An inspector below
      // the workspace must keep its selection when the visitor returns.
      onKeyDown(event: React.KeyboardEvent) {
        if (home && event.key === "Escape") event.stopPropagation();
      },
      onCancel(event: React.SyntheticEvent) {
        event.preventDefault();
        leave();
      },
    },
    leave,
  };
}

// [LAW:composability] Either surface can float over the other. The title
// strip and its controls exist only on the floating surface.
export function WindowBar({
  name,
  children,
  onFold,
}: {
  name: string;
  children?: ReactNode;
  onFold?: (value: boolean) => void;
}) {
  const [folded, fold] = useState(false);
  const label = (folded ? "Restore " : "Minimize ") + name;
  return (
    <div
      className="window-bar"
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('[role="tab"]')) fold(false);
      }}
    >
      {children}
      <Target area="window">
        <WindowGrip />
        <button
          type="button"
          className="fold-window"
          title={label}
          aria-label={label}
          aria-expanded={!folded}
          onClick={() => {
            fold(!folded);
            onFold?.(!folded);
          }}
        >
          {folded ? "+" : "−"}
        </button>
      </Target>
    </div>
  );
}

// [LAW:effects-at-boundaries] Store position as a fraction of free space.
// A smaller viewport or a taller bar still leaves the title bar in reach.
function WindowGrip() {
  const grab = useRef({ x: 0, y: 0 });
  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    const grip = event.currentTarget;
    const bounds = grip.closest(".floating")!.getBoundingClientRect();
    grab.current = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    grip.setPointerCapture(event.pointerId);
  }
  function drag(event: PointerEvent<HTMLDivElement>) {
    const grip = event.currentTarget;
    if (!grip.hasPointerCapture(event.pointerId)) return;
    const frame = grip.closest<HTMLElement>(".floating")!;
    const area = frame.parentElement!.getBoundingClientRect();
    const fraction = (offset: number, space: number) =>
      Math.min(100, Math.max(0, (offset * 100) / Math.max(1, space))) + "%";
    frame.style.setProperty(
      "--across",
      fraction(event.clientX - area.left - grab.current.x, area.width - frame.offsetWidth),
    );
    frame.style.setProperty(
      "--down",
      fraction(event.clientY - area.top - grab.current.y, area.height - frame.offsetHeight),
    );
  }
  return (
    <div className="window-grip" onPointerDown={start} onPointerMove={drag}>
      <span aria-hidden="true" />
    </div>
  );
}
