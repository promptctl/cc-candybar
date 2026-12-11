export type DocumentVisibility = "hidden" | "visible";

export type AnimationSchedule =
  | { kind: "stopped" }
  | { kind: "frame" }
  | { kind: "timer"; delayMs: number; afterDeadline: "sample" | "frame" };

const MAX_TIMER_MS = 2_147_483_647;
const MIN_HIDDEN_DOCUMENT_TIMER_MS = 8;

// [LAW:effects-at-boundaries] Describe the next clock action as data; the
// WebKit engine owns the timer and animation-frame effects that perform it.
export function nextAnimationSchedule(
  panelReady: boolean,
  documentVisibility: DocumentVisibility,
  delayMs: number,
): AnimationSchedule {
  if (!panelReady || !Number.isFinite(delayMs)) return { kind: "stopped" };
  if (documentVisibility === "hidden")
    return {
      kind: "timer",
      delayMs: Math.max(
        MIN_HIDDEN_DOCUMENT_TIMER_MS,
        Math.min(delayMs, MAX_TIMER_MS),
      ),
      afterDeadline: "sample",
    };
  if (delayMs <= 16) return { kind: "frame" };
  return {
    kind: "timer",
    delayMs: Math.min(delayMs, MAX_TIMER_MS),
    afterDeadline: "frame",
  };
}
