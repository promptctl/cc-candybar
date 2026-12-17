// [LAW:single-enforcer] A config write as data: the changes that take a file's
// text from what a click read to what it wrote, each at a setting's address
// and carrying what the click read there. The renderer makes them, and the
// host applies them to the file as it stands, refusing the whole list when a
// setting it read has moved since. The guard is per setting, so a write to
// another part of a file many sessions share never refuses one.
//
// [LAW:effects-at-boundaries] Pure: text in, text out, over the span editor
// (src/config/json5-edit.ts), so every byte a change does not touch survives,
// comments included.

import JSON5 from "json5";
import { isFixedPlacement } from "./door.js";
import {
  deleteValue,
  EMPTY_DOCUMENT,
  followingKey,
  holdsNoValue,
  HOLDS_NO_VALUE,
  insertValue,
  JSON5_DIALECT,
  movableTextOf,
  nodeAt,
  objectAt,
  parseDocument,
  placementNodes,
  setValue,
  textOf,
  Json5EditError,
  type Dialect,
  type Node,
  type ObjectNode,
  type Path,
} from "./json5-edit.js";

// A setting's address: object keys from the document's root. The empty
// address is the document. An array is addressed whole, so a layout edit is
// guarded per row.
export type Address = readonly string[];

// What a change read at its address: a setting's text, the whole file's
// bytes, or nothing there. Two settings agree when their texts decode to the
// same value, so a hand edit that only reformats a setting has not moved it.
// The whole file is read as bytes, since a file that does not parse has no
// settings to compare. Text, so a read crosses a process whatever JSON5 value
// it holds.
export type Read =
  | { readonly kind: "value"; readonly text: string }
  | { readonly kind: "file"; readonly text: string }
  | { readonly kind: "absent" };

// What a replace or a remove read: something there.
export type Held = Exclude<Read, { kind: "absent" }>;

// [LAW:types-are-the-program] A value is JSON5 text, not a decoded value, so
// a copied row keeps its comments and an inline placement stays inline. An
// insert reads nothing there, and goes where the written text holds it:
// before the member it `precedes`, or last. A remove names the member it
// stood before the same way, so every change has an inverse
// (`invertChanges`).
// A leaf inserted under missing objects remembers how far its inverse may
// prune. An empty parent's original whitespace restores its authored braces.
export interface EnclosingObject {
  // Depth zero keeps the document. Depth -1 removes the file this write
  // created if its final inverse leaves the original empty document.
  readonly depth: number;
  readonly whitespace?: string;
}

export type Change =
  | {
      readonly op: "replace";
      readonly at: Address;
      readonly text: string;
      readonly read: Held;
    }
  | {
      readonly op: "insert";
      readonly at: Address;
      readonly text: string;
      readonly precedes: string | null;
      readonly enclosing?: EnclosingObject;
    }
  | {
      readonly op: "remove";
      readonly at: Address;
      readonly read: Held;
      readonly precedes: string | null;
      readonly enclosing?: EnclosingObject;
    };

// What a change read at its address, as `read` was there to be read: the
// whole file's bytes at the document, a setting's text below it.
const heldAt = (at: Address, text: string): Held =>
  at.length === 0 ? { kind: "file", text } : { kind: "value", text };

// [LAW:one-source-of-truth] The changes that take a file back from where
// `changes` took it: each change's inverse, last first. Its own inverse, so a
// step keeps one list and reads both directions from it.
export function invertChanges(changes: readonly Change[]): readonly Change[] {
  return changes.toReversed().map((change): Change => {
    switch (change.op) {
      case "replace":
        return {
          op: "replace",
          at: change.at,
          text: change.read.text,
          read: heldAt(change.at, change.text),
        };
      case "insert":
        return {
          op: "remove",
          at: change.at,
          read: heldAt(change.at, change.text),
          precedes: change.precedes,
          ...(change.enclosing && { enclosing: change.enclosing }),
        };
      case "remove":
        return {
          op: "insert",
          at: change.at,
          text: change.read.text,
          precedes: change.precedes,
          ...(change.enclosing && { enclosing: change.enclosing }),
        };
    }
  });
}

