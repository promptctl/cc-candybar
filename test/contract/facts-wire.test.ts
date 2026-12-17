import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { restamp, type Fact } from "../../src/facts/fact";
import type { BuiltinFacts, WorldState } from "../../src/facts/world-state";
import { readEventInput } from "../../src/renderer-interface/wire-parse.generated";
import { parseGithubPr } from "../../src/segments/git";
import { readAutoCompactWindow } from "../../src/daemon/cache/autocompact";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { instantOf, type Instant } from "../../src/utils/instant";
import type { Reading } from "../../src/utils/outcome";
import type { JsonValue } from "../../src/var-system/types";
import { jsonParser } from "../../src/var-system/parse";
import { READ, contextOf, worldStateOf } from "../helpers/main-renderer";

const at = (seconds: number): Instant => instantOf(new Date(seconds * 1000));
const SESSION = "facts-wire";
const SOURCE = "facts-wire-source";

// The session's world state with one fact placed in it, as the host sends it:
// the renderer's generated wire parser reads it back.
function throughWire(world: WorldState): WorldState {
  const line = JSON.parse(
    JSON.stringify({
      ...READ,
      kind: "event",
      event: {
        kind: "context",
        context: contextOf(SESSION),
        worldState: world,
      },
      released: [],
      handed: [],
    }),
  );
  const input = readEventInput(line);
  if (input.kind !== "event" || input.event.kind !== "context")
    throw new Error(`read back as ${input.kind}`);
  return input.event.worldState;
}

// An owner's reading, stamped as the facts document stamps it.
const stamped = <T>(reading: Reading<T>): Fact<T> =>
  restamp(undefined, reading, at(7));

// A fact in its builtins slot, read back through the wire.
function inBuiltin<K extends keyof BuiltinFacts>(
  slot: K,
  fact: BuiltinFacts[K],
): BuiltinFacts[K] {
  const world = worldStateOf(sessionIdOf(SESSION));
  const sent = { ...world, builtins: { ...world.builtins, [slot]: fact } };
  return throughWire(sent).builtins[slot];
}

// A source's fact, read back through the wire.
function inSource(fact: Fact<JsonValue>): Fact<JsonValue> | undefined {
  const world = worldStateOf(sessionIdOf(SESSION));
  return throughWire({ ...world, sources: { [SOURCE]: fact } }).sources[SOURCE];
}

// Each producer here is the owner's own function over a real input, so a shape
// JSON would corrupt (an `undefined` the type forgot, a class instance) shows
// up here and not in a hand-written fixture.
describe("an owner's answer crosses as JSON without loss", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-candybar-facts-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const settings = (text: string): string => {
    const file = path.join(dir, "settings.json");
    fs.writeFileSync(file, text);
    return file;
  };
  const crosses = <K extends keyof BuiltinFacts>(
    slot: K,
    fact: BuiltinFacts[K],
  ) => {
    const parsed = inBuiltin(slot, fact);
    expect(parsed).toEqual(fact);
    return parsed;
  };

  it("autocompact: a window, and the two phases it fails in", () => {
    expect(
      crosses("autocompact", stamped(readAutoCompactWindow(settings(`{}`)))),
    ).toMatchObject({ kind: "ok", value: "auto" });
    expect(
      crosses(
        "autocompact",
        stamped(
          readAutoCompactWindow(settings(`{ "autoCompactWindow": 400000 }`)),
        ),
      ),
    ).toMatchObject({ kind: "ok", value: 400000 });
    expect(
      crosses(
        "autocompact",
        stamped(readAutoCompactWindow(settings("{ not json"))),
      ),
    ).toMatchObject({ kind: "failed", failedAt: "parse" });
    const asDirectory = path.join(dir, "settings-dir");
    fs.mkdirSync(asDirectory);
    expect(
      crosses("autocompact", stamped(readAutoCompactWindow(asDirectory))),
    ).toMatchObject({ kind: "failed", failedAt: "read" });
  });

  it("the PR: a pull request, and the forge answering something that is not one", () => {
    expect(
      crosses(
        "pr",
        stamped(
          parseGithubPr(
            JSON.stringify({
              number: 76,
              state: "OPEN",
              url: "https://github.com/x/y/pull/76",
              headRefOid: "c0ffee",
            }),
          ),
        ),
      ),
    ).toMatchObject({ kind: "ok", value: { number: 76, state: "open" } });
    expect(crosses("pr", stamped(parseGithubPr("not json")))).toMatchObject({
      kind: "failed",
      failedAt: "parse",
    });
  });

  it("a declared source: its document, and a document that does not parse", () => {
    const document = stamped(jsonParser(`{"spent": 3, "kind": "pending"}`));
    expect(inSource(document)).toEqual(document);
    expect(inSource(document)).toMatchObject({
      kind: "ok",
      value: { spent: 3, kind: "pending" },
    });
    const broken = stamped(jsonParser("{"));
    expect(inSource(broken)).toEqual(broken);
    expect(inSource(broken)).toMatchObject({
      kind: "failed",
      failedAt: "parse",
    });
  });
});
