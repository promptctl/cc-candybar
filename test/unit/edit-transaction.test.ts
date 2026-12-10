import {NO_LAYERS} from "../helpers/history-step";
import type { ConfigSnapshot, Layer } from "../../src/config/config-snapshot";
import type { RenderOrigin } from "../../src/config-hint";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { EditTransactions } from "../../src/renderer/edit-transaction";
import { SessionState } from "../../src/renderer/session-state";
import { EDIT_MODE_KEY } from "../../src/config/reserved-names";
import { EDIT_MODE_ARRANGE } from "../../src/config/loader/edit-mode";
import { DISCLOSURE_CLOSED } from "../../src/config/disclosure";
import { SettingsHistory } from "../../src/renderer/settings-history";
import { readStoredEdit } from "../../src/renderer-interface/wire-parse.generated";

type Standing = NonNullable<ConfigSnapshot["repo"]>["standing"];
const origin: RenderOrigin = {
  projectDir: "/checkout",
  cwd: "/checkout",
  target: { source: "search" },
};
const sid = sessionIdOf("editing");
const other = sessionIdOf("peer");

const userText = "{ globals: { padding: 1 } }";
const user: Layer = {
  role: "user",
  path: "/home/config.json5",
  content: { kind: "text", text: userText },
  listed: {},
};
const project: Layer = {
  role: "project",
  path: "/checkout/config.json5",
  content: { kind: "text", text: "{}" },
  listed: {},
};

function snapshot(standing: Standing): ConfigSnapshot {
  const approved = standing === "approved";
  return {
    chain: approved ? [user, project] : [user],
    repo: { standing, dir: origin.cwd, unproven: null },
    checkout: { root: origin.cwd, git: true },
    plugins: approved
      ? [
          {
            scope: "repo",
            path: "/checkout/sample.json5",
            definition: {
              kind: "text",
              text: "{}",
              dir: origin.cwd,
              storage: `${origin.cwd}/session`,
            },
          },
        ]
      : [],
    strays: [],
    notices: [],
    watch: null,
  };
}

test("the draft keeps its edits but follows live repository trust", () => {
  const committed = new SessionState();
  const edits = new EditTransactions(committed, () => {});
  edits.open(sid, origin, snapshot("approved"), new Map());
  const turn = edits.draft(sid)!.begin(() => {});
  const edited = "{ globals: { padding: 2 } }";
  turn.journal.file(sid, user.path, userText, edited);
  turn.journal.sessionState.set(sid, "theme", "nord");
  turn.commit();

  const refused = snapshot("declined");
  expect(edits.configured(origin, refused)).toEqual([sid]);
  const preview = edits.revision(origin, sid)!.snapshot;
  expect(preview.repo).toEqual(refused.repo);
  expect(preview.plugins).toEqual([]);
  expect(preview.chain).toEqual([
    { ...user, content: { kind: "text", text: edited } },
  ]);
  expect(edits.revision(origin, other)).toBeNull();
  expect(edits.view.get(sid, "theme")).toBe("nord");
  expect(committed.get(sid, "theme")).toBeNull();
});

test("an open edit reads as arranging with no write of its mode, and a write of it reads as written", () => {
  const committed = new SessionState();
  const edits = new EditTransactions(committed, () => {});
  expect(edits.view.get(sid, EDIT_MODE_KEY)).toBeNull();
  edits.open(sid, origin, snapshot("approved"), new Map());
  expect(edits.view.get(sid, EDIT_MODE_KEY)).toBe(EDIT_MODE_ARRANGE);
  edits.view.set(sid, EDIT_MODE_KEY, DISCLOSURE_CLOSED);
  expect(edits.view.get(sid, EDIT_MODE_KEY)).toBe(DISCLOSURE_CLOSED);
  expect(committed.get(sid, EDIT_MODE_KEY)).toBeNull();
});

// [LAW:one-source-of-truth] An open edit is session state the host keeps:
// what one renderer drains, crossing as the wire and the session's file
// carry it, is the edit another renderer takes up, drawing the same.
test("an open edit the host keeps is taken up by another renderer as it stood", () => {
  const committed = new SessionState();
  const edits = new EditTransactions(committed, () => {});
  edits.open(sid, origin, snapshot("approved"), new Map());
  const turn = edits.draft(sid)!.begin(() => {});
  const edited = "{ globals: { padding: 2 } }";
  turn.journal.file(sid, user.path, userText, edited);
  turn.journal.sessionState.set(sid, "theme", "nord");
  expect(turn.commit().moved).toBe(true);
  edits.changed(sid);
  const drained = edits.drain();
  expect(drained).toHaveLength(1);
  const [write] = drained;
  if (write?.store !== "edit" || write.value === null)
    throw new Error("the open edit was not drained");
  const kept = readStoredEdit(JSON.parse(JSON.stringify(write.value)));

  const taken = new EditTransactions(new SessionState(), () => {});
  taken.take(sid, kept, null);
  expect(taken.view.get(sid, "theme")).toBe("nord");
  expect(taken.view.get(sid, EDIT_MODE_KEY)).toBe(EDIT_MODE_ARRANGE);
  expect(taken.revision(origin, sid)?.digest).toBe(
    edits.revision(origin, sid)?.digest,
  );
  const depthOf = (from: EditTransactions) =>
    from.depth(sid, new SettingsHistory(new SessionState()));
  expect(depthOf(taken)).toEqual(depthOf(edits));
  // Taking it up is no change of the host's to tell; closing it is.
  expect(taken.drain()).toEqual([]);
  taken.close(sid);
  expect(taken.drain()).toEqual([
    { kind: "put", store: "edit", key: sid, value: null },
  ]);
});

