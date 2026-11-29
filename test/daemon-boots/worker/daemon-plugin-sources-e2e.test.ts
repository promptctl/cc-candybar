import { manualDirectoryWatches } from "../../../scripts/lib/draw-fixtures/directory-watches";
// [LAW:nothing-unseen] A plugin's session source and its `run` action,
// measured on a daemon: the bar a request draws before and after the
// plugin's program writes the session's file, a clicked program's write in the
// bar, a forged link's refusal in the bar, the daemon's run counts, the
// supersede's refresh event, the config-load event's `sources=`, and the render
// event's `sources=`/`sourcesPending=` — the daemon's own wiring of the storage owner
// into the render states and the views' declarations, and of the run owner into
// the click. What a run does to a bar while it runs is test/run-action.test.ts's,
// over a launch the test holds.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { textOf, type Frame } from "../../../src/render/frame";
import {
  click,
  frameRequest,
  hookData,
  landedLog,
  refusedClick,
  drawnLink,
} from "../../helpers/daemon-e2e";
import { barOf } from "../../helpers/drawn-frame";
import { linkUrls } from "../../helpers/frame";
import { until } from "../../../scripts/lib/until";
import {
  startDaemon,
  statsOf,
  type InWorkerDaemon,
} from "../../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../../helpers/spawn-isolated-daemon";
import { drawRecords } from "../../helpers/renderers";
import {
  loggedWhen,
  logLines,
  renderEventsOf,
  renderLines,
} from "../../../scripts/lib/daemon/log";
import { fieldsOf, valueOf } from "../../../src/utils/logfmt";
import { effectsOf } from "../../helpers/click";
import { effectsUrl, VERB_RUN } from "../../../src/click/wire";

import { viewerLink } from "../../helpers/diagnostics-viewer";

jest.setTimeout(30_000);

const SESSION = "sources-e2e-0001";

// The fixture program, in the plugin's folder: it writes the session's file
// whole, by rename, and exits.
const PROGRAM = `#!/bin/sh
mkdir -p session
printf '{"home":"%s"}' "$HOME_VALUE" > "session/.$1.tmp"
mv "session/.$1.tmp" "session/$1.json"
`;

