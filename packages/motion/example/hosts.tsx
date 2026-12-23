import {
  ColorDepth,
  FlexStrip,
  RichText,
  SEPARATOR_STYLES,
} from "@promptctl/rich-js";
import {
  elements,
  motion,
  rich,
  signal,
  type Clock,
  type Device,
  type RichCommit,
  type Setup,
} from "@promptctl/motion";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

const commands = ["launch", "checks", "gate"] as const;
export type Command = (typeof commands)[number];
export type Key = Command | "space";
export type Label = "Launch" | "Undo" | "Redo";
type Activate = (key: Command) => void;
const colors = {
  launch: "#63e5c3",
  checks: "#bea6ff",
  gate: "#ffb37b",
  space: "#19192b",
};
const initial = {
  labels: { launch: "Launch", checks: "Checks", gate: "Gate" },
  tight: false,
  generation: { launch: 0, checks: 0, gate: 0 },
};
type State = typeof initial;

function panel(
  root: HTMLElement,
  row: HTMLElement,
  activate: Activate,
  clock?: Clock,
) {
  const layout = elements<Key>(root, clock);
  const app = createRoot(row);
  const generation = {
    launch: signal(0),
    checks: "stable" as const,
    gate: signal(0),
  };
  // [LAW:no-ambient-temporal-coupling] Keep refs for the whole mount. React
  // releases a binding on unmount, even if the user is holding that button.
  const buttons = commands.map((key) => ({
    key,
    bind(node: HTMLButtonElement | null) {
      return node ? layout.bind(key, node, generation[key]) : undefined;
    },
  }));
  return {
    layout,
    show(state: State) {
      flushSync(() =>
        app.render(
          buttons.map(({ key, bind }) => (
            <button
              key={key}
              ref={bind}
              type="button"
              data-command={key}
              aria-pressed={key === "gate" ? state.tight : undefined}
              style={{ backgroundColor: colors[key] }}
              onClick={() => activate(key)}
            >
              {state.labels[key]}
            </button>
          )),
        ),
      );
      generation.launch.set(state.generation.launch);
      generation.gate.set(state.generation.gate);
      layout.commit("release");
    },
    dispose() {
      app.unmount();
    },
  };
}

function strip(
  root: HTMLElement,
  row: HTMLElement,
  activate: Activate,
  clock?: Clock,
) {
  const commits = signal<RichCommit<Key>>({ state: "pending" });
  const layout = rich(root, commits, clock);
  function button(key: Command) {
    const node = row.appendChild(document.createElement("button"));
    node.type = "button";
    node.dataset.command = key;
    node.style.backgroundColor = colors[key];
    node.onclick = () => activate(key);
    return node;
  }
  const buttons = {
    launch: button("launch"),
    checks: button("checks"),
    gate: button("gate"),
  };
  let state = initial;
  let revision = 0,
    width = 0,
    height = 0;
  function publish() {
    width = root.clientWidth;
    height = root.clientHeight;
    const cell = Math.min(10, Math.max(1, width / 34));
    const line = Math.round(cell * 2.6);
    const keys: Key[] = state.tight
      ? [...commands]
      : ["launch", "checks", "space", "gate"];
    const fitted = FlexStrip.fit(
      keys.map((key) => {
        const focused =
          key !== "space" && buttons[key].matches(":focus-visible");
        const style = `bold ${colors.space} on ${focused ? "#ffffff" : colors[key]}`;
        const label = key === "space" ? "   " : state.labels[key];
        const text = new RichText(label, { style, end: "" });
        return {
          key,
          content: key === "space" ? text : text.align("center", 8),
        };
      }),
      {
        separator: SEPARATOR_STYLES.powerline,
        maxWidth: 34,
        colorSystem: ColorDepth.TRUECOLOR,
      },
    );
    const columns = fitted.lines[0]!.at(-1)!.end;
    // [LAW:one-source-of-truth] The fitted spans position the native controls
    // too. Keep the blank background behind Checks as it travels through it.
    const space = fitted.spansByKey.get("space");
    const spansByKey = space
      ? new Map([["space", space] as const, ...fitted.spansByKey])
      : fitted.spansByKey;
    const x = (width - columns * cell) / 2;
    for (const key of commands) {
      const { start, end } = spansByKey.get(key)![0]!;
      const style = buttons[key].style;
      style.left = `${x + start * cell}px`;
      style.width = `${(end - start) * cell}px`;
      style.height = `${line}px`;
    }
    const { generation } = state;
    commits.set({
      state: "ready",
      revision: ++revision,
      selection: "release",
      fit: { ...fitted, spansByKey },
      geometry: { cellPx: [cell, line], originPx: [x, (height - line) / 2] },
      action: (key) =>
        key === "space"
          ? null
          : {
              generation: generation[key],
              activate() {
                const node = buttons[key];
                node.click();
                node.focus({ preventScroll: true });
              },
            },
    });
  }
  const resize = new ResizeObserver(() => {
    if (root.clientWidth !== width || root.clientHeight !== height) publish();
  });
  resize.observe(root);
  row.addEventListener("focusin", publish);
  row.addEventListener("focusout", publish);
  return {
    layout,
    show(next: State) {
      state = next;
      for (const key of commands) buttons[key].textContent = state.labels[key];
      buttons.gate.setAttribute("aria-pressed", String(state.tight));
      publish();
    },
    dispose() {
      resize.disconnect();
      row.removeEventListener("focusin", publish);
      row.removeEventListener("focusout", publish);
      for (const key of commands) buttons[key].onclick = null;
    },
  };
}

export function mountHost(
  kind: "strip" | "panel",
  root: HTMLElement,
  device: Device,
  setup: (s: Setup<Key>) => void,
  activate: Activate,
  clock?: Clock,
) {
  const row = root.appendChild(document.createElement("div"));
  const host = (kind === "strip" ? strip : panel)(root, row, activate, clock);
  const world = motion(host.layout, device, setup);
  let state = initial;
  return {
    world,
    show(label: Label, tight: boolean) {
      const { labels, generation } = state;
      state = {
        labels: { ...labels, launch: label },
        tight,
        generation: {
          launch: generation.launch + Number(labels.launch !== label),
          gate: generation.gate + Number(state.tight !== tight),
          checks: 0,
        },
      };
      host.show(state);
    },
    dispose() {
      world.dispose();
      host.dispose();
      row.remove();
    },
  };
}
