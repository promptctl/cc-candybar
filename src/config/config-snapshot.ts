// [LAW:effects-at-boundaries] What config discovery found at one origin: the
// imperative-shell half of a load, as a value. Parse, merge and validate are
// the loader's, which reads every text from here and opens no file.
// (docs/design/host-and-renderer.md §7)

import type { LayerRole } from "./layer-role.js";
import { draws, type ViewLevel } from "./view-level.js";
import type { PluginScope } from "./loader/plugin-scope.js";
import type { Advisory } from "./loader/diagnostics.js";
import type { Checkout } from "../utils/git-root.js";
import type { ConfigTarget } from "../config-hint.js";
import { digestOf } from "../utils/plain.js";

export type { LayerRole } from "./layer-role.js";
export type { Checkout } from "../utils/git-root.js";

// [LAW:types-are-the-program] It holds every fact a load learns from the
// filesystem, so the loader never asks the disk for one.
export interface ConfigSnapshot {
  readonly chain: readonly Layer[]; // lowest precedence first, including layers whose contents could not be read
  readonly repo: RepoQuestion | null; // null: the origin's directories hold nothing to ask about
  readonly plugins: readonly PluginFile[]; // installed and the approved repository's, one per scope and name
  readonly strays: readonly Stray[]; // loose files in a plugin root, each dropped naming where it belongs
  // The root a `{ checkout }` source path joins: the checkout of the origin's
  // working directory. A read failure supplies a notice and no root.
  readonly checkout: Checkout | null;
  readonly notices: readonly Advisory[]; // what discovery found wrong: a shadowed file, an unlistable root
  readonly watch: string | null; // what the config's watch cannot hear, or null
}

// [LAW:types-are-the-program] The part of a snapshot a load reads: the
// config's own files and plugin definitions. No checkout, repository question,
// notice or watch, so a load comes out the same in every directory whose
// snapshot reads these files, and the renderer keeps one load for all of them.
// A field the load starts to read joins this type, and with it the load's
// identity (`loadDigestOf`).
export type LoadSource = Pick<ConfigSnapshot, "chain" | "plugins" | "strays">;

// [LAW:one-source-of-truth] A snapshot with its digests, taken once. Two
// revisions are the same config exactly when their digests are equal; two
// revisions with one `load` digest load alike, whatever else differs.
export interface ConfigRevision {
  readonly snapshot: ConfigSnapshot;
  readonly digest: string;
  readonly load: string;
}

export type LayerIdentities = Readonly<Partial<Record<LayerRole, string>>>;
const identities = new WeakMap<readonly Layer[], LayerIdentities>();

// A drawn write names the file its role meant, without exposing its path in the URL.
export function layerIdentities(chain: readonly Layer[]): LayerIdentities {
  const existing = identities.get(chain);
  if (existing) return existing;
  const result = Object.fromEntries(
    chain.map((layer) => [layer.role, digestOf(layer.path)]),
  );
  identities.set(chain, result);
  return result;
}

// The config's text is hashed once: the whole snapshot's digest is the load's
// over what the load does not read, the absent layers' paths among it.
export function revisionOf(snapshot: ConfigSnapshot): ConfigRevision {
  const load = loadDigestOf(snapshot);
  const { chain, repo, checkout, notices, watch } = snapshot;
  return {
    snapshot,
    digest: digestOf({
      load,
      paths: chain.map((layer) => layer.path),
      repo,
      checkout,
      notices,
      watch,
    } satisfies Record<
      Exclude<keyof ConfigSnapshot, keyof LoadSource> | "load" | "paths",
      unknown
    >),
    load,
  };
}

// [LAW:no-shared-mutable-globals] exception: a memo this function alone
// writes, keyed weakly by revisions, which are immutable. A cut is a pure
// function of its revision and level, so the map holds nothing a recompute
// would not give, and a revision's cuts go when it does.
const cuts = new WeakMap<
  ConfigRevision,
  Map<ViewLevel, ConfigRevision | null>
>();

// [LAW:one-source-of-truth] THE cut: the chain drawn at `level`, every layer
// it does not draw as though its file held nothing, which is what the levels
// up to `level` give. A cut layer keeps its role and path, so every file a
// write or a link names is still in the chain, and a plugin it lists goes
// with it, since a load skips an absent layer. The plugins found beside the
// chain are no layer of it, so they stay: they are no saved level, and a save
// never writes them. The view draws by it, and a save judges the picks by it
// at the level the session draws, so a save compares against the bar it was
// drawn on.
export function chainAt(
  chain: readonly Layer[],
  level: ViewLevel,
): readonly Layer[] {
  return chain.map(
    (layer): Layer =>
      draws(level, layer.role)
        ? layer
        : { ...layer, content: { kind: "absent" }, listed: {} },
  );
}

