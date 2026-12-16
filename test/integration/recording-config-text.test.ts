// [LAW:verifiable-goals] What the host reads of a config file as a click
// lands is config text no earlier input handed the renderer: the session's
// config layer once its picks landed, and a layer's changes made again over
// a file edited since. A recording of the turn that carries either is
// refused when the text holds an action's environment, and saved whole when
// it holds none.

import fs from "node:fs";
import path from "node:path";
import { effectsUrl, VERB_SET_STATE } from "../../src/click/wire";
import { diffChanges } from "../../src/config/config-changes";
import {
  configEffectOutcome,
  performChanges,
} from "../../src/daemon/effect-interpreter";
import { NO_FINISH, writeConfigFile } from "../../src/daemon/file-rewrites";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import {
  PROTOCOL_VERSION,
  type Response,
} from "../../src/daemon/foundations/protocol";
import { SESSION_FILES } from "../../src/daemon/foundations/session-files";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { sessionsDir } from "../../src/daemon/paths";
import { recordingInputProblem } from "../../src/daemon/recording-privacy";
import type {
  EffectId,
  EffectOutcome,
  EventInput,
} from "../../src/renderer-interface/interface";
import type { RecordingEntry } from "../../src/renderer-interface/recording";
import { replayRecording } from "../../src/renderer/replay";
import { instantOf, type Tick } from "../../src/utils/instant";
import { digestOf } from "../../src/utils/plain";
import { readTextIfPresent } from "../../src/utils/regular-text";
import { sendDaemonRequest } from "../../scripts/lib/daemon/wire";
import { hostOf } from "../../scripts/lib/host";
import { click, drawnLink, linkTo, render } from "../helpers/daemon-e2e";
import { NO_HOME, NO_RECOVERY } from "../helpers/file-rewrites";
import { startDaemon, type InWorkerDaemon } from "../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";
import { testDir } from "../helpers/test-end";
import { NO_ANSWERS } from "../helpers/trust-book";
import { watchClock } from "../helpers/watch-clock";

const SECRET = "recorded-private-action-value";
const KEPT = "a comment someone wrote by hand";
const ACTION_ENVIRONMENT = /an action supplies environment/;

// The fields of `entry` whose text holds `value`, each by its path.
function fieldsHolding(entry: unknown, value: string, at = ""): string[] {
  if (typeof entry === "string") return entry.includes(value) ? [at] : [];
  if (typeof entry !== "object" || entry === null) return [];
  return Object.entries(entry).flatMap(([key, held]) =>
    fieldsHolding(held, value, at === "" ? key : `${at}.${key}`),
  );
}

