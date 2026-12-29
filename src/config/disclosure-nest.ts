// [LAW:one-source-of-truth] Which disclosures sit inside which, and the rule
// that closes them together (brandon-menus-sjhy.9p6): when a disclosure
// closes — by its trigger, its body's ✕, an accordion sibling opening, a pick
// that closes, the door — everything open inside it goes back to how a
// fresh session finds it, so reopening the parent never reopens what was left
// open under it. The nesting is read off the config, so a disclosure added
// later closes with its parent with no list to keep.
//
// [LAW:effects-at-boundaries] Pure: the daemon's closing view
// (src/renderer/closing-view.ts) reads the session's state and writes what
// `closeNested` returns.

import {
  DISCLOSURE_CLOSED,
  disclosureOfAction,
  type Disclosure,
} from "./disclosure.js";
import {
  placementIdentityOf,
  type DslConfig,
  type LayoutNode,
  type SegmentNode,
} from "./dsl-types.js";
import {
  hostedMenus,
  parseCalls,
  type MenuCalls,
} from "./loader/menu-synth.js";
import { presetNames, presetRoot } from "./presets.js";
import { FIRST_PAGE, menuOfKey, menuPageKey } from "./menu-keys.js";

// One key a disclosure inside a parent holds, and the values it holds for a
// disclosure OUTSIDE that parent — the one accordion key can hold disclosures
// on both sides of a body (a tab's lists and the door line's theme list
// share one), and closing the body must leave the outside one open.
export interface NestedKey {
  readonly key: string;
  readonly outside: ReadonlySet<string>;
}

export interface DisclosureNest {
  // The keys of every disclosure inside `parent`, at any depth.
  readonly inside: (parent: Disclosure) => readonly NestedKey[];
  // What `key` holds in a fresh session.
  readonly defaultOf: (key: string) => string;
  // Every menu: a disclosure that hangs a body or drops a `{{ menu }}`, the
  // rows a frame counts as menu rows and flashes. A toggle that hangs neither
  // (edit mode, its `☑ Live View`, an author's `when` gate) is not one.
  readonly menus: readonly Disclosure[];
  // The selected disclosures and their pages, independent of what the
  // controls currently display.
  readonly destination: (read: (key: string) => string | null) => string;
}

// A session with no rendered config has nothing nested to close.
export const NO_NEST: DisclosureNest = {
  inside: () => [],
  defaultOf: () => DISCLOSURE_CLOSED,
  menus: [],
  destination: () => "[]",
};

const idOf = (d: Disclosure): string => `${d.key}\0${d.member}`;

export function buildDisclosureNest(config: DslConfig): DisclosureNest {
  // Every preset places most segments again, so each segment's template is
  // parsed once, not once per placement or preset (the bundled presets: half
  // the build). Only the keys a placement derives from its calls differ.
  const calls = new Map<string, MenuCalls>();
  const hostedBy = (
    preset: string,
    node: SegmentNode,
  ): readonly Disclosure[] => {
    const template = config.segments[node.name]?.template;
    if (template === undefined) return [];
    if (!calls.has(node.name)) calls.set(node.name, parseCalls(template));
    // A placement is its preset, id and segment: an id is unique per preset
    // tree, so two presets may give one to different segments.
    return hostedMenus(
      calls.get(node.name)!,
      placementIdentityOf(preset, node),
    );
  };
  // The disclosures a placement is the trigger of: the body it opens, and
  // every `{{ menu }}` it hosts.
  const triggeredBy = (
    preset: string,
    node: SegmentNode,
  ): readonly Disclosure[] => [
    ...(node.opens === undefined ? [] : [node.opens.ref]),
    ...hostedBy(preset, node),
  ];
  const defaults = new Map<string, string>();
  const declaredWithin = new Map<string, readonly Disclosure[]>();
  for (const decl of Object.values(config.variables)) {
    if (decl.kind !== "state") continue;
    if (decl.default !== undefined) defaults.set(decl.key, decl.default);
    if (decl.within !== undefined) declaredWithin.set(decl.key, decl.within);
  }
  // [LAW:one-source-of-truth] A disclosure sits inside every body enclosing
  // its trigger, and inside whatever its key's state variable declares it
  // `within`.
  const inside = new Map<string, Map<string, Disclosure>>();
  const members = new Map<string, Set<string>>();
  const hung = new Map<string, Disclosure>();
  const known = (d: Disclosure): void => {
    members.set(d.key, (members.get(d.key) ?? new Set()).add(d.member));
  };
  const note = (parent: Disclosure, child: Disclosure): void => {
    const children = inside.get(idOf(parent)) ?? new Map<string, Disclosure>();
    children.set(idOf(child), child);
    inside.set(idOf(parent), children);
  };
  const walk = (
    preset: string,
    node: LayoutNode,
    enclosing: readonly Disclosure[],
  ): void => {
    if (node.kind === "container") {
      for (const child of node.children) walk(preset, child, enclosing);
      return;
    }
    for (const child of triggeredBy(preset, node)) {
      known(child);
      hung.set(idOf(child), child);
      for (const parent of enclosing) note(parent, child);
    }
    if (node.opens !== undefined) {
      walk(preset, node.opens.body, [...enclosing, node.opens.ref]);
    }
  };
  for (const preset of presetNames(config.presets)) {
    walk(preset, presetRoot(config, preset).node, []);
  }
  const menus = [...hung.values()];
  const selectors = new Set(menus.map((menu) => menu.key));
  // A disclosure the bar toggles from where it is not hung (edit mode, from
  // the door's ✎ arrange) is known by its toggle.
  for (const decl of Object.values(config.actions)) {
    const toggled = disclosureOfAction(decl);
    if (!toggled) continue;
    known(toggled);
    // About and Arrange replace content within a parent without hanging
    // their own band. Other state scoped to a menu needn't be navigation.
    if (declaredWithin.has(toggled.key)) selectors.add(toggled.key);
  }
  // [LAW:one-source-of-truth] A within declaration owns a state key even
  // when no disclosure-shaped action enumerates that key's values.
  const declaredChildren = new Map<string, Set<string>>();
  for (const [key, parents] of declaredWithin) {
    for (const parent of parents) {
      known(parent);
      const children = declaredChildren.get(idOf(parent)) ?? new Set<string>();
      children.add(key);
      declaredChildren.set(idOf(parent), children);
    }
  }
  // A disclosure inside one inside `parent` is inside `parent`.
  const closures = new Map<string, readonly NestedKey[]>();
  const closure = (parent: Disclosure): readonly NestedKey[] => {
    const memo = closures.get(idOf(parent));
    if (memo !== undefined) return memo;
    const within = new Map<string, Set<string>>();
    const visited = new Set<string>();
    const include = (key: string, member?: string): void => {
      const held = within.get(key) ?? new Set<string>();
      if (member !== undefined) held.add(member);
      within.set(key, held);
    };
    const visit = (d: Disclosure): void => {
      const id = idOf(d);
      if (visited.has(id)) return;
      visited.add(id);
      for (const child of inside.get(id)?.values() ?? []) {
        include(child.key, child.member);
        visit(child);
      }
      for (const key of declaredChildren.get(id) ?? []) {
        include(key);
        for (const member of members.get(key) ?? []) {
          include(key, member);
          visit({ key, member });
        }
      }
    };
    visit(parent);
    const keys = [...within].map(([key, held]) => ({
      key,
      outside: new Set(
        [...(members.get(key) ?? [])].filter((m) => !held.has(m)),
      ),
    }));
    closures.set(idOf(parent), keys);
    return keys;
  };
  const defaultOf = (key: string) => defaults.get(key) ?? DISCLOSURE_CLOSED;
  const choices = [...selectors].sort().map((key) => ({
    key,
    initial: defaultOf(key),
    options: members.get(key)!,
    page: menuOfKey(key) ? menuPageKey(key) : undefined,
  }));
  return {
    inside: closure,
    menus,
    // A disclosure that declares no default starts closed: its toggle counts
    // an unknown value as its first member, `closed`.
    defaultOf,
    destination(read) {
      const active = [];
      for (const { key, initial, options, page } of choices) {
        const value = read(key) ?? initial;
        if (!options.has(value)) continue;
        active.push([key, value, page ? (read(page) ?? FIRST_PAGE) : null]);
      }
      return JSON.stringify(active);
    },
  };
}