// The config an edit previews over is the latest offer, which a renderer
// that takes the edit up may already hold.
test("an edit taken up previews over the config its renderer holds for the origin", () => {
  const edits = new EditTransactions(new SessionState(), () => {});
  edits.open(sid, origin, snapshot("approved"), new Map());
  const [write] = edits.drain();
  if (write?.store !== "edit" || write.value === null)
    throw new Error("the open edit was not drained");
  const taken = new EditTransactions(new SessionState(), () => {});
  const declined = snapshot("declined");
  taken.take(sid, write.value, declined);
  expect(taken.revision(origin, sid)?.snapshot.repo).toEqual(declined.repo);
});

// [LAW:one-source-of-truth] The open edit's own visits are owed to the host
// as the edit is: a visit that moves no write of the edit's still reaches its
// file.
test("a visit inside an open edit is owed to the host with the edit", () => {
  const edits = new EditTransactions(new SessionState(), () => {});
  edits.open(sid, origin, snapshot("approved"), new Map());
  edits.drain();
  edits.draft(sid)!.navigation.landOutsideEdit(
    new Map([
      [
        sid,
        {
          from: { values: new Map() },
          to: { values: new Map([["menus.tab", "open"]]) },
        },
      ],
    ]),
  );
  expect(edits.drain()).toEqual([
    {
      kind: "put",
      store: "edit",
      key: sid,
      value: expect.objectContaining({
        navigation: {
          visits: [{ from: [], to: [{ key: "menus.tab", value: "open" }] }],
          cursor: 1,
        },
      }),
    },
  ]);
});

// [LAW:one-source-of-truth] A view revision names one state of the session's
// view: one let go of and handed again never repeats a revision the render
// cache may still hold an earlier view under.
test("a session's edit handed again after its release moves the view revision past every earlier one", () => {
  const committed = new SessionState();
  committed.take(sid, null, null);
  const edits = new EditTransactions(committed, () => {});
  edits.open(sid, origin, snapshot("approved"), new Map());
  for (let i = 0; i < 5; i++) edits.changed(sid);
  const [write] = edits.drain();
  if (write?.store !== "edit" || write.value === null)
    throw new Error("the open edit was not drained");
  const before = edits.view.revision(sid);
  edits.release(sid);
  committed.release(sid);
  committed.take(sid, null, null);
  edits.take(sid, write.value, null);
  expect(edits.view.revision(sid)).toBeGreaterThan(before);
});

test("Save guards touched picks across renderer handoff and Cancel keeps the independently committed values", () => {
  const config = snapshot("approved");
  const committed = new SessionState();
  committed.take(sid,null,null);
  const edits = new EditTransactions(committed,()=>{});
  edits.open(sid,origin,config,new Map());
  const click = edits.draft(sid)!.begin(()=>{});
  click.journal.sessionState.set(sid,"theme","nord");
  click.commit(new Map([["preset", null]]));
  const [write]=edits.drain();
  if (write?.store !== "edit" || !write.value) throw new Error("missing open draft");
  const next = new EditTransactions(committed,()=>{});
  next.take(sid,readStoredEdit(JSON.parse(JSON.stringify(write.value))),config);
  const history = new SettingsHistory(committed);
  const draft = next.draft(sid)!.begin(()=>{});
  committed.set(sid,"shade","muted");
  const disjoint = history.begin(NO_LAYERS);
  draft.save(disjoint,NO_LAYERS,config);
  expect([...disjoint.writes(sid)]).toEqual([["theme","nord"], ["preset", null]]);
  committed.set(sid, "preset", "compact");
  expect(() => draft.save(history.begin(NO_LAYERS), NO_LAYERS, config)).toThrow(/preset.*changed/);
  committed.clear(sid, "preset");
  committed.set(sid,"theme","dracula");
  expect(()=>draft.save(history.begin(NO_LAYERS),NO_LAYERS,config)).toThrow(/theme.*changed/);
  expect(next.view.get(sid,"theme")).toBe("nord");
  next.close(sid);
  expect(next.view.get(sid,"theme")).toBe("dracula");
  expect(next.view.get(sid,"shade")).toBe("muted");
  expect(history.depth(sid).undo).toBe(0);
});
