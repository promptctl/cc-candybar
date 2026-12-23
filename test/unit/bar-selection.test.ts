// [LAW:behavior-not-structure] One answer to which conversation carries the
// WebKit bar over which cells, from Claude's focus report first and the
// keyboard macOS shows second, and only over rows proven to be that
// conversation's own.

import type { KeyboardAt } from "../../src/bar-window/availability";
import {
  decide,
  panelLayout,
  who,
  type Placed,
  type SelectionInputs,
} from "../../src/daemon/bar-selection";
import type { InstanceView } from "../../src/daemon/claude-instances";
import {
  sessionIdOf,
  type SessionId,
} from "../../src/daemon/foundations/session-id";
import { siteKey, type HeldSite } from "../../src/daemon/print-sites";
import type { Take } from "../../src/daemon/statusline-takes";
import type { TmuxHint } from "../../src/tmux-hint";

const s1 = sessionIdOf("s1");
const s2 = sessionIdOf("s2");
const p7: TmuxHint = {
  socket: "/tmp/t",
  pane: "%7",
  server: 1,
  truecolor: null,
};
const p8: TmuxHint = { ...p7, pane: "%8" };
const client7 = { pid: 70, tty: "/dev/ttys7" };
const client8 = { pid: 80, tty: "/dev/ttys8" };
// A take whose rows a later read of its site has confirmed.
const HEARD = () => true;

const inset = (client: typeof client7, row: number) =>
  ({
    kind: "layout",
    placement: "inset",
    ...client,
    column: 0,
    row,
    width: 80,
    height: 1,
  }) as const;

// A follower that found its pane's one poll row at the bottom of its tile.
function placed(pane: TmuxHint, over: Partial<Placed> = {}): Placed {
  const client = pane === p7 ? client7 : client8;
  return {
    site: { kind: "pane", pane },
    placement: { kind: "inset", layout: inset(client, 23) },
    printed: { via: "poll", top: 23, rows: 1 },
    ...over,
  };
}

const take = (pid: number | null, session: SessionId, rows = 1): Take => ({
  printed: { pid, session, rows },
  heard: HEARD,
});

interface World {
  focused?: SelectionInputs["focused"];
  placed?: Array<[SessionId, Placed]>;
  // The answer last taken in each pane, or at each other site.
  takes?: Array<[TmuxHint | HeldSite, Take]>;
  requested?: Array<[number, SessionId]>;
  // Whether a read of each site made after its take has been heard.
  readsHeard?: boolean;
  instances?: Array<[number, InstanceView]>;
  // The clients macOS shows the keyboard in.
  keyboard?: KeyboardAt;
  // The pane each tmux client shows.
  panes?: { client7: string; client8: string };
  // The sessions whose window demand has a site to follow.
  follows?: SessionId[];
}

// s1 runs in pid 11 on %7, and s2 in pid 22 on %8, each with its own rows
// heard since its take.
function inputs(world: World = {}): SelectionInputs {
  const takes = new Map(
    (
      world.takes ?? [
        [p7, take(11, s1)],
        [p8, take(22, s2)],
      ]
    ).map(([at, t]) => [
      siteKey("kind" in at ? at : { kind: "pane", pane: at }),
      world.readsHeard === false ? { ...t, heard: () => false } : t,
    ]),
  );
  const requested = new Map(
    world.requested ?? [
      [11, s1],
      [22, s2],
    ],
  );
  const instances = new Map(world.instances ?? []);
  const all = new Map(
    world.placed ?? [
      [s1, placed(p7)],
      [s2, placed(p8)],
    ],
  );
  const panes = world.panes ?? { client7: "%7", client8: "%8" };
  return {
    focused: world.focused ?? null,
    instance: (pid) => instances.get(pid) ?? { kind: "unheard" },
    placed: all,
    taken: (site) => takes.get(siteKey(site)),
    requested: (pid) => requested.get(pid),
    keyboard: world.keyboard ?? { kind: "at", clients: [client7] },
    sites: () => [...all.values()].map(({ site }) => site),
    follows: (session) => (world.follows ?? [s1, s2]).includes(session),
    clientPanes: (socket) =>
      socket === p7.socket
        ? {
            server: p7.server,
            clients: [
              { ...client7, pane: panes.client7 },
              { ...client8, pane: panes.client8 },
            ],
          }
        : null,
  };
}

