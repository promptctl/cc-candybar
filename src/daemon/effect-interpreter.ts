import { digestOf } from "../utils/plain.js";
// [LAW:single-enforcer] Where a config write lands: the host applies a turn's
// `change`s to their files as the files stand, keeping every byte a change
// does not touch, and batches them with the answers its click gave the trust
// book. Every read is checked before publication. If a publication fails,
// any earlier write whose restoration failed is sent to shared discovery.

import {
  writeRevisions,
  type RewriteRecovery,
  type FileRewrite,
  type StateFileWrite,
  type WriteConfigFile,
} from "./file-rewrites.js";
import {
  addressText,
  applyChanges,
  diffChanges,
  type Read,
} from "../config/config-changes.js";
import { JSON5_DIALECT } from "../config/json5-edit.js";
import type {
  Act,
  ChangeTarget,
  ConfigChange,
  EffectOutcome,
  LandedLayer,
} from "../renderer-interface/interface.js";
import {
  contentOfText,
  type Layer,
  type LayerContent,
} from "../config/config-snapshot.js";
import { loadSnapshot, type LoadedChain } from "../config/dsl-loader.js";
import { writeRefusal } from "../config/loader/chain-selection.js";
import { DEFAULT_DSL_CONFIG } from "../config/default-dsl-config.js";
import { originKey, type RenderOrigin } from "../config-hint.js";
import { answeredBook } from "./config-discovery/repo-configs.js";
import type { RendererConfigs } from "./config-discovery/config-discovery.js";
import { gitRootOf, sharedExcludeOf } from "../utils/git-root.js";
import { ABSENT, ok, type Outcome } from "../utils/outcome.js";
import path from "node:path";
import { asError, resolvedTarget } from "../utils/atomic-write.js";
import { isReadFailure } from "../utils/regular-text.js";
import { directoryEntries } from "../utils/directory-entry.js";
import type { StoreReport } from "./foundations/stored-file.js";

const said = (read: Read | "object"): string =>
  read === "object"
    ? "an object"
    : read.kind === "absent"
      ? "nothing"
      : read.kind === "file"
        ? "the file as it was read"
        : read.text;

export type ApproveRepo = Extract<Act, { kind: "approve-repo" }>;

// The trust book a turn's answers land in, and where what each did is said
// once they have.
export interface TrustBook {
  readonly stateDir: string;
  readonly answers: readonly ApproveRepo[];
  readonly said: (line: string) => void;
}

// [LAW:single-enforcer] Where a change naming an origin's layer lands, and
// which repository an answer may be given for: config discovery's, so a
// renderer names a role and never a path.
export type ConfigWriteFiles = Pick<
  RendererConfigs,
  "path" | "repoDir" | "readText"
>;

export type ConfigLanding =
  | {
      readonly kind: "ok";
      readonly files: readonly string[];
      // What the landing found of a stored file, said as every store's is: an
      // answers book that did not read, set aside.
      readonly reports: readonly StoreReport[];
      readonly rebased?: readonly LandedLayer[];
    }
  | {
      readonly kind: "incomplete";
      readonly files: readonly string[];
      readonly reason: string;
    }
  | Extract<EffectOutcome, { kind: "refused" | "failed" | "closing" }>;

// [LAW:effects-at-boundaries] Only the host uses the affected paths to
// observe disk. The renderer receives its ordinary effect verdict.
export function configEffectOutcome(landed: ConfigLanding): EffectOutcome {
  if (landed.kind === "ok")
    return { kind: "ok", ...(landed.rebased && { rebased: landed.rebased }) };
  if (landed.kind === "incomplete")
    return { kind: "failed", reason: landed.reason };
  return landed;
}

const refused = (reason: string): ConfigLanding => ({
  kind: "refused",
  reason: `${reason} — nothing was written`,
});

// A file of the chain the change does not write, as the loader takes it: one
// the host cannot read is a broken file, as discovery's is, so it refuses no
// write to another file.
function neighbourContent(read: () => string | null): LayerContent {
  try {
    return contentOfText(read());
  } catch (e) {
    // [LAW:no-silent-failure] A read that failed is the file's; anything else
    // is the host's defect, and aborts the landing.
    if (!isReadFailure(e)) throw e;
    return { kind: "unreadable", error: asError(e).message };
  }
}