// The setting texts a change carries that do not decode as JSON5, which a
// guard compares as values. The whole file's text need not parse.
export const undecodedTexts = (change: Change): readonly string[] =>
  change.at.length === 0 ? [] : textsOf(change).filter((t) => !decodes(t));

const decodes = (text: string): boolean => {
  try {
    JSON5.parse(text);
    return true;
  } catch {
    return false;
  }
};

// [LAW:dataflow-not-control-flow] Every setting text a change carries: what
// it writes and what it read.
export function textsOf(change: Change): readonly string[] {
  switch (change.op) {
    case "replace":
      return [change.text, change.read.text];
    case "insert":
      return [change.text];
    case "remove":
      return [change.read.text];
  }
}

export type Applied =
  | {
      readonly kind: "incomplete";
      readonly at: Address;
      readonly reason: string;
    }
  | { readonly kind: "applied"; readonly text: string | null }
  // The first address that moved: what the change read there (`object` for
  // an ancestor it needed to hold the setting), and what is there instead.
  | {
      readonly kind: "moved";
      readonly at: Address;
      readonly read: Read | "object";
      readonly found: Read;
    };

const ABSENT: Read = { kind: "absent" };

// [LAW:types-are-the-program] A missing file has no values. An existing file
// the editor cannot parse, including one containing only comments or whitespace,
// can only be replaced whole.
// Each carries the text it was read from, so what is read at an address is
// asked of one value.
type Parsed =
  | { readonly kind: "none" }
  | { readonly kind: "unparsed"; readonly text: string }
  | { readonly kind: "document"; readonly text: string; readonly root: Node };

function parse(text: string | null): Parsed {
  if (text === null) return { kind: "none" };
  try {
    return { kind: "document", text, root: parseDocument(text) };
  } catch (e) {
    if (!(e instanceof Json5EditError)) throw e;
    return { kind: "unparsed", text };
  }
}

// What is at an address, by what the file is. [LAW:no-silent-failure] A
// setting in a file that no longer parses is not there to agree with what was
// read, so the file's bytes are what was found; the document's own address is
// its bytes whatever they hold.
function readAt(parsed: Parsed, at: Address): Read {
  if (parsed.kind === "none") return ABSENT;
  if (parsed.kind === "unparsed" || at.length === 0)
    return { kind: "file", text: parsed.text };
  const node = nodeAt(parsed.root, at);
  return node === undefined ? ABSENT : heldOf(parsed.text, node);
}

const heldOf = (text: string, node: Node): Held => ({
  kind: "value",
  text: movableTextOf(text, node),
});

function sameRead(a: Read, b: Read): boolean {
  if (a.kind === "value" && b.kind === "value")
    return sameValue(JSON5.parse(a.text), JSON5.parse(b.text));
  if (a.kind === "file" && b.kind === "file") return a.text === b.text;
  return a.kind === "absent" && b.kind === "absent";
}

// Two decoded JSON5 values are the same value. A JSON5 value is null, a
// boolean, a number (NaN equal to itself), a string, an array or a plain
// object, so this needs no runtime's deep equality.
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false;
  const ak = Object.keys(a);
  const bk = Object.keys(b);
  return (
    ak.length === bk.length &&
    ak.every(
      (k) =>
        Object.hasOwn(b, k) &&
        sameValue(
          (a as Record<string, unknown>)[k],
          (b as Record<string, unknown>)[k],
        ),
    )
  );
}

/**
 * The changes that take `before` to `after`: one per setting that differs,
 * down to the first level where either side is not an object, and the whole
 * value of an object whose members do not rebuild it. When the changes do not
 * rebuild `after` byte for byte (a comment outside the root edited), the
 * change is the whole document, read whole. So is a change to or from a file
 * that does not parse, or one holding nothing.
 * [LAW:single-enforcer] Reversible: their inverse takes `after` back to
 * `before` byte for byte. That is checked here, wherever the forward rebuild
 * is, and the diff widens where it would not hold.
 */
