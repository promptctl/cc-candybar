// [LAW:single-enforcer] How a click's config writes leave the renderer: as
// `change`s its turn returns, which the host performs, never as a file the
// renderer writes, and with them its answers to the trust book, which decide
// which config a session renders. A click reads and writes only the layers of
// its session's origin, from the snapshot the host handed in for it, and
// each change names its layer by that origin and its role. A click lands
// whole or not at all, so what else it did is its consequence (its journal's
// commit), held here from its turn until its changes' `effect-done`s: applied
// once they land, dropped when they do not. The host lands a turn's changes, and hands in their
// `effect-done`s, before the renderer's next input (src/daemon/renderer-host.ts),
// so each click reads the snapshot the clicks ahead of it moved, and at most
// one click is ever landing.

import { digestOf } from "../utils/plain.js";
import { diffChanges } from "../config/config-changes.js";
import { makeObservable, observableRef, runInAction } from "mobx";
import type { SessionId } from "../daemon/foundations/session-id.js";
import {
  BadVerbArgs,
  DaemonClosing,
} from "../daemon/foundations/verb-error.js";
import type { RepoAnswer } from "../config/loader/repo-gate.js";
import {
  contentOfText,
  layerAtPath,
  layerIdentities,
  layerForRole,
  type Layer,
  type LayerContent,
} from "../config/config-snapshot.js";
import { originKey, type RenderOrigin } from "../config-hint.js";
import type { LayerRole } from "../config/layer-role.js";
import type {
  ConfigChange,
  SessionPickChange,
  Effect,
  EffectId,
  EffectOutcome,
} from "../renderer-interface/interface.js";

// What a click's consequence is applied in: the turn its changes landed in,
// whose effects what it asks joins.
export type Consequence = (effects: Effect[]) => void;

// A click whose changes are on their way: the session it clicked, the files
// they change, and its consequence.
export interface Landing {
  readonly session: SessionId;
  // The origin whose layers the click read: none for a click that read none.
  readonly origin: RenderOrigin | null;
  readonly files: readonly string[];
  readonly consequence: Consequence;
}

// How a landing ended: every change of its click landed, or the first reason
// one did not.
export type Landed = Landing & {
  readonly outcome: EffectOutcome;
  readonly offer?: () => void;
};

// [LAW:one-source-of-truth] The layers a click may read and write: its
// session's recorded origin, and that origin's chain as the snapshot the
// renderer holds for it says. Asked for only once the click reads a layer, so
// a click that writes none needs no snapshot; one that is not held throws,
// naming the origin.
export interface ClickLayers {
  readonly origin: RenderOrigin;
  readonly chain: readonly Layer[];
}

// [LAW:no-silent-failure] Change algebra accepts text or absence. Refuse
// an unreadable layer before handing it either value.
export function requireLayerText(
  file: string,
  content: LayerContent,
): string | null {
  switch (content.kind) {
    case "absent":
      return null;
    case "text":
      return content.text;
    case "unreadable":
      throw new BadVerbArgs(
        `refused: ${file} could not be read (${content.error})`,
      );
  }
}

// No click is open: nothing reads a layer.
const noLayers = (): ClickLayers => {
  throw new Error("a config layer was read with no click open");
};

// [LAW:one-source-of-truth] The file overlay and the undo journal retain
// the same prepared change. The diff is computed once when either needs it.
export function preparedFile(before: string | null, after: string | null) {
  let changes: ReturnType<typeof diffChanges> | undefined;
  return {
    before,
    after,
    changes: () => (changes ??= diffChanges(before, after)),
    landed: (actual: ReturnType<typeof diffChanges>) => {
      changes = actual;
    },
  };
}
export type PreparedFile = ReturnType<typeof preparedFile>;

export class ConfigWrites {
  // The open click's writes, by file: what it read first, and wrote last.
  private readonly open = new Map<string, PreparedFile>();
  private inFlight: {
    readonly of: Landing;
    readonly owed: Set<EffectId>;
    readonly prepared: ReadonlyMap<string, PreparedFile>;
    offer?: () => void;
    outcome: EffectOutcome;
  } | null = null;
  private closed = false;
  private picks: readonly SessionPickChange[] = [];
  // The open click's changes to Claude Code's settings, which no renderer
  private answers: Array<{
    readonly origin: RenderOrigin;
    readonly dir: string;
    readonly answer: RepoAnswer;
  }> = [];
  // The open click's layers, asked for once it first reads one.
  private layersOf: () => ClickLayers = noLayers;
  private layers: ClickLayers | null = null;

  constructor(
    private readonly mint: () => EffectId,
    private readonly guarded = false,
  ) {
    makeObservable<this, "inFlight">(this, { inFlight: observableRef });
  }

  // A click's journal opens over its session's layers: refused once the
  // daemon's close has begun, so a click the close cut off writes nothing.
  // [LAW:no-silent-failure] A landing still owed here is the host's bug: it
  // hands a turn's `effect-done`s in before the next input.
  begin(verb: string, layers: () => ClickLayers): void {
    if (this.closed) throw new DaemonClosing(verb);
    if (this.inFlight !== null)
      throw new Error(
        `${verb} began while changes from an earlier click to ${this.inFlight.of.files.join(", ")} were still being written`,
      );
    this.layersOf = layers;
    this.layers = null;
  }

  // [LAW:one-source-of-truth] Use a click's own overlay where it already
  // wrote, and the origin's held layer otherwise.
  read(file: string): LayerContent {
    const written = this.open.get(file);
    return written === undefined
      ? this.layerAt(file).content
      : contentOfText(written.after);
  }