describe("a daemon reads a plugin's session source and runs its program", () => {
  let env: NodeJS.ProcessEnv;
  let removeTmpDirs: () => void;
  let projectDir: string;
  let dataHome: string;
  let config: string;
  let storage: string;
  let daemon: InWorkerDaemon;
  // Each request turn's record: what a draw that went plainly wrote nowhere.
  const draws = drawRecords();
  const directories = manualDirectoryWatches();

  beforeAll(async () => {
    const prepared = prepareIsolatedDaemonEnv("cc-candybar-sources-e2e");
    ({ env, removeTmpDirs } = prepared);
    projectDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "cc-candybar-sources-e2e-")),
    );
    // The plugin is INSTALLED: a folder in the user's plugin root, listed by
    // no config.
    dataHome = path.join(projectDir, "data");
    const folder = path.join(dataHome, "cc-candybar", "plugins", "p");
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "write.sh"), PROGRAM, { mode: 0o755 });
    fs.writeFileSync(
      path.join(folder, "plugin.json5"),
      `{
        sources: { status: { scope: "session", refresh: { watch: true }, read: { file: { json: true } } } },
        segments: {
          gated: { when: '{{ hasKey .plugins.p "status" }}', template: 'home={{ .plugins.p.status.home }}' },
          go: { template: '{{ action "plugins.p.go" "[go]" }}' },
        },
        actions: {
          go: {
            run: ["./write.sh", "{{ .session.id }}"],
            env: { HOME_VALUE: "/h/ran" },
            refreshes: ["status"],
          },
        },
      }`,
    );
    config = path.join(projectDir, "config.json5");
    fs.writeFileSync(
      config,
      `{ segments: { mine: { template: "mine" } }, root: { h: ["mine", "plugins.p.gated", "plugins.p.go"] } }`,
    );
    storage = path.join(fs.realpathSync(folder), "session");
    daemon = startDaemon(
      { ...prepared.env, XDG_DATA_HOME: dataHome },
      { watchDirectory: directories.open, renderer: draws.renderer },
    );
  });

  afterAll(async () => {
    await daemon?.stop();
    fs.rmSync(projectDir, { recursive: true, force: true });
    removeTmpDirs();
  });

  // The request the client sends for this session.
  const body = () => ({
    hookData: hookData(SESSION, projectDir),
    args: ["cc-candybar", "--config", config],
    cwd: projectDir,
  });

  // A render of the client's request, retried on TIMEOUT: the Frame it drew.
  const renderRaw = (): Promise<Frame> => frameRequest(daemon, body());
  const render = async (): Promise<string> => textOf(await renderRaw());

  // Renders until the bar's text shows what is waited for; the Frame of that
  // render.
  const renderUntil = async (
    shows: (bar: string) => boolean,
    what: string,
  ): Promise<Frame> => {
    let raw = barOf();
    await until(
      async () => shows(textOf((raw = await renderRaw()))),
      () => `the bar showing ${what}; last:\n${textOf(raw)}`,
      10_000,
    );
    return raw;
  };

  // The run link the bar drew, read off its frame.
  const runLink = (rendered: Frame): string => {
    const url = linkUrls(rendered).find((u) =>
      effectsOf(u).some((e) => e.verb === VERB_RUN),
    );
    if (url === undefined)
      throw new Error(`no run link in ${JSON.stringify(rendered)}`);
    return url;
  };

  test("hidden until the program writes, then the write draws; the events count the source", async () => {
    const first = await render();
    expect(first).toContain("mine");
    expect(first).not.toContain("home=");
    // The load created the folder the program writes into.
    expect(fs.statSync(storage).isDirectory()).toBe(true);
    await loggedWhen(
      env,
      (lines) =>
        lines.some(
          (l) =>
            l.includes("config load ") &&
            l.includes(" sources=1 pluginVariables=0 "),
        ),
      "the config-load event counting the plugin's source",
    );
    // The request waited for the source's first read, so nothing was pending
    // when the draw its client kept drew. That draw can go plainly, so its
    // facts are read from its record.
    const kept = draws.of(SESSION).at(-1)!;
    expect([kept.get("sources"), kept.get("sourcesPending")]).toEqual([
      "1",
      "-",
    ]);

    const tmp = path.join(storage, `.${SESSION}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify({ home: "/h/before" }));
    fs.renameSync(tmp, path.join(storage, `${SESSION}.json`));
    directories.change(storage, `${SESSION}.json`);
    await renderUntil((bar) => bar.includes("home=/h/before"), "the program's write");
  });

  test("a click runs the drawn program through the storage owner's supersede; then its write", async () => {
    const link = runLink(
      await renderUntil(
        (b) => b.includes("home=/h/before"),
        "the value before the click",
      ),
    );
    const before = await statsOf(daemon.daemon);

    await click(daemon, link);

    await renderUntil((b) => b.includes("home=/h/ran"), "the program's write");
    const after = await statsOf(daemon.daemon);
    expect(after.runs).toMatchObject({
      started: before.runs.started + 1,
      running: 0,
      failed: 0,
      timedOut: 0,
    });
    const file = path.join(storage, `${SESSION}.json`);
    await loggedWhen(
      env,
      (lines) =>
        lines.some((l) =>
          l.includes(
            `outcome=ok — run plugins.p.go: program=./write.sh ended=ok exit=0 `,
          ),
        ) &&
        lines.some(
          (l) =>
            l.includes(`plugin storage refresh file=${valueOf(file)} `) &&
            l.includes(" by=supersede outcome=ok "),
        ),
      "the run's event, and the read its resume started of this session's file",
    );
  });

  // [LAW:single-enforcer] The host refuses a link the bar did not draw before
  // any renderer sees it: no run is refused, because none was asked for.
  test("a link changed since the bar drew it reaches no renderer and runs nothing", async () => {
    const link = runLink(await renderRaw());
    const run = effectsOf(link).find((e) => e.verb === VERB_RUN)!;
    const [sid, action, evaluated] = run.args as [
      string,
      string,
      string,
      string,
    ];
    const forged = drawnLink(
      daemon,
      effectsUrl([
        {
          verb: VERB_RUN,
          args: [
            sid,
            action,
            evaluated.replace("/h/ran", "/h/forged"),
            run.args[3]!,
          ],
        },
      ]),
    );
    // The run link as the bar drew it, with its arguments changed.
    const changed = link.replace("%252Fh%252Fran", "%252Fh%252Fforged");
    expect(changed).not.toBe(link);
    const before = await statsOf(daemon.daemon);

    await refusedClick(daemon, changed, "bad-request");
    expect((await statsOf(daemon.daemon)).runs).toMatchObject({
      started: before.runs.started,

    });
    expect(await render()).not.toContain("⚠");
  });

  // A config can draw any link, and the bar signs every one, so the run's own
  // mac proves what the link alone cannot: that the draw evaluated this run.
  test("a run the draw did not evaluate is refused by its own mac, runs nothing, and its refusal is drawn", async () => {
    const link = runLink(await renderRaw());
    const run = effectsOf(link).find((e) => e.verb === VERB_RUN)!;
    const [sid, action, evaluated] = run.args as [
      string,
      string,
      string,
      string,
    ];
    const forged = drawnLink(
      daemon,
      effectsUrl([
        {
          verb: VERB_RUN,
          args: [
            sid,
            action,
            evaluated.replace("/h/ran", "/h/forged"),
            run.args[3]!,
          ],
        },
      ]),
    );
    const before = await statsOf(daemon.daemon);

    await refusedClick(daemon, forged, "bad-request");
    expect((await statsOf(daemon.daemon)).runs).toMatchObject({
      started: before.runs.started,

    });
    // The refusal is the bar's one message: the indicator counts it, and the
    // viewer it opens shows it.
    const bar = await renderUntil(
      (b) => b.includes("⚠ 1"),
      "the forged link's refusal",
    );
    const open = viewerLink(bar, "open")!;
    await click(daemon, open.url);
    const shown = textOf(await renderRaw());
    expect(shown).toContain("signature does not match");
    expect(shown).not.toContain("/h/forged");
    await click(daemon, viewerLink(await renderRaw(), "✕")!.url);
    expect(await render()).not.toContain("/h/forged");
  });

  // [LAW:nothing-unseen] A source's failure is said by the event of the render
  // that meets it starting, failing another way and stopping, each naming the
  // source's variable, and by no event while it fails the same way.
  test("a source that starts failing, fails another way and recovers is named by the events that meet each move, and by none while it stands", async () => {
    const sid = "sources-e2e-fails";
    const name = "plugins.p.status";
    const ask = () =>
      frameRequest(daemon, { ...body(), hookData: hookData(sid, projectDir) });
    const written = () =>
      renderEventsOf(logLines(env), sid).map((line) => fieldsOf(line));
    // The session's file, landed whole by rename as the program writes it.
    const land = (text: string): void => {
      const tmp = path.join(storage, `.${sid}.tmp`);
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, path.join(storage, `${sid}.json`));
      directories.change(storage, `${sid}.json`);
    };
    // Renders until an event past the `seen` written before names `moved`.
    const untilSaid = async (seen: number, what: string) => {
      await until(
        async () => {
          await ask();
          return written()
            .slice(seen)
            .some((event) => event.get("sourcesMoved") === name);
        },
        () => `the event that met ${what}; written:\n${JSON.stringify(written().map((e) => [...e]))}`,
        10_000,
      );
      return written();
    };

    await ask();
    const [first] = await renderLines(env, sid);
    expect(fieldsOf(first!).get("sourcesFailed")).toBe("-");

    land("{ nope");
    const started = await untilSaid(1, "the failure starting");
    expect(started.at(-1)?.get("sourcesFailed")).toBe(name);

    // Failing the same way, the session's next renders write nothing.
    await ask();
    await ask();
    expect(
      renderEventsOf(await landedLog(daemon, projectDir), sid),
    ).toHaveLength(started.length);

    land("[1,");
    const changed = await untilSaid(started.length, "the failure changing");
    expect(changed.at(-1)?.get("sourcesFailed")).toBe(name);

    land(JSON.stringify({ home: "/h/fixed" }));
    const recovered = await untilSaid(changed.length, "the recovery");
    expect(recovered.at(-1)?.get("sourcesFailed")).toBe("-");
    expect(textOf(await ask())).toContain("home=/h/fixed");
  });
});