export function diffChanges(
  before: string | null,
  after: string | null,
): readonly Change[] {
  if (before === after) return [];
  if (before === null || after === null) {
    const text = before ?? after!;
    const additions =
      parse(text).kind === "document"
        ? fixedLeafInsertions(EMPTY_DOCUMENT, text, [])
        : undefined;
    const create: readonly Change[] = additions
      ? additions.map((op, i) =>
          i === 0 && op.op === "insert"
            ? { ...op, enclosing: { ...op.enclosing, depth: -1 } }
            : op,
        )
      : [{ op: "insert", at: [], text, precedes: null }];
    return before === null ? create : invertChanges(create);
  }
  const read: Held = { kind: "file", text: before };
  const whole: readonly Change[] = [
    { op: "replace", at: [], text: after, read },
  ];
  const was = parse(before);
  const will = parse(after);
  if (was.kind !== "document" || will.kind !== "document") return whole;
  const members = diffNode([], before, was.root, after, will.root);
  const changes = reversibly(before, members) === after ? members : whole;
  // [LAW:one-type-per-behavior] A first pin addresses the same setting as
  // its next edit, even when adding it also created several enclosing maps.
  let current = before;
  return changes.flatMap((change) => {
    const next = applied(current, change, JSON5_DIALECT)!;
    const additions = fixedLeafInsertions(current, next, change.at);
    const removals =
      additions === undefined
        ? fixedLeafInsertions(next, current, change.at)
        : undefined;
    current = next;
    return additions ?? (removals ? invertChanges(removals) : [change]);
  });
}

// A config write may create several levels above a pin. Replay its branch
// down to each setting, leaving sibling writes at their ordinary addresses.
// Keep this representation only if it preserves both byte images. The
// branches whose leaves are settings: a bar cell's fixed placement, and a
// per-segment setting by address (`placements.<id>.<segment>.<setting>`).
// [LAW:one-type-per-behavior] Each branch is data: the path it runs along
// and the depth its settings sit at.
const SETTING_BRANCHES: ReadonlyArray<{
  readonly along: (path: Address) => boolean;
  readonly leaf: number;
}> = [
  {
    along: (path) =>
      path[0] === "presets" &&
      (path.length < 3 || path[2] === "fixedPlacements") &&
      (path.length < 4 || isFixedPlacement(path[3]!)),
    leaf: 5,
  },
  { along: (path) => path[0] === "placements", leaf: 4 },
];
const branchesOf = (path: Address) =>
  SETTING_BRANCHES.filter((b) => path.length === 0 || b.along(path));
// A setting itself: a leaf of a branch.
const isSettingLeaf = (path: Address): boolean =>
  branchesOf(path).some((b) => path.length === b.leaf);
// Above a setting: on a branch, and short of its leaves' depth.
const aboveSetting = (path: Address): boolean =>
  branchesOf(path).some((b) => path.length < b.leaf);

function fixedLeafInsertions(
  before: string,
  after: string,
  at: Address,
): Change[] | undefined {
  if (!aboveSetting(at)) return undefined;
  const root = parseDocument(after);
  const branch = nodeAt(root, at);
  if (branch?.kind !== "object") return undefined;
  const changes: Change[] = [];
  let current = before;
  let fixed = false;

  function visit(node: Node, path: Address): void {
    if (aboveSetting(path) && node.kind === "object") {
      for (const { key, value } of node.entries) visit(value, [...path, key]);
      return;
    }
    const doc = parseDocument(current);
    if (nodeAt(doc, path) !== undefined) return;
    let depth = path.length - 1;
    while (depth && nodeAt(doc, path.slice(0, depth)) === undefined) depth--;
    const parent = nodeAt(doc, path.slice(0, depth))!;
    if (parent.kind !== "object") return;
    const inside =
      parent.entries.length === 0
        ? textOf(current, parent).slice(1, -1)
        : undefined;
    const enclosing = {
      depth,
      ...(inside?.trim() === "" && { whitespace: inside }),
    };
    const change: Change = {
      op: "insert",
      at: path,
      text: movableTextOf(after, node),
      precedes: null,
      enclosing,
    };
    changes.push(change);
    current = applied(current, change, JSON5_DIALECT)!;
    if (isSettingLeaf(path)) fixed = true;
  }
  visit(branch, at);
  return fixed && current === after && reversibly(before, changes) === after
    ? changes
    : undefined;
}

