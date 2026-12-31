import { BUTTONS, MODIFIERS, gestureName, PLAIN_CLICK } from "../../src/click/gesture";
import type { Cell } from "../guide-api";

export function terminalLink(
  link: NonNullable<Cell["link"]>,
  press: {button: number; ctrl: boolean; alt: boolean; shift: boolean},
) {
  const button = BUTTONS[press.button];
  if (!button) return;
  const key = gestureName({ button, modifiers: new Set(MODIFIERS.filter(m => press[m])) });
  const url = link.gestures?.[key];
  return url ? { ...link, url, internal: true } : key === PLAIN_CLICK ? link : undefined;
}
