import { compareStructural, observable, reaction, runInAction } from "mobx";
import {
  BarSelection,
  type SelectionFacts,
} from "../../src/daemon/bar-selection";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { StatuslineTakes } from "../../src/daemon/statusline-takes";
import type { HeldSite } from "../../src/daemon/print-sites";
import type { KeyboardAt } from "../../src/bar-window/availability";

const session = sessionIdOf("first");
const other = sessionIdOf("second");
const pane = {
  kind: "pane",
  pane: { socket: "/tmp/t", server: 1, pane: "%7", truecolor: null },
} as const;
const client = { pid: 20, tty: "/dev/ttys2" };
const terminal = { kind: "terminal", pid: 42, tty: "/dev/ttys3" } as const;
const away: KeyboardAt = {
  kind: "none",
  why: "Keyboard focus is in another app",
};
const here: KeyboardAt = { kind: "at", clients: [client] };
const layout = {
  kind: "layout",
  placement: "inset",
  ...client,
  column: 0,
  row: 29,
  width: 130,
  height: 9,
} as const;
const placed = {
  site: pane,
  placement: { kind: "inset", layout },
  printed: { top: 29, rows: 9 },
} as const;

function setup() {
  const facts = observable.box<SelectionFacts>(
    {
      keyboard: here,
      focused: null,
      instance: () => ({ kind: "unheard" }),
      sites: () => [pane, terminal],
      siteFor: (s) => (s === session ? pane : terminal),
      clientPanes: () => ({ server: 1, clients: [{ ...client, pane: "%7" }] }),
      taken: (site: HeldSite) => ({
        printed: {
          session: site.kind === "pane" ? session : other,
          pid: site.kind === "pane" ? 11 : 42,
          rows: 9,
        },
        heard: () => true,
      }),
      requested: (pid) => (pid === 11 ? session : other),
    },
    { deep: false },
  );
  const selection = new BarSelection(
    () => facts.get(),
    () => {},
  );
  const update = (patch: Partial<SelectionFacts>) =>
    runInAction(() => facts.set({ ...facts.get(), ...patch }));
  return { selection, update };
}

test("Cmd-Tab away and back never interrupts the attached pane or its layout", () => {
  const { selection, update } = setup();
  update({ keyboard: away });
  expect(selection.bound()).toBeNull();
  update({ keyboard: here });
  expect(selection.bound()).toBe(session);
  selection.place(session, placed);
  const changes: unknown[] = [];
  const stop = reaction(
    () => [selection.bound(), selection.layoutFor(session)],
    (value) => changes.push(value),
    { fireImmediately: true, equals: compareStructural },
  );
  try {
    update({ keyboard: away });
    expect(selection.current()).toMatchObject({
      kind: "selected",
      by: "attached",
    });
    update({ keyboard: here });
    expect(changes).toEqual([[session, layout]]);
    update({ keyboard: away });
    update({ keyboard: { kind: "at", clients: [terminal] } });
    expect(selection.bound()).toBe(other);
    expect(selection.layoutFor(session).placement).toBe("hidden");
  } finally {
    stop();
    selection.close();
  }
});

test.each(["keyboard", "claude"])(
  "blur arriving first from %s keeps the same conversation until it ends",
  (first) => {
    const { selection, update } = setup();
    try {
      update({
        focused: { pid: 11, conversation: session },
        instance: () => ({
          kind: "present",
          focus: "focused",
          conversation: session,
        }),
      });
      selection.place(session, placed);
      const blur = () =>
        update({
          focused: null,
          instance: () => ({
            kind: "present",
            focus: "blurred",
            conversation: session,
          }),
        });
      const leave = () => update({ keyboard: away });
      for (const change of first === "keyboard"
        ? [leave, blur]
        : [blur, leave]) {
        change();
        expect(selection.bound()).toBe(session);
        expect(selection.layoutFor(session)).toEqual(layout);
      }
      update({ instance: () => ({ kind: "ended" }) });
      expect(selection.bound()).toBeNull();
    } finally {
      selection.close();
    }
  },
);

test("background placement still responds to hidden rows and fresh measurements", () => {
  const { selection, update } = setup();
  try {
    selection.place(session, placed);
    update({ keyboard: away });
    selection.place(session, {
      ...placed,
      placement: { kind: "hidden", reason: "Terminal hidden" },
    });
    expect(selection.layoutFor(session).placement).toBe("hidden");
    expect(selection.bound()).toBe(session);
    selection.place(session, { ...placed, printed: null });
    expect(selection.current()).toEqual({
      kind: "none",
      why: "rows-unconfirmed",
    });
    selection.place(session, placed);
    expect(selection.layoutFor(session)).toEqual(layout);
  } finally {
    selection.close();
  }
});

test.each<[string, Partial<SelectionFacts>]>([
  ["a new conversation", { requested: () => other }],
  ["another site", { siteFor: () => terminal }],
  ["withdrawn demand", { siteFor: () => undefined }],
  [
    "another owner",
    {
      taken: () => ({
        printed: { session: other, pid: 42, rows: 9 },
        heard: () => true,
      }),
    },
  ],
  ["an unknown conversation", { focused: { pid: 11, conversation: null } }],
])("background display is released on %s", (_, change) => {
  const { selection, update } = setup();
  try {
    selection.place(session, placed);
    update({ keyboard: away });
    expect(selection.bound()).toBe(session);
    update(change);
    expect(selection.bound()).toBeNull();
    expect(selection.layoutFor(session).placement).toBe("hidden");
  } finally {
    selection.close();
  }
});

test("a pending height refresh retains the last confirmed layout only for its owner", () => {
  const { selection, update } = setup();
  const through = observable.box(0);
  let issued = 0;
  const takes = new StatuslineTakes(() => {
    const ticket = ++issued;
    return () => through.get() >= ticket;
  });
  const print = (rows: number, pid = 11) =>
    takes.took({ site: pane, session, pid, rows });
  try {
    print(9);
    update({ taken: (site) => takes.taken(site), requested: () => session });
    selection.place(session, placed);
    expect(selection.layoutFor(session).placement).toBe("hidden");
    runInAction(() => through.set(1));
    expect(selection.layoutFor(session)).toEqual(layout);
    print(3);
    print(2);
    expect(selection.layoutFor(session)).toEqual(layout);
    const next = { ...layout, row: 36, height: 2 };
    runInAction(() => {
      selection.place(session, {
        ...placed,
        placement: { kind: "inset", layout: next },
        printed: { top: 36, rows: 2 },
      });
      through.set(3);
    });
    expect(selection.layoutFor(session)).toEqual(next);
    print(4, 12);
    expect(selection.layoutFor(session).placement).toBe("hidden");
  } finally {
    selection.close();
  }
});