// The text `changes` take `text` to, when their inverse takes that back to
// `text` byte for byte; null when either way does not apply.
function reversibly(text: string, changes: readonly Change[]): string | null {
  const forward = applyChanges(text, changes);
  if (forward.kind !== "applied" || forward.text === null) return null;
  const back = applyChanges(forward.text, invertChanges(changes));
  return back.kind === "applied" && back.text === text ? forward.text : null;
}

// [LAW:single-enforcer] Each object's members are its change only when they
// rebuild its written text byte for byte; when they do not (an emptied
// object's braces, members reordered, a comment between them edited), the
// change is the object's whole value. So a change is as narrow as what
// rebuilds, and an edit elsewhere in the file never refuses it.
function diffNode(
  at: Address,
  beforeText: string,
  was: Node,
  afterText: string,
  will: Node,
): Change[] {
  const written = textOf(afterText, will);
  if (textOf(beforeText, was) === written) return [];
  const whole: Change[] =
    at.length === 0
      ? [
          {
            op: "replace",
            at,
            text: afterText,
            read: { kind: "file", text: beforeText },
          },
        ]
      : [
          {
            op: "replace",
            at,
            text: movableTextOf(afterText, will),
            read: heldOf(beforeText, was),
          },
        ];
  if (was.kind !== "object" || will.kind !== "object") return whole;
  const members = diffMembers(at, beforeText, was, afterText, will);
  return rebuilds(beforeText, members, at, written) ? members : whole;
}

// Whether `changes` leave the setting at `at` written as `written`, and
// their inverse leaves `text` as it was.
function rebuilds(
  text: string,
  changes: readonly Change[],
  at: Address,
  written: string,
): boolean {
  const result = reversibly(text, changes);
  if (result === null) return false;
  const parsed = parse(result);
  if (parsed.kind !== "document") return false;
  const node = nodeAt(parsed.root, at);
  return node !== undefined && textOf(result, node) === written;
}

function diffMembers(
  at: Address,
  beforeText: string,
  was: ObjectNode,
  afterText: string,
  will: ObjectNode,
): Change[] {
  const prior = new Map(was.entries.map((e) => [e.key, e.value] as const));
  const kept = new Set(will.entries.map((e) => e.key));
  // A removed member names the member it stood before, removed or not:
  // undone last first, each goes back in front of the one after it.
  const gone = was.entries.flatMap((e): Change[] =>
    kept.has(e.key)
      ? []
      : [
          {
            op: "remove",
            at: [...at, e.key],
            read: heldOf(beforeText, e.value),
            precedes: followingKey(was, e.key),
          },
        ],
  );
  // An inserted member goes before the next member the written text holds
  // that was already there, so a removed key restored goes back in place.
  const anchors = will.entries.map((e, i) => {
    const next = will.entries.slice(i + 1).find((n) => prior.has(n.key));
    return next?.key ?? null;
  });
  const changed = will.entries.flatMap((e, i): Change[] => {
    const old = prior.get(e.key);
    return old === undefined
      ? [
          {
            op: "insert",
            at: [...at, e.key],
            text: movableTextOf(afterText, e.value),
            precedes: anchors[i]!,
          },
        ]
      : diffNode([...at, e.key], beforeText, old, afterText, e.value);
  });
  return [...gone, ...changed];
}