// One memo per loaded config, as the click gate keeps: a reload is a new
// config object and builds its own.
const NESTS = new WeakMap<DslConfig, DisclosureNest>();
export function disclosureNest(config: DslConfig): DisclosureNest {
  const memo = NESTS.get(config);
  if (memo !== undefined) return memo;
  const nest = buildDisclosureNest(config);
  NESTS.set(config, nest);
  return nest;
}

export interface StateWrite {
  readonly key: string;
  readonly value: string;
}

// [LAW:single-enforcer] What a batch of session writes closes: each written
// key that moves off the value it held closes the disclosure open on that
// value, and every key inside it goes back to how a fresh session finds it —
// unless what it holds is a disclosure outside, or the batch writes that key
// itself, which is the click's own decision. The keys to clear, not values to
// write: a fresh session holds none, so the gate a click crosses is never
// asked to admit a value no click sent.
export function closeNested(
  nest: DisclosureNest,
  read: (key: string) => string | null,
  writes: readonly StateWrite[],
): readonly string[] {
  const written = new Set(writes.map((w) => w.key));
  const held = (key: string): string => read(key) ?? nest.defaultOf(key);
  const folds = new Set<string>();
  for (const { key, value } of writes) {
    const was = held(key);
    if (was === value) continue;
    for (const nested of nest.inside({ key, member: was })) {
      const now = held(nested.key);
      const closes =
        now !== nest.defaultOf(nested.key) &&
        !nested.outside.has(now) &&
        !written.has(nested.key);
      if (closes) folds.add(nested.key);
    }
  }
  return [...folds];
}

// The menus open at the top of the session's state, read off the state — so
// what closes is what flashes: each open menu inside no open menu, except one
// inside a closed menu that holds its default — what that menu's close left
// it (a tab, under a closed door), so nothing to close. A ✚ library open in
// edit mode with the door closed (an author's own `edit.toggle`) is such a
// top; edit mode itself, a toggle, is left as it is. Closing them — the write
// each one's ✕ makes — closes everything open inside them (`closeNested`), so
// a nested key with an open default goes back to that default rather than to
// `closed`.
export function openRoots(
  nest: DisclosureNest,
  read: (key: string) => string | null,
): readonly Disclosure[] {
  const open = ({ key, member }: Disclosure): boolean =>
    (read(key) ?? nest.defaultOf(key)) === member;
  const within = (child: Disclosure, parent: Disclosure): boolean =>
    nest
      .inside(parent)
      .some(
        ({ key, outside }) => key === child.key && !outside.has(child.member),
      );
  return nest.menus.filter(open).filter((d) => {
    const parents = nest.menus.filter((p) => p !== d && within(d, p));
    const leftByParent =
      parents.length > 0 && nest.defaultOf(d.key) === d.member;
    return !parents.some(open) && !leftByParent;
  });
}