  // [LAW:no-silent-failure] The layer of the click's chain at `file`: a file
  // the chain does not hold is no layer a click of this session writes.
  private layerAt(file: string): Layer {
    const layer = layerAtPath(this.held().chain, file);
    if (layer === undefined)
      throw new BadVerbArgs(
        `${file} is not a configuration file used by this session; the click was rejected`,
      );
    return layer;
  }

  private held(): ClickLayers {
    return (this.layers ??= this.layersOf());
  }

  // The role of the click's chain at `file`.
  roleOf(file: string): LayerRole {
    return this.layerAt(file).role;
  }

  // The file of the click's chain at `role`: null when the chain holds no
  // layer of that role.
  pathOf(role: LayerRole): string | null {
    return layerForRole(this.held().chain, role)?.path ?? null;
  }

  // A write of the open click, from the file as the click read it (`read`):
  // one change per file, from the click's first read of it to its last write.
  land(
    file: string,
    before: string | null,
    after: string | null,
  ): PreparedFile {
    const earlier = this.open.get(file);
    const prepared = preparedFile(
      earlier === undefined ? before : earlier.before,
      after,
    );
    this.open.set(file, prepared);
    return prepared;
  }

  sessionPicks(changes: readonly SessionPickChange[]): void {
    this.picks = changes;
  }

  discard(): void {
    this.open.clear();
    this.answers = [];
    this.picks = [];
    this.layers = null;
    this.layersOf = noLayers;
  }

  // The open click answers the trust book for `dir`: it lands with the
  // click's changes.
  answer(dir: string, answer: RepoAnswer): void {
    this.answers.push({ origin: this.held().origin, dir, answer });
  }

  // The open click is over. Its changes and its answers join its turn's
  // effects, and its consequence waits for them; a click that changed no file
  // and answered nothing has its consequence now.
  seal(
    effects: Effect[],
    session: SessionId | null,
    consequence: Consequence,
  ): void {
    const picks = this.picks;
    this.picks = [];
    const answers = this.answers;
    this.answers = [];
    // [LAW:no-ambient-temporal-coupling] The click is over even when reading
    // its layers throws, so the next click opens on nothing of this one's.
    let written;
    let origin: RenderOrigin | null = null;
    try {
      written = [...this.open].flatMap(([path, prepared]) => {
        const list = prepared.changes();
        return list.length === 0
          ? []
          : [
              {
                path,
                prepared,
                origin: this.held().origin,
                role: this.roleOf(path),
                digest: this.guarded
                  ? layerIdentities(this.held().chain)[this.roleOf(path)]
                  : undefined,
                list,
              },
            ];
      });
    } finally {
      origin = this.layers?.origin ?? null;
      this.layers = null;
      this.layersOf = noLayers;
      this.open.clear();
    }
    const files = written.map(({ path }) => path);
    if (files.length === 0 && answers.length === 0 && picks.length === 0)
      return consequence(effects);
    // [LAW:no-silent-failure] A write is a session's: one with none is the
    // click's bug.
    if (session === null)
      throw new Error(
        `a click with no session wrote ${[...files, ...answers.map((a) => `the answer for ${a.dir}`)].join(", ")}`,
      );
    const layers = written.map(({ origin, role, list, digest, prepared }) => ({
      target: {
        kind: "layer" as const,
        origin,
        role,
        ...(digest && {
          digest,
          sourceDigest: digestOf(JSON.stringify(prepared.before)),
        }),
      },
      changes: list,
    }));
    const landing: Effect[] = [
      ...(picks.length === 0
        ? layers.map(
            (layer): ConfigChange => ({
              kind: "change",
              id: this.mint(),
              session,
              ...layer,
            }),
          )
        : [
            {
              kind: "settings-commit" as const,
              id: this.mint(),
              session,
              picks,
              layers,
            },
          ]),
      ...answers.map(({ origin, dir, answer }) => ({
        kind: "approve-repo" as const,
        id: this.mint(),
        session,
        origin,
        dir,
        answer,
      })),
    ];
    runInAction(() => {
      this.inFlight = {
        of: { session, origin, files, consequence },
        owed: new Set(landing.map((c) => c.id)),
        prepared: new Map(
          written.flatMap((w) =>
            w.digest ? [[w.digest, w.prepared] as const] : [],
          ),
        ),
        outcome: { kind: "ok" },
      };
    });
    effects.push(...landing);
  }

  // A change's `effect-done`: the landing once its last change is settled,
  // `owed` while others are still on their way, or undefined for an id no
  // change of this renderer's holds.
  settled(id: EffectId, outcome: EffectOutcome): Landed | "owed" | undefined {
    const landing = this.inFlight;
    if (landing === null || !landing.owed.delete(id)) return undefined;
    if (outcome.kind === "ok")
      for (const { digest, changes } of outcome.rebased ?? [])
        landing.prepared.get(digest)?.landed(changes);
    if (
      landing.outcome.kind === "ok" &&
      (outcome.kind !== "ok" || outcome.sessionConfig)
    )
      landing.outcome = outcome;
    if (landing.owed.size > 0) return "owed";
    runInAction(() => {
      this.inFlight = null;
    });
    return { ...landing.of, outcome: landing.outcome, offer: landing.offer };
  }

  // A panel can sample its view between host messages. Publish the latest
  // snapshot of the written origin in the same action as the session result.
  offer(origin: RenderOrigin, apply: () => void): void {
    const pending = this.inFlight;
    if (
      this.guarded &&
      pending?.of.origin &&
      pending.of.files.length &&
      originKey(pending.of.origin) === originKey(origin)
    ) {
      pending.offer = apply;
    } else apply();
  }

  // The origin of the click whose changes are on their way, if one's are.
  landing(): RenderOrigin | null {
    return this.inFlight?.of.origin ?? null;
  }

  // No click begins after this: the daemon is closing.
  close(): void {
    this.closed = true;
  }
}
