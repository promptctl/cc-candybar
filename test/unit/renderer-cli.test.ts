// `cc-candybar <renderer>` (src/renderer-cli.ts): the session's own config
// layer comes to hold the renderer, and nothing else in it moves.

import {
  RENDERER_NAMES,
  RENDERERS,
  type Renderer,
} from "../../src/config/lanes";
import {
  picksOf,
  readSessionConfig,
} from "../../src/config/session-config";
import type { SessionId } from "../../src/daemon/foundations/session-id";
import {
  rendererPlan,
  type SessionConfigFile,
} from "../../src/renderer-cli";
import { CLAUDE_CODE_SESSION_ENV as SESSION_ENV } from "../../src/agents/claude-code";
import { ANTIGRAVITY_SESSION_ENV } from "../../src/agents/antigravity";

// The shell a session's `!` command runs in names that session.
const shellOf = (session: string | undefined) =>
  session === undefined ? {} : { [SESSION_ENV]: session };

const SESSION = "0b6a3c55-4f43-4a8e-9a43-6a1f0c3d2e11";
const FILE = `/state/sessions/${SESSION}/config.json5`;

// The session's layer as a file on a map: every write the command makes, in
// order, and the file as it stands. A session the daemon has drawn has its
// directory; one it has not, none.
function layerFile(text: string | null, kept = true) {
  const files = new Map<string, string>();
  if (text !== null) files.set(FILE, text);
  const writes: string[] = [];
  const fileOf = (session: SessionId) =>
    `/state/sessions/${session}/config.json5`;
  const port: SessionConfigFile = {
    fileOf,
    read: (session) => files.get(fileOf(session)) ?? null,
    write: (session, written) => {
      if (!kept) return "no directory";
      writes.push(fileOf(session));
      if (written === null) files.delete(fileOf(session));
      else files.set(fileOf(session), written);
      return "written";
    },
  };
  return { port, writes, text: () => files.get(FILE) ?? null };
}

const run = (
  renderer: Renderer,
  file: ReturnType<typeof layerFile>,
  args: readonly string[] = [],
  session: string | undefined = SESSION,
) => rendererPlan(renderer, args, shellOf(session), file.port);

const rendererIn = (text: string | null): string | undefined =>
  picksOf(readSessionConfig(text)).get("renderer");

test.each(RENDERER_NAMES)(
  "%s makes a session with no config file one holding that renderer",
  (renderer) => {
    const file = layerFile(null);
    const plan = run(renderer, file);
    expect(plan.code).toBe(0);
    expect(plan.stderr).toBe("");
    expect(rendererIn(file.text())).toBe(renderer);
    expect(plan.stdout).toContain(RENDERERS[renderer].label);
    expect(plan.stdout).toContain(FILE);
    // It says what it did, a write, and not that the bar has moved.
    expect(plan.stdout).toContain("config now picks");
  },
);

test("a layer's comments and other settings stay byte for byte; only the renderer's line moves", () => {
  const before = `// my session\n{\n  globals: {\n    palette: "nord", // by hand\n    renderer: "native",\n    endcaps: "round",\n  },\n}\n`;
  const file = layerFile(before);
  expect(run("tmux", file).code).toBe(0);
  expect(file.text()).toBe(before.replace(`renderer: "native"`, `renderer: "tmux"`));
});

test("a layer holding no renderer gains one, and keeps what it held", () => {
  const before = `{\n  // mine\n  globals: { palette: "nord" },\n}\n`;
  const file = layerFile(before);
  expect(run("web", file).code).toBe(0);
  const after = file.text();
  expect(rendererIn(after)).toBe("web");
  expect(after).toContain(`palette: "nord"`);
  expect(after).toContain("// mine");
});

test("a renderer that needs something says so, and one that needs nothing does not", () => {
  expect(run("web", layerFile(null)).stdout).toContain(RENDERERS.web.needs);
  expect(run("native", layerFile(null)).stdout).not.toContain("needs");
});

test(`outside any agent session, with ${SESSION_ENV} unset, it writes nothing and says what it is for`, () => {
  const file = layerFile(null);
  const plan = rendererPlan("tmux", [], {}, file.port);
  expect(plan.code).toBe(1);
  expect(plan.stdout).toBe("");
  expect(plan.stderr).toContain(SESSION_ENV);
  expect(plan.stderr).toContain(ANTIGRAVITY_SESSION_ENV);
  expect(plan.stderr).toContain(
    "sets the renderer of the agent session it runs in",
  );
  expect(file.writes).toEqual([]);
});

test("an Antigravity CLI shell's session is the one written", () => {
  const file = layerFile(null);
  const plan = rendererPlan(
    "tmux",
    [],
    { [ANTIGRAVITY_SESSION_ENV]: SESSION },
    file.port,
  );
  expect(plan.code).toBe(0);
  expect(rendererIn(file.text())).toBe("tmux");
});

test("a shell naming two agents' sessions writes neither and names both", () => {
  const file = layerFile(null);
  const plan = rendererPlan(
    "tmux",
    [],
    { [SESSION_ENV]: SESSION, [ANTIGRAVITY_SESSION_ENV]: "agy-conversation" },
    file.port,
  );
  expect(plan.code).toBe(1);
  expect(plan.stderr).toContain(`${SESSION_ENV}=${SESSION}`);
  expect(plan.stderr).toContain(`${ANTIGRAVITY_SESSION_ENV}=agy-conversation`);
  expect(file.writes).toEqual([]);
});

test("a session id that is no file name is refused before any file is named", () => {
  const file = layerFile(null);
  const plan = run("tmux", file, [], "../elsewhere");
  expect(plan.code).toBe(1);
  expect(plan.stderr).toContain("path separator");
  expect(file.writes).toEqual([]);
});

test("a word after the renderer is refused, not read past", () => {
  const file = layerFile(null);
  const plan = run("tmux", file, ["now"]);
  expect(plan.code).toBe(1);
  expect(plan.stderr).toContain(`"now"`);
  expect(file.writes).toEqual([]);
});

test("a layer that does not parse is left as its author wrote it, and the command says why", () => {
  const broken = `{ globals: { renderer: "native", `;
  const file = layerFile(broken);
  const plan = run("tmux", file);
  expect(plan.code).toBe(1);
  expect(plan.stderr).toContain(FILE);
  expect(plan.stderr).toContain("the renderer was not written");
  expect(file.writes).toEqual([]);
  expect(file.text()).toBe(broken);
});

test("a session with no directory under this shell's state directory gets none made, and is told why nothing was written", () => {
  const file = layerFile(null, false);
  const plan = run("native", file);
  expect(plan.code).toBe(1);
  expect(plan.stdout).toBe("");
  expect(plan.stderr).toContain(FILE);
  expect(plan.stderr).toContain("XDG_STATE_HOME");
  expect(plan.stderr).toContain("nothing was written");
  expect(file.writes).toEqual([]);
});

test("a layer that cannot be read or written is said by its file, through the command's own refusal", () => {
  const file = layerFile(null);
  const port: SessionConfigFile = {
    ...file.port,
    read: () => {
      throw new Error("EACCES: permission denied");
    },
  };
  const plan = rendererPlan("web", [], shellOf(SESSION), port);
  expect(plan.code).toBe(1);
  expect(plan.stderr).toBe(
    `cc-candybar web: ${FILE}: EACCES: permission denied, so the renderer was not written\n`,
  );
  expect(file.writes).toEqual([]);
});