describe("Claude's focus report decides", () => {
  test("the focused conversation carries the bar over its own rows, by its own report", () => {
    expect(decide(inputs({ focused: { pid: 22, conversation: s2 } }))).toEqual({
      kind: "selected",
      session: s2,
      pid: 22,
      layout: inset(client8, 23),
      by: "claude",
    });
  });

  test.each<[string, World, string]>([
    [
      "Claude between conversations",
      { focused: { pid: 11, conversation: null } },
      "conversation-unknown",
    ],
    [
      "a conversation with no WebKit window",
      {
        focused: { pid: 11, conversation: s1 },
        placed: [[s2, placed(p8)]],
        follows: [s2],
      },
      "no-webkit-window",
    ],
    [
      // The display is bound to it, and its follower has not placed it yet.
      "a conversation the display is moving to",
      {
        focused: { pid: 11, conversation: s1 },
        placed: [[s2, placed(p8)]],
      },
      "placing",
    ],
    [
      "rows scrolled away",
      {
        focused: { pid: 11, conversation: s1 },
        placed: [
          [
            s1,
            placed(p7, {
              placement: {
                kind: "hidden",
                reason: "Terminal is showing scrollback",
              },
            }),
          ],
        ],
      },
      "rows-hidden",
    ],
    [
      // /clear: s2 is new in pid 11 and has not taken an answer, so the rows
      // on screen are still s1's.
      "a fresh conversation over its predecessor's rows",
      {
        focused: { pid: 11, conversation: s2 },
        placed: [[s2, placed(p7)]],
        requested: [[11, s2]],
      },
      "rows-not-own",
    ],
    [
      "a pane where no take has been heard",
      { focused: { pid: 11, conversation: s1 }, takes: [[p8, take(22, s2)]] },
      "rows-unrecorded",
    ],
    [
      "rows a client that named no process took",
      { focused: { pid: 11, conversation: s1 }, takes: [[p7, take(null, s1)]] },
      "rows-unattributed",
    ],
    [
      "rows its process has moved on from",
      { focused: { pid: 11, conversation: s1 }, requested: [[11, s2]] },
      "ownership-stale",
    ],
    [
      "rows not read since the take",
      { focused: { pid: 11, conversation: s1 }, readsHeard: false },
      "rows-unconfirmed",
    ],
    [
      "a take of another height than the rows read",
      {
        focused: { pid: 11, conversation: s1 },
        takes: [[p7, take(11, s1, 3)]],
      },
      "rows-unconfirmed",
    ],
    [
      "rows a pushed frame drew",
      {
        focused: { pid: 11, conversation: s1 },
        placed: [
          [s1, placed(p7, { printed: { via: "juiced", top: 23, rows: 1 } })],
        ],
      },
      "rows-unconfirmed",
    ],
    [
      "another process's rows under the focused conversation's name",
      { focused: { pid: 22, conversation: s1 } },
      "rows-other-process",
    ],
  ])("none for %s", (_what, world, why) => {
    expect(decide(inputs(world))).toEqual({ kind: "none", why });
  });

  test("a placement failure of the focused conversation is a failure, not a hidden state", () => {
    const failing = placed(p7, {
      placement: { kind: "failed", issue: "Claude's tmux pane closed" },
    });
    expect(
      decide(
        inputs({
          focused: { pid: 11, conversation: s1 },
          placed: [[s1, failing]],
        }),
      ),
    ).toEqual({
      kind: "failed",
      session: s1,
      issue: "Claude's tmux pane closed",
    });
  });
});