// The file a change's target names, or why it names none.
function landsIn(
  target: ChangeTarget,
  files: ConfigWriteFiles,
):
  | { readonly kind: "at"; readonly file: string }
  | { readonly kind: "refused"; readonly reason: string } {
  const file = files.path(target.origin, target.role);
  if (file === undefined)
    return {
      kind: "refused",
      reason: `a change names an origin config discovery does not follow (${originText(target.origin)})`,
    };
  if (file === null)
    return {
      kind: "refused",
      reason: `a change names the ${target.role} layer, and its origin's chain holds none (${originText(target.origin)})`,
    };
  if (target.digest !== undefined && digestOf(file) !== target.digest)
    return {
      kind: "refused",
      reason: `the ${target.role} layer has moved since the click read it`,
    };
  return { kind: "at", file };
}

const originText = (origin: RenderOrigin): string =>
  `projectDir=${origin.projectDir} cwd=${origin.cwd} configFile=${origin.target.path ?? "-"}`;

// [LAW:no-silent-failure] Every way the turn's changes did not land is their
// one outcome, naming the file, and the setting when one moved.
export function performChanges(
  changes: ReadonlyArray<Pick<ConfigChange, "target" | "changes">>,
  book: TrustBook | null,
  files: ConfigWriteFiles & Partial<Pick<RendererConfigs, "snapshotOf">>,
  write?: WriteConfigFile,
  finish?: () => void,
  recovery?: RewriteRecovery,
  home?: string,
): ConfigLanding {
  const rebased: LandedLayer[] = [];
  const toProve = new Map<string, RenderOrigin>();
  const entryOf = directoryEntries();
  const rewrites = new Map<string, FileRewrite>();
  // The files a local layer's change lands in: the ones git never shows.
  const local = new Set<string>();
  let bookWrite: StateFileWrite | null = null;
  let answered: readonly string[] = [];
  // [LAW:no-silent-failure] An answer is for the repository its origin asks
  // about as discovery last found it, or none is recorded.
  for (const { origin, dir } of book?.answers ?? []) {
    const asked = files.repoDir(origin);
    if (asked === undefined)
      return refused(
        `the answer for ${dir} names an origin config discovery does not follow (${originText(origin)})`,
      );
    if (asked !== dir)
      return refused(
        `the answer for ${dir} is not for the repository its origin asks about (${asked ?? "none"})`,
      );
  }
  try {
    for (const { target, changes: list } of changes) {
      const named = landsIn(target, files);
      if (named.kind === "refused") return refused(named.reason);
      // Keyed by the file a write lands in, so two paths to one file are one
      // rewrite of it.
      const file = resolvedTarget(named.file);
      const entry = entryOf(file);
      if (target.role === "local") local.add(entry);
      // A file an earlier change of the turn named, as that change left it,
      // an absent one included.
      const prior = rewrites.get(entry);
      const was = prior === undefined ? files.readText(file) : prior.was;
      const applied = applyChanges(
        prior === undefined ? was : prior.will,
        list,
        JSON5_DIALECT,
        home !== undefined && files.snapshotOf !== undefined,
      );
      if (applied.kind === "incomplete")
        return refused(`${file}: ${applied.reason}`);
      if (applied.kind === "moved")
        return refused(
          `${addressText(applied.at)} in ${file} changed since it was read (it was ${said(applied.read)}, it is ${said(applied.found)})`,
        );
      if (
        target.digest &&
        target.sourceDigest &&
        target.sourceDigest !== digestOf(JSON.stringify(was))
      ) {
        rebased.push({
          digest: target.digest,
          changes: diffChanges(was, applied.text),
        });
        toProve.set(originKey(target.origin), target.origin);
      }
      rewrites.set(entry, {
        file: prior?.file ?? file,
        was,
        will: applied.text,
      });
    }
    // A concurrent edit invalidates the renderer's proof of the full result.
    // Read the final chain once per rebased origin before the first rename,
    // and refuse what the write leaves broken (writeRefusal), as the click
    // that made it was refused.
    if (files.snapshotOf && home !== undefined)
      for (const origin of toProve.values()) {
        const snapshot = files.snapshotOf(origin);
        if (!snapshot)
          return refused("the configuration for this edit is no longer held");
        const rewriteOf = (layer: Layer) =>
          rewrites.get(entryOf(resolvedTarget(layer.path)));
        // [LAW:one-source-of-truth] Each layer's content before and after the
        // write, a neighbour's read once for both: a neighbour saved between
        // two reads would look broken by this write when it was broken before.
        const sides = snapshot.chain.map((layer) => {
          const rewrite = rewriteOf(layer);
          if (rewrite)
            return {
              layer,
              written: true,
              was: contentOfText(rewrite.was),
              will: contentOfText(rewrite.will),
            };
          const read = neighbourContent(() => files.readText(layer.path));
          return { layer, written: false, was: read, will: read };
        });
        const chainWith = (side: "was" | "will"): LoadedChain =>
          loadSnapshot(
            {
              ...snapshot,
              chain: sides.map((s) => ({ ...s.layer, content: s[side] })),
            },
            home,
            DEFAULT_DSL_CONFIG,
          );
        const written = new Set(
          sides.filter((s) => s.written).map((s) => s.layer.path),
        );
        const refusal = writeRefusal(
          chainWith("was"),
          chainWith("will"),
          written,
        );
        if (refusal !== null) return refused(refusal);
      }
    // [LAW:single-enforcer] A local layer a change creates is one person's,
    // so git never shows it: its repository's shared exclude names it, in the
    // same write as the file, or neither is written.
    for (const [entry, { file, was, will }] of [...rewrites]) {
      if (was !== null || will === null || !local.has(entry)) continue;
      const excluded = excludeRewrite(entry, rewrites, files.readText, entryOf);
      if (excluded.kind === "failed")
        return {
          kind: "failed",
          reason: `${file} could not be kept out of git: ${excluded.reason} — nothing was written`,
        };
      if (excluded.kind === "ok")
        rewrites.set(entryOf(excluded.value.file), excluded.value);
    }
    if (book !== null && book.answers.length > 0) {
      const planned = answeredBook(book.stateDir, book.answers, files.readText);
      bookWrite = planned.write;
      answered = planned.said;
    }
    for (const { file } of [
      ...rewrites.values(),
      ...(bookWrite ? [bookWrite.rewrite] : []),
    ]) {
      if (recovery?.holds(file))
        return refused(
          `a previous settings write still needs to restore ${file}`,
        );
    }
  } catch (e) {
    return {
      kind: "failed",
      reason: `config read failed: ${asError(e).message}`,
    };
  }
  const landed = writeRevisions(
    {
      rewrites: rewrites.values(),
      state: bookWrite,
      finish,
      recovery,
      read: files.readText,
    },
    write,
  );
  if (landed.kind === "failed") {
    return {
      kind: "failed",
      reason: `config write failed: ${landed.error.message} — no file changes kept`,
    };
  }
  if (landed.kind === "incomplete") {
    return {
      kind: "incomplete",
      files: landed.unrestored.map(({ file }) => file),
      reason: [
        `config write failed: ${landed.error.message}`,
        ...landed.unrestored.map(
          ({ file, error }) => `could not restore ${file}: ${error.message}`,
        ),
      ].join("\n"),
    };
  }
  for (const line of answered) book?.said(line);
  // [LAW:no-silent-failure] Once the answer has landed the book reads again,
  // so its unread notice is gone: the report says where the old one went.
  const reports = [landed.setAside].flatMap((aside): StoreReport[] =>
    aside === null
      ? []
      : [
          {
            store: "Repository config answers",
            file: aside.file,
            found: { kind: "set-aside", reason: aside.reason, to: aside.to },
          },
        ],
  );
  return {
    kind: "ok",
    files: landed.files,
    reports,
    ...(rebased.length && { rebased }),
  };
}