// The revision drawn at `level`, or null when the level leaves out no file the
// revision holds: drawing there is drawing the whole bar. Taken once per
// revision and level.
export function cutAt(
  revision: ConfigRevision,
  level: ViewLevel,
): ConfigRevision | null {
  const held =
    cuts.get(revision) ?? new Map<ViewLevel, ConfigRevision | null>();
  cuts.set(revision, held);
  const known = held.get(level);
  if (known !== undefined) return known;
  const { snapshot } = revision;
  const cut = snapshot.chain.some(
    (layer) => !draws(level, layer.role) && layer.content.kind !== "absent",
  )
    ? revisionOf({ ...snapshot, chain: chainAt(snapshot.chain, level) })
    : null;
  held.set(level, cut);
  return cut;
}

// The identity of what a load reads. An absent layer counts by its role alone:
// the load never reads its path, which differs for every approved repository
// with no file written there yet.
function loadDigestOf({ chain, plugins, strays }: LoadSource): string {
  return digestOf({
    chain: chain.map((layer) =>
      layer.content.kind === "absent" ? { role: layer.role } : layer,
    ),
    plugins,
    strays,
  } satisfies Record<keyof LoadSource, unknown>);
}

// A chain is user, project, local. The file `--config` names is the user
// layer. With `--config-only` it is the only layer. A repository's layers
// are in the chain only after approval.
export interface Layer {
  readonly role: LayerRole;
  // Where the layer lives: messages, the directory its `run` actions start
  // in, and the menu's link to the file. A write names the role, never this.
  readonly path: string;
  readonly content: LayerContent;
  // The definitions the layer's `plugins` list names, by each entry as
  // written. Discovery reads that one key, as a preprocessor reads its
  // includes.
  readonly listed: Readonly<Record<string, PluginFile>>;
}

// [LAW:one-source-of-truth] The chain identifies a layer by its resolved
// role or the authored path it already holds.
export function layerForRole(
  chain: readonly Layer[],
  role: LayerRole,
): Layer | undefined {
  return chain.find((layer) => layer.role === role);
}

export function layerAtPath(
  chain: readonly Layer[],
  path: string,
): Layer | undefined {
  return chain.find((layer) => layer.path === path);
}

// [LAW:types-are-the-program] Missing and unreadable layers have different
// consequences. A write may create an absent layer.
export type LayerContent =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable"; readonly error: string };

export function contentOfText(text: string | null): LayerContent {
  return text === null ? { kind: "absent" } : { kind: "text", text };
}

// [LAW:single-enforcer] Whether a click may write a layer holding `content`:
// what the bar offers and what a write refuses, so it never offers one its
// click refuses. A file it could not read is never written over.
export function writable(
  content: Layer["content"],
): content is Exclude<Layer["content"], { readonly kind: "unreadable" }> {
  return content.kind !== "unreadable";
}

// The one repository an origin's directories belong to. Project and local
// share its answer, kept under `dir`: a linked worktree's main checkout.
export interface RepoQuestion {
  readonly dir: string;
  readonly standing: "approved" | "declined" | "awaiting" | "unread";
  readonly unproven: string | null; // why the directory's worktree link could not be proven
}

// [LAW:single-enforcer] Both a live load and a replacement can keep a
// project-backed config only while discovery still admits that project.
export function retainsConfig(
  target: ConfigTarget,
  selected: RepoQuestion | null,
  current: RepoQuestion | null,
): boolean {
  return (
    selected?.standing !== "approved" ||
    (target.source !== "argument-only" &&
      current?.standing === "approved" &&
      current.dir === selected.dir)
  );
}

export interface PluginFile {
  readonly scope: PluginScope; // installed, or the repository's, which come with its approval
  readonly path: string; // the definition: its identity, its messages, its `data` path's base
  readonly definition:
    | {
        readonly kind: "text";
        readonly text: string;
        readonly dir: string;
        // The managed directory resolved by discovery, including for a linked plugin.
        readonly storage: string;
      }
    | { readonly kind: "unreadable"; readonly error: string };
}

// [LAW:one-source-of-truth] A loose file carries the scope of the root it
// sits in, as a definition does: an unnamed drop answers only for names in
// its own scope.
export interface Stray {
  readonly path: string;
  readonly scope: PluginScope;
}

// Scope and name name a plugin within its origin's snapshot.
export interface PluginRef {
  readonly scope: PluginFile["scope"];
  readonly name: string;
}