// Layout arrays normally have a structural guard. For a settings-only edit,
// verify the surrounding structure then merge by placement and setting. The
// original diff still rebuilds the exact bytes when its guard matches.
function layoutParts(text: string) {
  const nodes = placementNodes(text);
  if (!nodes) return null;
  let structure = text;
  const placements = new Map<
    string,
    {
      segment: string;
      settings: Record<string, unknown>;
      node: Node;
    }
  >();
  for (const [id, node] of [...nodes].sort(
    (a, b) => b[1].span.start - a[1].span.start,
  )) {
    const value = JSON5.parse(textOf(text, node));
    const { settings = {}, ...shape } =
      typeof value === "string" ? { seg: value } : value;
    if (
      settings === null ||
      typeof settings !== "object" ||
      Array.isArray(settings)
    )
      return null;
    placements.set(id, { segment: shape.seg ?? shape.name, settings, node });
    structure =
      structure.slice(0, node.span.start) +
      JSON.stringify(shape) +
      structure.slice(node.span.end);
  }
  return { structure: JSON5.parse(structure), placements };
}

function mergePlacementSettings(
  before: string,
  after: string,
  current: string,
  proveRanges = false,
): string | null {
  const was = layoutParts(before),
    will = layoutParts(after),
    found = layoutParts(current);
  if (!was || !will || !found || !sameValue(was.structure, will.structure))
    return null;
  const edits: Array<{ node: Node; text: string }> = [];
  for (const [id, old] of was.placements) {
    const next = will.placements.get(id)!;
    if (sameValue(old.settings, next.settings)) continue;
    const live = found.placements.get(id);
    if (!live || live.segment !== old.segment) return null;
    let text = textOf(current, live.node);
    // A reordered row can still contain this exact placement. Preserve
    // the proposed spelling, including a bare reference restored by undo.
    if (next.node.kind === "string" && text === textOf(before, old.node)) {
      edits.push({ node: live.node, text: textOf(after, next.node) });
      continue;
    }
    if (live.node.kind === "string") text = `{ seg: ${text} }`;
    for (const key of new Set([
      ...Object.keys(old.settings),
      ...Object.keys(next.settings),
    ])) {
      const prior = old.settings[key],
        value = next.settings[key];
      if (sameValue(prior, value)) continue;
      if (!sameValue(prior, live.settings[key])) return null;
      // A range may depend on another range. A caller that will validate the
      // merged config can rebase it. A raw recovery or older caller guards the
      // other numbers on this placement before accepting a numeric change.
      if (
        !proveRanges &&
        (typeof prior === "number" || typeof value === "number")
      ) {
        const peers = new Set([
          ...Object.keys(old.settings),
          ...Object.keys(live.settings),
        ]);
        if (
          [...peers].some(
            (peer) =>
              (typeof old.settings[peer] === "number" ||
                typeof live.settings[peer] === "number") &&
              !sameValue(old.settings[peer], live.settings[peer]),
          )
        )
          return null;
      }
      text =
        value === undefined
          ? deleteValue(text, ["settings", key])
          : setValue(
              text,
              ["settings", key],
              JSON5.stringify(value),
              JSON5_DIALECT,
            );
    }
    edits.push({ node: live.node, text });
  }
  if (!edits.length) return null;
  for (const { node, text } of edits.sort(
    (a, b) => b.node.span.start - a.node.span.start,
  ))
    current =
      current.slice(0, node.span.start) + text + current.slice(node.span.end);
  return current;
}

/**
 * `changes` applied to `text` in order, each checked against the document as
 * it then stands. A setting that moved, or an ancestor a change needs that is
 * no longer an object, refuses the whole list. `dialect` is the document's:
 * a cc-candybar config is JSON5, and Claude Code parses its settings as
 * strict JSON, so a splice there quotes its keys and leaves no trailing comma.
 */
