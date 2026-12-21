import { localSpace } from "./coordinates.js";
import { slot, contains, type Slot } from "./geometry.js";
import type { Control } from "./inputs.js";
import { layoutHost, type Output } from "./dom.js";

// [LAW:one-source-of-truth] In-flow slots belong to the layout engine.
// Neither their measurement nor flex wrapping sees animated transforms.
export function flexSlots(root: HTMLElement, output?: Output) {
  return layoutHost(
    root,
    (space, observe) => {
      Object.assign(space.style, {
        display: "flex",
        flexWrap: "wrap",
        gap: "var(--motion-gap, 8px)",
        paddingBlock: "var(--motion-clearance, 0px)",
        justifyContent: "center",
      });
      const cells = new Map<Control, HTMLElement>();
      return (entries) => {
        const order = entries.map(({ control, content }) => {
          let cell = cells.get(control);
          if (!cell) {
            cell = space.ownerDocument.createElement("span");
            cell.dataset.motionSlot = "";
            cell.style.cssText =
              "box-sizing:border-box;white-space:pre;overflow:hidden;max-width:100%;flex:none;padding:var(--motion-padding, 8px 16px)";
            cells.set(control, cell);
            observe(cell);
          }
          cell.textContent = content.label;
          return cell;
        });
        for (const [c, node] of cells)
          if (!order.includes(node)) {
            observe(node, false);
            cells.delete(c);
          }
        space.replaceChildren(...order);
        const local = localSpace(space.parentElement!);
        const base = local.size(space.getBoundingClientRect());
        const top = Math.max(0, (local.height - base.height) / 2);
        const slots = new Map<Control, Slot | undefined>();
        for (const [i, { control, content }] of entries.entries()) {
          const b = order[i]!.getBoundingClientRect();
          const box = {
            x: local.point(b).x,
            y: top + local.point(b).y,
            ...local.size(b),
            text: content.label,
          };
          slots.set(
            control,
            // Flex padding can outlive the entire viewport at zero width.
            base.width && box.width && box.height ? slot([box]) : undefined,
          );
        }
        return {
          slots,
          validUntil: Infinity,
          owns: (control, point) =>
            slots.get(control)?.spans.some((b) => contains(b, point)) ?? false,
        };
      };
    },
    output,
  );
}
