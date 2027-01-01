import type { FoundryScene } from "./board.js";

type Carrier = FoundryScene["carriers"][number];

// [LAW:one-source-of-truth] A route keeps its button while its displayed state changes.
// Replacing a focused button during a physics wake would discard keyboard focus.
export function routeControls(list: HTMLElement, select: (routeId: string) => void) {
  const doc = list.ownerDocument;
  const buttons = new Map<string, {
    button: HTMLButtonElement;
    swatch: HTMLSpanElement;
    label: HTMLSpanElement;
    bay: HTMLElement;
  }>();
  return (carriers: readonly Carrier[]) => {
    const live = new Set(carriers.map((carrier) => carrier.routeId));
    for (const [id, control] of buttons) {
      if (live.has(id)) continue;
      control.button.remove();
      buttons.delete(id);
    }
    for (const carrier of carriers) {
      let control = buttons.get(carrier.routeId);
      if (!control) {
        const button = doc.createElement("button");
        button.type = "button";
        button.dataset.routeId = carrier.routeId;
        const swatch = doc.createElement("span");
        swatch.className = "swatch";
        const label = doc.createElement("span");
        const bay = doc.createElement("small");
        button.append(swatch, label, bay);
        const id = carrier.routeId;
        button.onclick = () => select(id);
        list.append(button);
        control = { button, swatch, label, bay };
        buttons.set(id, control);
      }
      const { button, swatch, label, bay } = control;
      const className = "route-chip" + (carrier.selected ? " selected" : "") +
        (carrier.status === "dispatched" ? " dispatched" : "");
      if (button.className !== className) button.className = className;
      const disabled = carrier.status !== "waiting";
      if (button.disabled !== disabled) button.disabled = disabled;
      const pressed = String(carrier.selected);
      if (button.getAttribute("aria-pressed") !== pressed) button.setAttribute("aria-pressed", pressed);
      // [LAW:polishing-by-subtraction] Compare the CSSOM's serialized form
      // so an unchanged swatch does not write its style on every frame.
      const channel = (value: number) => Math.round(Math.max(0, Math.min(1, value)) * 255);
      const colour = `rgb(${channel(carrier.colourSrgb.r)}, ${channel(carrier.colourSrgb.g)}, ${channel(carrier.colourSrgb.b)})`;
      if (swatch.style.backgroundColor !== colour) swatch.style.backgroundColor = colour;
      const name = `${carrier.badge} · ${carrier.destination}`;
      const destination = disabled ? "Sent" : carrier.bay;
      if (label.textContent !== name) label.textContent = name;
      if (bay.textContent !== destination) bay.textContent = destination;
    }
  };
}