describe("with no report from Claude, the keyboard macOS shows", () => {
  test("selects the conversation whose own rows are in the client it types into", () => {
    expect(decide(inputs())).toMatchObject({
      kind: "selected",
      session: s1,
      pid: 11,
      by: "macos",
    });
  });

  test.each<[string, World, string]>([
    [
      "the keyboard in no watched client",
      { keyboard: { kind: "none", why: "Keyboard focus is in Safari" } },
      "no-evidence",
    ],
    [
      "another pane of the client active",
      { panes: { client7: "%9", client8: "%8" } },
      "no-evidence",
    ],
    [
      "an instance that reported itself blurred",
      {
        instances: [
          [11, { kind: "present", focus: "blurred", conversation: s1 }],
        ],
      },
      "no-evidence",
    ],
    [
      "an instance that reports another conversation",
      {
        instances: [
          [11, { kind: "present", focus: "unknown", conversation: s2 }],
        ],
      },
      "no-evidence",
    ],
    ["rows not yet confirmed", { readsHeard: false }, "rows-unconfirmed"],
    [
      "a pane where no take has been heard",
      { takes: [[p8, take(22, s2)]] },
      "rows-unrecorded",
    ],
    [
      "rows taken by a conversation that prints elsewhere",
      { takes: [[p7, take(22, s2)]], requested: [[22, s2]] },
      "rows-not-own",
    ],
    [
      "a tab whose splits are two watched clients",
      { keyboard: { kind: "at", clients: [client7, client8] } },
      "evidence-conflicts",
    ],
  ])("none for %s", (_what, world, why) => {
    expect(decide(inputs(world))).toEqual({ kind: "none", why });
  });

  test("selects a conversation printed in the terminal the keyboard types into", () => {
    const terminal = { kind: "terminal", ...client8 } as const;
    expect(
      decide(
        inputs({
          keyboard: { kind: "at", clients: [client8] },
          placed: [
            [s1, placed(p7)],
            [s2, { ...placed(p8), site: terminal }],
          ],
          takes: [
            [p7, take(11, s1)],
            [terminal, take(22, s2)],
          ],
        }),
      ),
    ).toMatchObject({ kind: "selected", session: s2, pid: 22, by: "macos" });
  });

  test("an instance that says it cannot tell its focus is no objection", () => {
    expect(
      decide(
        inputs({
          instances: [
            [11, { kind: "present", focus: "unknown", conversation: s1 }],
          ],
        }),
      ),
    ).toMatchObject({ kind: "selected", session: s1, by: "macos" });
  });
});

describe("the candidate the display binds to", () => {
  // Nothing is followed yet: the candidate comes before any placement.
  const unplaced: World = { placed: [] };

  test("is the conversation Claude reports focused, placed or not", () => {
    expect(
      who(inputs({ ...unplaced, focused: { pid: 22, conversation: s2 } })),
    ).toEqual({ kind: "candidate", session: s2, by: "claude", pid: 22 });
  });

  test("is the conversation whose answer was last taken where the keyboard is, placed or not", () => {
    const sites: HeldSite[] = [
      { kind: "pane", pane: p7 },
      { kind: "pane", pane: p8 },
    ];
    expect(who({ ...inputs(unplaced), sites: () => sites })).toEqual({
      kind: "candidate",
      session: s1,
      by: "macos",
      site: { kind: "pane", pane: p7 },
    });
  });

  test("is no conversation whose process has said it is elsewhere", () => {
    const sites: HeldSite[] = [{ kind: "pane", pane: p7 }];
    expect(
      who({
        ...inputs({
          ...unplaced,
          instances: [
            [11, { kind: "present", focus: "blurred", conversation: s1 }],
          ],
        }),
        sites: () => sites,
      }),
    ).toEqual({ kind: "none", why: "no-evidence" });
  });
});

describe("each panel's layout", () => {
  const world = inputs({ focused: { pid: 11, conversation: s1 } });
  const answer = decide(world);
  const own = (session: SessionId) => world.placed.get(session)!;

  test("is the selected session's inset, and hidden for every other", () => {
    expect(panelLayout(s1, own(s1), answer)).toEqual(inset(client7, 23));
    expect(panelLayout(s2, own(s2), answer)).toEqual({
      kind: "layout",
      placement: "hidden",
      reason: "Another conversation has the bar",
    });
  });

  test("says why when nothing is selected, or keeps its own hidden reason", () => {
    const none = decide(inputs({ focused: { pid: 11, conversation: null } }));
    expect(panelLayout(s1, own(s1), none)).toEqual({
      kind: "layout",
      placement: "hidden",
      reason: "Claude is between conversations",
    });
    const scrolled = placed(p7, {
      placement: { kind: "hidden", reason: "Terminal is showing scrollback" },
    });
    expect(panelLayout(s1, scrolled, none)).toEqual({
      kind: "layout",
      placement: "hidden",
      reason: "Terminal is showing scrollback",
    });
  });

  test("names no holder when the focused conversation's placement failed, and shows a failure's issue on its own panel", () => {
    const failing = placed(p7, {
      placement: { kind: "failed", issue: "Claude's tmux pane closed" },
    });
    const failed = decide(
      inputs({
        focused: { pid: 11, conversation: s1 },
        placed: [
          [s1, failing],
          [s2, placed(p8)],
        ],
      }),
    );
    expect(panelLayout(s1, failing, failed)).toEqual({
      kind: "layout",
      placement: "hidden",
      reason: "Claude's tmux pane closed",
    });
    expect(panelLayout(s2, own(s2), failed)).toEqual({
      kind: "layout",
      placement: "hidden",
      reason: "The focused conversation's statusline cannot be placed",
    });
  });
});
