// [LAW:one-source-of-truth] The feeder-authoring doc's launch example is the
// one copy of the imaginary start-only agent: this suite reads it from the
// doc, so the example cannot drift from the contract it teaches.

import fs from "node:fs";
import path from "node:path";
import JSON5 from "json5";
import { CLAUDE_LAUNCH } from "../../src/agents/claude-code";
import { resumeLineOf, type LaunchedSession } from "../../src/agents/launch";
import type { AgentLaunch } from "../../src/agents/types";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";

const doc = fs.readFileSync(
  path.join(__dirname, "../../docs/feeder-authoring.md"),
  "utf8",
);
const fence = (info: string): string => {
  const match = new RegExp("```" + info + "\\n([\\s\\S]*?)\\n```").exec(doc);
  if (match === null) throw new Error(`no \`\`\`${info} fence in the doc`);
  return match[1]!;
};

const launch = JSON5.parse<AgentLaunch>(fence("json5 launch"));
const tern = {
  sessionVariables: { sessionId: null, projectDir: null, dataDir: "TERN_HOME" },
  launch,
};
const session = (conversation: "started" | "pending"): LaunchedSession => ({
  sessionId: sessionIdOf("s"),
  conversation,
  dataDir: "/h",
  workspace: { projectDir: "/p", addedDirs: ["/lib"] },
});

describe("the feeder-authoring doc's launch example", () => {
  test("states exactly the facts a launch has", () => {
    expect(Object.keys(launch).sort()).toEqual(
      Object.keys(CLAUDE_LAUNCH).sort(),
    );
  });

  test("starts its agent afresh before a conversation, as the doc shows", () => {
    expect(resumeLineOf(tern, session("pending"))).toBe(
      fence("sh launch:start"),
    );
  });

  test("offers nothing for a conversation its agent cannot continue", () => {
    expect(resumeLineOf(tern, session("started"))).toBeNull();
  });
});