describe("a recording of the daemon's renderer across a click that lands", () => {
  const SID = "lands";

  let daemon: InWorkerDaemon;
  let project: string;
  let config: string;
  let layer: string;
  let capture: string;
  // Held, and never swept: the host hears no hand edit before the click
  // lands on it.
  const poll = watchClock();

  beforeEach(() => {
    const env = prepareIsolatedDaemonEnv("ccb-record-text").env;
    project = fs.realpathSync(testDir("ccb-record-text-"));
    config = path.join(project, "bar.json5");
    fs.writeFileSync(
      config,
      `{ segments: { mark: { template: 'a mark' } }, root: { h: ['mark'] } }`,
    );
    layer = path.join(sessionsDir(hostOf(env)), SID, SESSION_FILES.config);
    capture = path.join(project, "capture.jsonl");
    daemon = startDaemon(env, { watchClock: poll });
  });

  const draw = () =>
    render(daemon, SID, project, {}, ["cc-candybar", "--config", config]);
  const recording = (command: object): Promise<Response> =>
    sendDaemonRequest(daemon, {
      v: PROTOCOL_VERSION,
      kind: "recording",
      command: { renderer: DEFAULT_RENDERER_NAME, ...command },
    });
  const started = async (): Promise<void> =>
    expect(await recording({ action: "start", file: capture })).toMatchObject({
      ok: true,
    });

  // The entries of the recording `stopped` says it saved, which replays.
  async function saved(stopped: Response): Promise<RecordingEntry[]> {
    expect(stopped).toMatchObject({
      ok: true,
      output: expect.stringMatching(/^Saved \d+ renderer turns/),
    });
    const lines = fs.readFileSync(capture, "utf8").trimEnd().split("\n");
    await expect(replayRecording(lines)).resolves.toEqual({
      kind: "verified",
      turns: lines.length - 2,
    });
    return lines.map((line) => JSON.parse(line));
  }

  // Where `value` sits in what the recording left beside its destination,
  // staging included: each entry's line and the field holding it.
  const exportedAt = (value: string): string[] =>
    fs
      .readdirSync(project)
      .filter((name) => name.includes(path.basename(capture)))
      .flatMap((name) =>
        fs
          .readFileSync(path.join(project, name), "utf8")
          .trimEnd()
          .split("\n")
          .flatMap((line, i) =>
            fieldsHolding(JSON.parse(line), value).map(
              (field) => `${name} line ${i + 1}: ${field}`,
            ),
          ),
      );

  describe("a settings commit on a session config edited by hand since the renderer was handed it", () => {
    // What stopping the recording answered, once the commit landed over
    // `written`, which holds `kept`.
    async function recordedCommitOver(
      written: string,
      kept: string,
    ): Promise<Response> {
      await draw();
      await started();
      await draw();
      fs.mkdirSync(path.dirname(layer), { recursive: true });
      fs.writeFileSync(layer, written);
      await click(
        daemon,
        drawnLink(
          daemon,
          effectsUrl([{ verb: VERB_SET_STATE, args: [SID, "padding", "4"] }]),
        ),
      );
      // The commit splices its pick into the file and keeps every other byte.
      const landed = fs.readFileSync(layer, "utf8");
      expect(landed).toContain("padding: 4");
      expect(landed).toContain(kept);
      return recording({ action: "stop" });
    }

    test("an action environment in it refuses the recording, and nothing of it is exported", async () => {
      const stopped = await recordedCommitOver(
        `{ actions: { deploy: { run: ["true"], env: { TOKEN: "${SECRET}" } } } }\n`,
        SECRET,
      );
      expect(exportedAt(SECRET)).toEqual([]);
      expect(stopped).toMatchObject({
        ok: false,
        error: expect.stringMatching(ACTION_ENVIRONMENT),
      });
      expect(JSON.stringify(stopped)).not.toContain(SECRET);
      expect(fs.existsSync(capture)).toBe(false);
    });

    test("with no action environment in it the recording is saved with the commit's text whole, and replays", async () => {
      const entries = await saved(
        await recordedCommitOver(
          `{\n  // ${KEPT}\n  actions: { deploy: { run: ["true"] } },\n}\n`,
          KEPT,
        ),
      );
      // The landing's own turn carries the layer as the commit left it.
      const landings = entries.flatMap((entry) =>
        entry.kind === "turn" &&
        entry.input.event.kind === "effect-done" &&
        entry.input.event.outcome.kind === "ok" &&
        entry.input.event.outcome.sessionConfig !== undefined
          ? [entry.input.event.outcome.sessionConfig.text]
          : [],
      );
      expect(landings).toEqual([fs.readFileSync(layer, "utf8")]);
      expect(landings[0]).toContain(KEPT);
    });
  });

  test("a change to a config file with no action environment anywhere is saved with its changes and its history step, and replays", async () => {
    fs.writeFileSync(
      config,
      `{
        globals: { padding: 1 },
        actions: { wider: { persist: "padding", min: 0, max: 4, by: 1, layer: "user" } },
        segments: { mark: { template: 'a mark {{ action "wider" "WIDER" }}' } },
        root: { h: ['mark'] },
      }`,
    );
    await draw();
    await started();
    await click(daemon, linkTo(await draw(), "WIDER"));
    expect(fs.readFileSync(config, "utf8")).toContain("padding: 2");
    await draw();
    const outputs = (await saved(await recording({ action: "stop" }))).flatMap(
      (entry) => (entry.kind === "turn" ? [entry.output] : []),
    );
    const padding = expect.objectContaining({ at: ["globals", "padding"] });
    expect(
      outputs
        .flatMap(({ effects }) => effects)
        .flatMap((effect) =>
          effect.kind === "change"
            ? effect.changes
            : effect.kind === "settings-commit"
              ? effect.layers.flatMap(({ changes }) => changes)
              : [],
        ),
    ).toEqual([padding]);
    expect(
      outputs
        .flatMap(({ stored }) => stored)
        .flatMap((write) =>
          write.store === "settings-history" && write.value !== null
            ? write.value.past.flat()
            : [],
        ),
    ).toContainEqual(
      expect.objectContaining({ kind: "layer", changes: [padding] }),
    );
  });

  describe("a click on a run action", () => {
    // A config that draws one run link, whose action declares `env`.
    const running = (env: string): string => `{
      actions: { task: { run: [${JSON.stringify(process.execPath)}, "-e", "0"]${env} } },
      segments: { mark: { template: '{{ action "task" "RUN" }}' } },
      root: { h: ['mark'] },
    }`;
    // What stopping the recording answered, once the run link was clicked.
    async function recordedRunOf(text: string): Promise<Response> {
      fs.writeFileSync(config, text);
      await draw();
      await started();
      await click(daemon, linkTo(await draw(), "RUN"));
      return recording({ action: "stop" });
    }

    test("whose action declares an environment refuses the recording, and nothing of it is exported", async () => {
      const stopped = await recordedRunOf(
        running(`, env: { EXAMPLE: "${SECRET}" }`),
      );
      expect(exportedAt(SECRET)).toEqual([]);
      expect(stopped).toMatchObject({
        ok: false,
        error: expect.stringMatching(ACTION_ENVIRONMENT),
      });
      expect(JSON.stringify(stopped)).not.toContain(SECRET);
      expect(fs.existsSync(capture)).toBe(false);
    });

    test("whose action declares none is saved with the run and its declaration, and replays", async () => {
      const runs = (await saved(await recordedRunOf(running("")))).flatMap(
        (entry) =>
          entry.kind === "turn"
            ? entry.output.effects.filter((effect) => effect.kind === "run")
            : [],
      );
      expect(runs).toEqual([
        expect.objectContaining({
          action: "task",
          declaration: expect.stringContaining(process.execPath),
        }),
      ]);
    });
  });
});