export function applyChanges(
  text: string | null,
  changes: readonly Change[],
  dialect: Dialect = JSON5_DIALECT,
  proveRanges = false,
): Applied {
  let current = text;
  for (const change of changes) {
    // Historical undo/redo entries and draft saves go through this same
    // checkpoint. A whole-file byte match is no authority to overwrite a
    // file another program may have truncated before writing its contents.
    if (
      change.at.length === 0 &&
      ((current !== null && holdsNoValue(current)) ||
        (change.op !== "remove" && holdsNoValue(change.text)))
    )
      return { kind: "incomplete", at: [], reason: HOLDS_NO_VALUE };

    if (change.op !== "replace" && change.enclosing) {
      const { depth, whitespace } = change.enclosing;
      if (
        !Number.isSafeInteger(depth) ||
        depth < -1 ||
        depth >= change.at.length ||
        (whitespace !== undefined && whitespace.trim() !== "")
      )
        return {
          kind: "incomplete",
          at: change.at,
          reason: "invalid enclosing object for setting change",
        };
    }
    if (
      current === null &&
      change.op === "insert" &&
      change.enclosing?.depth === -1
    )
      current = EMPTY_DOCUMENT;
    const parsed = parse(current);
    const ancestor = movedAncestor(
      parsed,
      change.at,
      change.op === "insert" ? change.enclosing : undefined,
    );
    if (ancestor !== null)
      return {
        kind: "moved",
        at: ancestor,
        read: "object",
        found: readAt(parsed, ancestor),
      };
    const read = change.op === "insert" ? ABSENT : change.read;
    const found = readAt(parsed, change.at);
    if (!sameRead(found, read)) {
      if (
        change.op === "replace" &&
        read.kind === "value" &&
        found.kind === "value" &&
        !change.at.includes("settings") &&
        (change.at[0] === "root" ||
          (change.at[0] === "presets" && change.at[2] === "root"))
      ) {
        const merged = mergePlacementSettings(
          read.text,
          change.text,
          found.text,
          proveRanges,
        );
        if (merged !== null) {
          current = applied(current, { ...change, text: merged }, dialect);
          continue;
        }
      }
      return { kind: "moved", at: change.at, read, found };
    }
    current = applied(current, change, dialect);
  }
  return { kind: "applied", text: current };
}

// The first ancestor of a setting that is not an object holding it, or null
// when every one is. The document is the first ancestor of every setting.
function movedAncestor(
  parsed: Parsed,
  at: Address,
  enclosing?: EnclosingObject,
): Address | null {
  if (at.length === 0) return null;
  if (parsed.kind !== "document") return [];
  for (let depth = 0; depth < at.length; depth++) {
    const up = at.slice(0, depth);
    const ancestor = nodeAt(parsed.root, up);
    if (ancestor === undefined && enclosing && depth > enclosing.depth)
      return null;
    if (ancestor?.kind !== "object") return up;
  }
  return null;
}

function applied(
  text: string | null,
  change: Change,
  dialect: Dialect,
): string | null {
  const [head, ...rest] = change.at;
  if (head === undefined) return change.op === "remove" ? null : change.text;
  const at: Path = [head, ...rest];
  // An ordinary member change preserves its parent. A pin that created its
  // own parents prunes them only as far as the object the save found.
  switch (change.op) {
    case "replace":
      return setValue(text!, at, change.text, dialect);
    case "insert":
      if (change.enclosing) return setValue(text!, at, change.text, dialect);
      return insertValue(text!, at, change.text, dialect, change.precedes);
    case "remove": {
      const keep = Math.max(0, change.enclosing?.depth ?? change.at.length - 1);
      const removed = deleteValue(text!, at, keep);
      const whitespace = change.enclosing?.whitespace;
      if (whitespace === undefined) return removed;
      const parent = objectAt(parseDocument(removed), at.slice(0, keep));
      if (
        parent === undefined ||
        parent.entries.length ||
        textOf(removed, parent).slice(1, -1).trim() !== ""
      )
        return removed;
      const restored =
        removed.slice(0, parent.span.start) +
        "{" +
        whitespace +
        "}" +
        removed.slice(parent.span.end);
      return change.enclosing?.depth === -1 && restored === EMPTY_DOCUMENT
        ? null
        : restored;
    }
  }
}

// A setting's address as a reader names it.
export function addressText(at: Address): string {
  return at.length === 0 ? "the whole file" : at.join(".");
}