// The rewrite of the exclude file of `file`'s repository that names it, or
// absent when it is in no checkout or already named.
function excludeRewrite(
  file: string,
  rewrites: ReadonlyMap<string, FileRewrite>,
  readText: ConfigWriteFiles["readText"],
  entryOf: (file: string) => string,
): Outcome<FileRewrite> {
  const checkout = gitRootOf(path.dirname(file));
  if (checkout.kind !== "ok") return checkout;
  const root = checkout.value;
  const at = sharedExcludeOf(root);
  if (at.kind !== "ok") return at;
  const exclude = resolvedTarget(at.value);
  const prior = rewrites.get(entryOf(exclude));
  const was = prior === undefined ? readText(exclude) : prior.was;
  const text = prior === undefined ? (was ?? "") : (prior.will ?? "");
  // The path as a gitignore pattern names it: glob characters in a directory
  // name are escaped, so the entry matches this file and only it.
  const entry = `/${path
    .relative(root, file)
    .split(path.sep)
    .join("/")
    .replace(/[\\*?[]/g, "\\$&")}`;
  // A line is an entry by its text, as git reads it: a CRLF file's `\r` and
  // trailing spaces are not part of the pattern.
  if (text.split("\n").some((line) => line.trimEnd() === entry)) return ABSENT;
  const lead = text === "" || text.endsWith("\n") ? "" : "\n";
  return ok({
    file: prior?.file ?? exclude,
    was,
    will: `${text}${lead}${entry}\n`,
  });
}