describe("a layer's changes land over a file edited by hand since the click read it", () => {
  const SESSION = sessionIdOf("rebased");
  const READ = `{ globals: { padding: 1, theme: "dusk" } }`;
  let user: string;
  beforeEach(() => {
    user = path.join(fs.realpathSync(testDir("ccb-record-rebase-")), "u.json5");
  });

  // The outcome the host hands the renderer for a click that removed
  // `padding` from the file it read as `READ`, landed on `edited`.
  function landedOver(edited: string): EffectOutcome {
    fs.writeFileSync(user, edited);
    const origin = {
      projectDir: path.dirname(user),
      cwd: path.dirname(user),
      target: { source: "search" as const },
    };
    return configEffectOutcome(
      performChanges(
        [
          {
            target: {
              kind: "layer",
              origin,
              role: "user",
              digest: digestOf(user),
              sourceDigest: digestOf(JSON.stringify(READ)),
            },
            changes: diffChanges(READ, READ.replace("padding: 1, ", "")),
          },
        ],
        NO_ANSWERS,
        // No snapshot is handed in, so the landing proves no chain and loads
        // none against a home.
        {
          path: () => user,
          repoDir: () => null,
          readText: readTextIfPresent,
        },
        writeConfigFile,
        NO_FINISH,
        NO_RECOVERY,
        NO_HOME,
      ),
    );
  }
  const done = (outcome: EffectOutcome): EventInput => ({
    kind: "event",
    event: {
      kind: "effect-done",
      session: SESSION,
      of: 1 as EffectId,
      outcome,
    },
    released: [],
    handed: [],
    at: instantOf(new Date(1_700_000_000_000)),
    tick: 0 as Tick,
  });
  // A comment beside the setting the click removed: the changes that take
  // the file as it stood to what landed are then the whole file's.
  const editedWith = (actions: string): string =>
    `{ actions: { deploy: ${actions} },\n  globals: { padding: 1, // ${KEPT}\n theme: "dusk" } }`;

  test("an action environment in the file the changes were made over refuses the turn", () => {
    const outcome = landedOver(
      editedWith(`{ run: ["true"], env: { TOKEN: "${SECRET}" } }`),
    );
    expect(outcome).toMatchObject({ kind: "ok", rebased: [expect.anything()] });
    expect(JSON.stringify(outcome)).toContain(SECRET);
    const problem = recordingInputProblem(done(outcome));
    expect(problem).toMatch(ACTION_ENVIRONMENT);
    expect(problem).not.toContain(SECRET);
  });

  test("with no action environment in it the turn is exported", () => {
    const outcome = landedOver(editedWith(`{ run: ["true"] }`));
    expect(outcome).toMatchObject({ kind: "ok", rebased: [expect.anything()] });
    expect(JSON.stringify(outcome)).toContain(KEPT);
    expect(recordingInputProblem(done(outcome))).toBeNull();
  });
});
