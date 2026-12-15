import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";

// [LAW:one-source-of-truth] The floating terminal is the workspace terminal.
// A modal puts the existing window and site above the guide, keeping both
// browsing contexts, focus handling and the running session intact.
export function useHomepage() {
  const lab = useRef<HTMLDialogElement>(null);
  const green = useRef<HTMLButtonElement>(null);
  const [mode, show] = useState<"workspace" | "floating" | "minimized">("workspace");
  const home = mode !== "workspace";
  const minimized = mode === "minimized";
  const leave = () => show("workspace");

  useLayoutEffect(() => {
    if (!home) return;
    const dialog = lab.current!;
    dialog.close();
    dialog.showModal();
    dialog.querySelector<HTMLButtonElement>(".back-workspace")!.focus({ preventScroll: true });
    return () => {
      dialog.close();
      dialog.open = true;
      green.current?.focus({ preventScroll: true });
    };
  }, [home]);

  return {
    home,
    green,
    minimized,
    enter: () => show("floating"),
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
    fold: (
      <button
        type="button"
        className="fold-terminal"
        aria-label={minimized ? "Restore terminal" : "Minimize terminal"}
        aria-expanded={!minimized}
        onClick={() => show(minimized ? "floating" : "minimized")}
      >
        {minimized ? "+" : "−"}
      </button>
    ),
  };
}

// [LAW:effects-at-boundaries] Store position as a fraction of free space.
// A smaller viewport or a taller bar still leaves the title bar in reach.
export function WindowGrip() {
  const grab = useRef({ x: 0, y: 0 });
  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    const grip = event.currentTarget;
    const bounds = grip.closest(".session-window")!.getBoundingClientRect();
    grab.current = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    grip.setPointerCapture(event.pointerId);
  }
  function drag(event: PointerEvent<HTMLDivElement>) {
    const grip = event.currentTarget;
    if (!grip.hasPointerCapture(event.pointerId)) return;
    const frame = grip.closest<HTMLElement>(".session-window")!;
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
      <span aria-hidden="true">⠿</span> Qwen · Afterglow
    </div>
  );
}
